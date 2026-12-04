/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow engine — moved from FoxAgent (packages/pipes/http/src/request.ts).
 */
import {
  HttpBodyValidationError,
  composeBodyFields,
  httpKvQueryKey,
  parseHttpRequest,
  validateAgainstSchema,
  type CredentialStore,
  type HttpKv,
  type HttpRequestDef,
  type HttpTokenRefresh,
  getPath,
} from '../../common/index.js';
import {
  collectSetCookies,
  cookieHeader,
  cookiesFromSecret,
  mergeCookies,
  type StoredCookie,
} from './cookies.js';
import { interpolate, interpolateDeep, missingTemplatePaths } from '../../sdk/index.js';
import { assertHttpTargetAllowed, getDefaultPinnedHttpFetch } from './http-target.js';

export interface HttpExecuteOptions {
  request: unknown;
  /** Revealed credential payload when auth.type === 'credential' or pipe credentialId. */
  secret?: Record<string, unknown>;
  /** Extra credential id applied when request.auth is none (pipe-level credentialId). */
  credentialSecret?: Record<string, unknown>;
  /** Credential id used to persist cookies / refreshed tokens. */
  credentialId?: string;
  credentials?: CredentialStore;
  /**
   * Runtime variables for `{{…}}` templates. Merged as:
   * `{ ...variables, vars: variables, secrets, trigger }`.
   */
  variables?: Record<string, unknown>;
  /** Trigger invocation payload exposed as `{{trigger.*}}`. */
  trigger?: Record<string, unknown>;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  /**
   * Told which `{{…}}` paths in the request (URL, enabled params and headers,
   * auth, body) have no value. They are still sent as empty strings, as they
   * always were; this only lets the caller say so.
   */
  onMissingTemplate?: (paths: string[]) => void;
}

export interface HttpExecuteResult {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  /** Parsed JSON when content-type is JSON; otherwise raw text. */
  body: unknown;
  /** The address requested, safe to report: userinfo, sensitive query params, and secrets are redacted. */
  url: string;
  /** Cookies after this response (including newly set). */
  cookies: StoredCookie[];
}

/** Longest excerpt of a failed response's body carried into an error. */
const FAILURE_BODY_CHARS = 200;

/** Headers always stripped when following a redirect across origins (scheme+host+port). */
const CROSS_ORIGIN_STRIPPED_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-amz-security-token',
  'x-goog-api-key',
  'x-functions-key',
  'ocp-apim-subscription-key',
]);

/** Query parameter names (lowercased, punctuation stripped) always redacted in `reportableUrl`. */
const SENSITIVE_QUERY_PARAMS = new Set([
  'apikey',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'auth',
  'authorization',
  'secret',
  'clientsecret',
  'password',
  'passwd',
  'pwd',
  'sig',
  'signature',
  'xapikey',
  'xauthtoken',
  'xamzsignature',
  'xamzsecuritytoken',
  'xamzcredential',
  'privatekey',
  'sessionid',
  'jwt',
  'bearer',
  'sas',
  'accesskey',
  'secretkey',
  'apisecret',
]);

/** Non-secret metadata keys on credential objects that should not trigger substring redaction. */
const NON_SECRET_CREDENTIAL_KEYS = new Set([
  'headerName',
  'expiresAt',
  'cookies',
  'dialect',
  'schema',
]);

const SECRET_TEMPLATE_RE = /\{\{\s*secrets\.([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * `returned 400: idempotency key is required` rather than `returned 400`.
 *
 * The status alone rarely says what to fix; the server usually does, in the
 * body. JSON bodies contribute their `error`/`message` field when they have
 * one, anything else a single-line excerpt, capped so a returned HTML page
 * does not become the run's error message.
 */
export function describeHttpFailure(result: Pick<HttpExecuteResult, 'status' | 'body'>): string {
  const { body } = result;
  let detail = '';
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const named = record.error ?? record.message;
    detail = typeof named === 'string' ? named : JSON.stringify(body);
  } else if (typeof body === 'string') {
    detail = body;
  }
  detail = detail.replace(/\s+/g, ' ').trim();
  if (detail.length > FAILURE_BODY_CHARS) detail = `${detail.slice(0, FAILURE_BODY_CHARS)}…`;
  return detail ? `returned ${result.status}: ${detail}` : `returned ${result.status}`;
}

/** Build URL + init from a resolved (already-interpolated) request def. */
export function buildHttpRequest(
  request: HttpRequestDef,
  secret?: Record<string, unknown>,
  cookies: StoredCookie[] = [],
): { url: string; init: RequestInit } {
  // Query array is authoritative — drop any search already baked into the URL
  // (designer auto-maps Params ↔ URL, which would otherwise duplicate keys).
  const url = new URL(request.url);
  const queryParams = resolveKv(request.query);
  if (queryParams.length > 0) {
    url.search = '';
    for (const param of queryParams) {
      // Condition operators use bracket style: `price[gte]=100`; eq stays plain.
      url.searchParams.append(httpKvQueryKey(param), param.value);
    }
  }

  const headers = new Headers();
  for (const header of resolveKv(request.headers)) {
    headers.set(header.key, header.value);
  }

  const cookie = cookieHeader(cookies);
  if (cookie && !headers.has('cookie')) {
    headers.set('cookie', cookie);
  }

  applyAuth(url, headers, request.auth, secret);

  let body: string | undefined;
  // GET/HEAD send no body — skip composition AND schema validation, so a
  // stale body config left over from a POST can't fail a request that would
  // never carry it (and no body content-type header is set).
  if (request.method === 'GET' || request.method === 'HEAD') {
    return { url: url.toString(), init: { method: request.method, headers } };
  }
  switch (request.body.mode) {
    case 'none':
      break;
    case 'json':
      assertBodySchema(request.body.schema, request.body.json ?? null);
      body = JSON.stringify(request.body.json ?? null);
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
      break;
    case 'raw':
      if (request.body.schema) {
        assertBodySchema(request.body.schema, parseRawForSchema(request.body.raw));
      }
      body = request.body.raw;
      if (!headers.has('content-type')) {
        headers.set('content-type', request.body.contentType);
      }
      break;
    case 'form': {
      const rows = resolveKv(request.body.form);
      if (request.body.schema) {
        assertBodySchema(
          request.body.schema,
          Object.fromEntries(rows.map((row) => [row.key, row.value])),
        );
      }
      const params = new URLSearchParams();
      for (const field of rows) {
        params.append(field.key, field.value);
      }
      body = params.toString();
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/x-www-form-urlencoded');
      }
      break;
    }
    case 'fields': {
      // Compose typed rows, then enforce the schema — both fail app-side,
      // before any request leaves the process.
      const composed = composeBodyFields(request.body.fields);
      assertBodySchema(request.body.schema, composed);
      body = JSON.stringify(composed);
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
      break;
    }
  }

  return {
    url: url.toString(),
    init: {
      method: request.method,
      headers,
      body,
    },
  };
}

export async function executeHttpRequest(
  options: HttpExecuteOptions,
): Promise<HttpExecuteResult> {
  let secret = { ...(options.secret ?? options.credentialSecret ?? {}) };
  const request = parseHttpRequest(options.request);
  const credentialId =
    options.credentialId ??
    (request.auth.type === 'credential' ? request.auth.credentialId : undefined);

  let cookies = request.session.enabled ? cookiesFromSecret(secret) : [];
  const variables = buildVariables(request, secret, options);

  if (request.tokenRefresh?.enabled && credentialId) {
    secret = await maybeRefreshToken({
      refresh: request.tokenRefresh,
      secret,
      credentialId,
      credentials: options.credentials,
      variables,
      fetch: options.fetch,
      signal: options.signal,
      proactive: true,
    });
    cookies = request.session.enabled ? cookiesFromSecret(secret) : cookies;
  }

  const templateValues = { ...variables, secrets: flattenSecrets(secret) };
  if (options.onMissingTemplate) {
    const sent = {
      url: request.url,
      query: request.query.filter((row) => row.enabled !== false),
      headers: request.headers.filter((row) => row.enabled !== false),
      auth: request.auth,
      body: { ...request.body, schema: undefined },
    };
    const missing = missingTemplatePaths(sent, templateValues);
    if (missing.length > 0) options.onMissingTemplate(missing);
  }
  const resolved = resolveRequest(request, templateValues);

  let result = await dispatch(resolved, request, secret, cookies, options);
  cookies = request.session.enabled
    ? mergeCookies(cookies, result.setCookies)
    : cookies;

  if (
    request.tokenRefresh?.enabled &&
    credentialId &&
    request.tokenRefresh.onStatus.includes(result.status)
  ) {
    secret = await maybeRefreshToken({
      refresh: request.tokenRefresh,
      secret,
      credentialId,
      credentials: options.credentials,
      variables: buildVariables(request, secret, options),
      fetch: options.fetch,
      signal: options.signal,
      proactive: false,
    });
    cookies = request.session.enabled ? cookiesFromSecret(secret) : cookies;
    const retried = resolveRequest(request, {
      ...buildVariables(request, secret, options),
      secrets: flattenSecrets(secret),
    });
    result = await dispatch(retried, request, secret, cookies, options);
    cookies = request.session.enabled
      ? mergeCookies(cookies, result.setCookies)
      : cookies;
  }

  if (
    request.session.enabled &&
    request.session.persistToCredential &&
    credentialId &&
    options.credentials?.updateSecret
  ) {
    await options.credentials.updateSecret(credentialId, { cookies });
  }

  const { setCookies: _setCookies, ...publicResult } = result;
  return { ...publicResult, cookies };
}

const MAX_REDIRECTS = 5;
/** Hard cap on a single HTTP pipe response body so a hostile remote cannot OOM the worker. */
export const MAX_HTTP_RESPONSE_BYTES = 25 * 1024 * 1024;
/** Hard cap on a token refresh JSON response body so a hostile auth endpoint cannot OOM the worker. */
export const MAX_TOKEN_REFRESH_RESPONSE_BYTES = 256 * 1024;

function formatByteLimit(maxBytes: number): string {
  if (maxBytes >= 1024 * 1024 && maxBytes % (1024 * 1024) === 0) {
    return `${maxBytes / (1024 * 1024)} MB`;
  }
  if (maxBytes >= 1024 && maxBytes % 1024 === 0) {
    return `${maxBytes / 1024} KB`;
  }
  return `${maxBytes} bytes`;
}

export async function readBoundedText(response: Response, maxBytes = MAX_HTTP_RESPONSE_BYTES): Promise<string> {
  const limitLabel = formatByteLimit(maxBytes);
  const contentLength = Number(response.headers?.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP response exceeded ${limitLabel} size limit`);
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`HTTP response exceeded ${limitLabel} size limit`);
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`HTTP response exceeded ${limitLabel} size limit`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)), total).toString('utf8');
}

function referencesSecretTemplate(row: HttpKv): boolean {
  if (row.valueFrom && row.valueFrom.startsWith('secrets.')) return true;
  SECRET_TEMPLATE_RE.lastIndex = 0;
  return SECRET_TEMPLATE_RE.test(row.value);
}

function collectSecretStrings(
  secret?: Record<string, unknown>,
  auth?: HttpRequestDef['auth'],
): string[] {
  const values = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.length > 0) values.add(value);
  };
  if (secret) {
    const flat = flattenSecrets(secret);
    for (const [key, value] of Object.entries(flat)) {
      if (NON_SECRET_CREDENTIAL_KEYS.has(key)) continue;
      if (typeof value === 'string') {
        add(value);
      } else if (key === 'headers' && value && typeof value === 'object') {
        for (const headerVal of Object.values(value as Record<string, unknown>)) {
          add(headerVal);
        }
      }
    }
  }
  if (auth) {
    if (auth.type === 'bearer') add(auth.token);
    else if (auth.type === 'basic') add(auth.password);
    else if (auth.type === 'apiKey') add(auth.value);
  }
  return [...values];
}

function collectSensitiveHeaderNames(
  resolvedHeaders: HttpKv[],
  rawHeaders: HttpKv[],
  auth?: HttpRequestDef['auth'],
  secret?: Record<string, unknown>,
): Set<string> {
  const names = new Set<string>();
  if (auth?.type === 'apiKey' && auth.in === 'header' && auth.key) {
    names.add(auth.key.toLowerCase());
  }
  if (secret) {
    if (typeof secret.headerName === 'string' && secret.headerName) {
      names.add(secret.headerName.toLowerCase());
    }
    if (secret.headers && typeof secret.headers === 'object') {
      for (const name of Object.keys(secret.headers)) {
        names.add(name.toLowerCase());
      }
    }
  }
  for (let i = 0; i < rawHeaders.length; i++) {
    const raw = rawHeaders[i];
    if (!raw || raw.enabled === false) continue;
    if (referencesSecretTemplate(raw)) {
      const resolvedKey = resolvedHeaders[i]?.key ?? raw.key;
      if (resolvedKey) names.add(resolvedKey.toLowerCase());
    }
  }
  return names;
}

function stripCrossOriginHeaders(
  headers: Headers,
  sensitiveHeaders?: ReadonlySet<string>,
  secretValues?: readonly string[],
): void {
  for (const name of CROSS_ORIGIN_STRIPPED_HEADERS) {
    headers.delete(name);
  }
  if (sensitiveHeaders) {
    for (const name of sensitiveHeaders) {
      headers.delete(name);
    }
  }
  if (secretValues && secretValues.length > 0) {
    const toDelete: string[] = [];
    headers.forEach((value, name) => {
      for (const secret of secretValues) {
        if (value === secret || (secret.length >= 6 && value.includes(secret))) {
          toDelete.push(name);
          break;
        }
      }
    });
    for (const name of toDelete) headers.delete(name);
  }
}

export async function fetchWithSafeRedirects(
  initialUrl: string,
  init: RequestInit,
  options: {
    fetch?: typeof fetch;
    signal?: AbortSignal;
    sensitiveHeaders?: ReadonlySet<string>;
    secretValues?: readonly string[];
  },
): Promise<Response> {
  const usePinnedFetch = options.fetch === undefined;
  const requestFn = usePinnedFetch
    ? (await getDefaultPinnedHttpFetch()).fetch
    : options.fetch!;
  let currentUrl = initialUrl;
  let currentInit: RequestInit = { ...init, redirect: 'manual' };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!usePinnedFetch) {
      await assertHttpTargetAllowed(currentUrl, { resolveHost: false });
    }
    const response = await requestFn(currentUrl, {
      ...currentInit,
      signal: options.signal ?? currentInit.signal,
    });
    if (response.status < 300 || response.status >= 400) {
      return response;
    }
    const location = response.headers?.get('location');
    if (!location) return response;
    await response.body?.cancel().catch(() => undefined);
    if (hop === MAX_REDIRECTS) {
      throw new Error(`HTTP request exceeded maximum redirects (${MAX_REDIRECTS})`);
    }
    const nextUrl = new URL(location, currentUrl).toString();
    const sameOrigin = new URL(nextUrl).origin === new URL(currentUrl).origin;
    const nextHeaders = new Headers(currentInit.headers);
    if (!sameOrigin) {
      stripCrossOriginHeaders(
        nextHeaders,
        options.sensitiveHeaders,
        options.secretValues,
      );
    }
    const method = (currentInit.method ?? 'GET').toUpperCase();
    const dropBodyToGet =
      (response.status === 303 && method !== 'GET' && method !== 'HEAD') ||
      ((response.status === 301 || response.status === 302) && method === 'POST');
    if (dropBodyToGet) {
      nextHeaders.delete('content-length');
      nextHeaders.delete('content-type');
    }
    currentInit = {
      ...currentInit,
      method: dropBodyToGet ? 'GET' : method,
      ...(dropBodyToGet ? { body: undefined } : {}),
      headers: nextHeaders,
      redirect: 'manual',
    };
    currentUrl = nextUrl;
  }
  throw new Error('HTTP redirect loop aborted');
}

async function dispatch(
  request: HttpRequestDef,
  rawRequest: HttpRequestDef,
  secret: Record<string, unknown>,
  cookies: StoredCookie[],
  options: HttpExecuteOptions,
): Promise<Omit<HttpExecuteResult, 'cookies'> & { setCookies: StoredCookie[] }> {
  const { url, init } = buildHttpRequest(request, secret, cookies);
  const sensitiveHeaders = collectSensitiveHeaderNames(
    request.headers,
    rawRequest.headers,
    request.auth,
    secret,
  );
  const secretValues = collectSecretStrings(secret, request.auth);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);

  try {
    const response = await fetchWithSafeRedirects(url, init, {
      fetch: options.fetch,
      signal: controller.signal,
      sensitiveHeaders,
      secretValues,
    });
    const contentType = response.headers.get('content-type') ?? '';
    const text = await readBoundedText(response);
    let body: unknown = text;
    if (contentType.includes('application/json') || looksLikeJson(text)) {
      try {
        body = text.length ? JSON.parse(text) : null;
      } catch {
        body = text;
      }
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return {
      status: response.status,
      ok: response.ok,
      headers,
      body,
      url: reportableUrl(url, request.auth, {
        rawRequest,
        resolvedRequest: request,
        secret,
      }),
      setCookies: collectSetCookies(response.headers),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

function resolveRequest(
  request: HttpRequestDef,
  variables: Record<string, unknown>,
): HttpRequestDef {
  return {
    ...request,
    url: interpolate(request.url, variables),
    query: resolveKvTemplates(request.query, variables),
    headers: resolveKvTemplates(request.headers, variables),
    auth: interpolateDeep(request.auth, variables),
    body: resolveBody(request.body, variables),
  };
}

function resolveBody(
  body: HttpRequestDef['body'],
  variables: Record<string, unknown>,
): HttpRequestDef['body'] {
  switch (body.mode) {
    case 'none':
      return body;
    case 'json':
      return {
        mode: 'json',
        json: interpolateDeep(body.json, variables),
        // The schema is a static contract — never interpolated.
        ...(body.schema ? { schema: body.schema } : {}),
      };
    case 'raw':
      return {
        mode: 'raw',
        raw: interpolate(body.raw, variables),
        contentType: interpolate(body.contentType, variables),
        ...(body.schema ? { schema: body.schema } : {}),
      };
    case 'form':
      return {
        mode: 'form',
        form: resolveKvTemplates(body.form, variables),
        ...(body.schema ? { schema: body.schema } : {}),
      };
    case 'fields':
      return {
        mode: 'fields',
        fields: body.fields.map((field) => ({
          ...field,
          value: interpolate(field.value, variables),
        })),
        ...(body.schema ? { schema: body.schema } : {}),
      };
  }
}

/** Validate a body payload against its JSON Schema; throws before any fetch. */
function assertBodySchema(
  schema: Record<string, unknown> | undefined,
  payload: unknown,
): void {
  if (!schema) return;
  const errors = validateAgainstSchema(schema, payload);
  if (errors !== null) {
    throw new HttpBodyValidationError(`request body invalid: ${errors}`);
  }
}

/** Raw bodies validate against their parsed JSON form. */
function parseRawForSchema(raw: string): unknown {
  try {
    return JSON.parse(raw || 'null') as unknown;
  } catch {
    throw new HttpBodyValidationError(
      'request body invalid: raw body is not valid JSON, cannot check schema',
    );
  }
}

function resolveKvTemplates(
  rows: HttpKv[],
  variables: Record<string, unknown>,
): HttpKv[] {
  return rows.map((row) => {
    const key = row.keyFrom
      ? String(getPath(variables, row.keyFrom) ?? '')
      : interpolate(row.key, variables);
    const value = row.valueFrom
      ? String(getPath(variables, row.valueFrom) ?? '')
      : interpolate(row.value, variables);
    return { ...row, key, value };
  });
}

function resolveKv(
  rows: HttpKv[],
): Array<{ key: string; value: string; op?: HttpKv['op'] }> {
  return rows
    .filter((row) => row.enabled && row.key.length > 0)
    .map((row) => ({
      key: row.key,
      value: row.value,
      ...(row.op ? { op: row.op } : {}),
    }));
}

function buildVariables(
  request: HttpRequestDef,
  secret: Record<string, unknown>,
  options: HttpExecuteOptions,
): Record<string, unknown> {
  const vars = {
    ...(request.variables ?? {}),
    ...(options.variables ?? {}),
  };
  return {
    ...vars,
    vars,
    secrets: flattenSecrets(secret),
    trigger: options.trigger ?? {},
  };
}

function flattenSecrets(
  secret: Record<string, unknown>,
): Record<string, unknown> {
  const accessToken =
    (typeof secret.accessToken === 'string' && secret.accessToken) ||
    (typeof secret.bearerToken === 'string' && secret.bearerToken) ||
    undefined;
  return {
    ...secret,
    ...(accessToken ? { accessToken, bearerToken: accessToken } : {}),
  };
}

function isSensitiveQueryParam(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SENSITIVE_QUERY_PARAMS.has(normalized);
}

function replaceAllLiterals(text: string, needles: readonly string[]): string {
  let out = text;
  for (const needle of needles) {
    if (!needle) continue;
    if (out.includes(needle)) out = out.split(needle).join('REDACTED');
    const encoded = encodeURIComponent(needle);
    if (encoded !== needle && out.includes(encoded)) {
      out = out.split(encoded).join('REDACTED');
    }
  }
  return out;
}

/**
 * The requested address as it may be shown in logs, errors, and execution
 * traces: userinfo, API keys, sensitive query parameters, and interpolated
 * `{{secrets.*}}` values are replaced with `REDACTED`.
 */
export function reportableUrl(
  url: string,
  auth: HttpRequestDef['auth'],
  options?: {
    rawRequest?: HttpRequestDef;
    resolvedRequest?: HttpRequestDef;
    secret?: Record<string, unknown>;
  },
): string {
  const secretValues = collectSecretStrings(options?.secret, auth);
  const explicitSecretParams = new Set<string>();
  const interpolatedUrlSecrets = new Set<string>();

  if (auth.type === 'apiKey' && auth.in === 'query' && auth.key) {
    explicitSecretParams.add(auth.key.toLowerCase());
  }

  const rawRequest = options?.rawRequest;
  const resolvedRequest = options?.resolvedRequest;
  const flatSecrets = options?.secret ? flattenSecrets(options.secret) : undefined;

  if (rawRequest) {
    // Capture any query rows whose value came from `{{secrets.*}}` or `valueFrom: secrets.*`.
    for (let i = 0; i < rawRequest.query.length; i++) {
      const rawRow = rawRequest.query[i];
      if (!rawRow || rawRow.enabled === false) continue;
      if (referencesSecretTemplate(rawRow)) {
        const resolvedRow = resolvedRequest?.query[i] ?? rawRow;
        if (resolvedRow.key) {
          explicitSecretParams.add(httpKvQueryKey(resolvedRow).toLowerCase());
          explicitSecretParams.add(resolvedRow.key.toLowerCase());
        }
      }
    }
    // Capture exact values interpolated into `rawRequest.url` via `{{secrets.<path>}}`.
    if (flatSecrets) {
      SECRET_TEMPLATE_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = SECRET_TEMPLATE_RE.exec(rawRequest.url)) !== null) {
        const path = match[1];
        if (!path) continue;
        const resolvedVal = getPath(flatSecrets, path);
        if (typeof resolvedVal === 'string' && resolvedVal.length > 0) {
          interpolatedUrlSecrets.add(resolvedVal);
        }
      }
    }
    // Also check raw query string inside `rawRequest.url` for `param={{secrets.*}}`.
    const qIdx = rawRequest.url.indexOf('?');
    if (qIdx >= 0) {
      const rawSearch = rawRequest.url.slice(qIdx + 1).split('#')[0] ?? '';
      for (const pair of rawSearch.split('&')) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx <= 0) continue;
        const k = pair.slice(0, eqIdx);
        const v = pair.slice(eqIdx + 1);
        SECRET_TEMPLATE_RE.lastIndex = 0;
        if (SECRET_TEMPLATE_RE.test(v)) {
          try {
            explicitSecretParams.add(decodeURIComponent(k).toLowerCase());
          } catch {
            explicitSecretParams.add(k.toLowerCase());
          }
        }
      }
    }
  }

  const scrubNeedles = [
    ...new Set([
      ...interpolatedUrlSecrets,
      ...secretValues.filter((v) => v.length >= 6),
    ]),
  ].sort((a, b) => b.length - a.length);

  let shown: URL;
  try {
    shown = new URL(url);
  } catch {
    return replaceAllLiterals(url, scrubNeedles);
  }

  if (shown.username) shown.username = 'REDACTED';
  if (shown.password) shown.password = 'REDACTED';

  if (shown.search) {
    const entries = [...shown.searchParams.entries()];
    shown.search = '';
    for (const [key, value] of entries) {
      const isSecretParam =
        explicitSecretParams.has(key.toLowerCase()) ||
        isSensitiveQueryParam(key) ||
        secretValues.some((s) => value === s || (s.length >= 6 && value.includes(s))) ||
        [...interpolatedUrlSecrets].some((s) => value.includes(s));
      shown.searchParams.append(key, isSecretParam ? 'REDACTED' : value);
    }
  }

  if (scrubNeedles.length > 0) {
    shown.pathname = replaceAllLiterals(shown.pathname, scrubNeedles);
    if (shown.hash) shown.hash = replaceAllLiterals(shown.hash, scrubNeedles);
  }

  return shown.toString();
}

function applyAuth(
  url: URL,
  headers: Headers,
  auth: HttpRequestDef['auth'],
  secret?: Record<string, unknown>,
): void {
  switch (auth.type) {
    case 'none':
      applyCredentialSecret(headers, secret);
      return;
    case 'bearer':
      headers.set('authorization', `Bearer ${auth.token}`);
      return;
    case 'basic': {
      const token = Buffer.from(`${auth.username}:${auth.password}`).toString(
        'base64',
      );
      headers.set('authorization', `Basic ${token}`);
      return;
    }
    case 'apiKey':
      if (auth.in === 'query') {
        url.searchParams.set(auth.key, auth.value);
      } else {
        headers.set(auth.key, auth.value);
      }
      return;
    case 'credential':
      applyCredentialSecret(headers, secret);
      return;
  }
}

/** Same shapes as CredentialStore `http` / webhook secrets. */
export function applyCredentialSecret(
  headers: Headers,
  secret: Record<string, unknown> | undefined,
): void {
  if (!secret) return;
  const bearer =
    (typeof secret.bearerToken === 'string' && secret.bearerToken) ||
    (typeof secret.accessToken === 'string' && secret.accessToken) ||
    undefined;
  if (bearer) {
    headers.set('authorization', `Bearer ${bearer}`);
  }
  if (
    typeof secret.apiKey === 'string' &&
    typeof secret.headerName === 'string'
  ) {
    headers.set(secret.headerName, secret.apiKey);
  }
  if (secret.headers && typeof secret.headers === 'object') {
    for (const [name, value] of Object.entries(secret.headers)) {
      if (typeof value === 'string') headers.set(name, value);
    }
  }
}

async function maybeRefreshToken(options: {
  refresh: HttpTokenRefresh;
  secret: Record<string, unknown>;
  credentialId: string;
  credentials?: CredentialStore;
  variables: Record<string, unknown>;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  proactive: boolean;
}): Promise<Record<string, unknown>> {
  const { refresh, secret } = options;
  if (!refresh.enabled) return secret;

  const needsRefresh =
    !options.proactive ||
    shouldRefreshProactively(secret, refresh.skewSeconds);
  if (!needsRefresh) return secret;

  const variables = {
    ...options.variables,
    secrets: flattenSecrets(secret),
  };
  const url = interpolate(refresh.url, variables);
  const resolvedHeaders = resolveKvTemplates(refresh.headers, variables);
  const headers = new Headers();
  for (const header of resolvedHeaders) {
    if (!header.enabled) continue;
    headers.set(header.key, header.value);
  }

  let body: string | undefined;
  if (refresh.body.mode === 'form') {
    const params = new URLSearchParams();
    for (const field of resolveKvTemplates(refresh.body.form, variables)) {
      if (!field.enabled) continue;
      params.append(field.key, field.value);
    }
    body = params.toString();
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }
  } else {
    body = JSON.stringify(
      interpolateDeep(
        refresh.body.json ?? {
          refresh_token: '{{secrets.refreshToken}}',
          grant_type: 'refresh_token',
        },
        variables,
      ),
    );
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
  }

  const sensitiveHeaders = collectSensitiveHeaderNames(
    resolvedHeaders,
    refresh.headers,
    undefined,
    secret,
  );
  const secretValues = collectSecretStrings(secret);

  const response = await fetchWithSafeRedirects(
    url,
    {
      method: refresh.method,
      headers,
      body,
    },
    {
      fetch: options.fetch,
      signal: options.signal,
      sensitiveHeaders,
      secretValues,
    },
  );
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`token refresh returned ${response.status}`);
  }
  const text = await readBoundedText(response, MAX_TOKEN_REFRESH_RESPONSE_BYTES);
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('token refresh response must be a JSON object');
    }
    payload = parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof Error && error.message === 'token refresh response must be a JSON object') {
      throw error;
    }
    throw new Error('token refresh returned invalid JSON');
  }
  const accessToken = getPath(payload, refresh.accessTokenPath);
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new Error(
      `token refresh missing access token at ${refresh.accessTokenPath}`,
    );
  }
  const patch: Record<string, unknown> = {
    accessToken,
    bearerToken: accessToken,
  };
  if (refresh.refreshTokenPath) {
    const nextRefresh = getPath(payload, refresh.refreshTokenPath);
    if (typeof nextRefresh === 'string') patch.refreshToken = nextRefresh;
  }
  if (refresh.expiresInPath) {
    const expiresIn = Number(getPath(payload, refresh.expiresInPath));
    if (Number.isFinite(expiresIn) && expiresIn > 0) {
      patch.expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    }
  }

  const next = { ...secret, ...patch };
  if (options.credentials?.updateSecret) {
    await options.credentials.updateSecret(options.credentialId, patch);
  }
  return next;
}

function shouldRefreshProactively(
  secret: Record<string, unknown>,
  skewSeconds: number,
): boolean {
  const token =
    (typeof secret.accessToken === 'string' && secret.accessToken) ||
    (typeof secret.bearerToken === 'string' && secret.bearerToken);
  if (!token) return true;
  if (typeof secret.expiresAt !== 'string') return false;
  const expiresAt = new Date(secret.expiresAt).getTime();
  if (!Number.isFinite(expiresAt)) return false;
  return expiresAt - Date.now() <= skewSeconds * 1000;
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  return (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  );
}
