/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Lazy-loaded browser Sentry integration.
 *
 * Never statically imports `@sentry/browser` so the first-load bundle stays
 * well within the 170 KB gzip budget. `@sentry/browser` is dynamically imported
 * only when production config (`GET /api/config`) returns a valid Sentry DSN.
 *
 * End-user raw SQL, query parameters, row data, credentials, and OAuth tokens
 * are stripped before any event or breadcrumb leaves the browser.
 */
import type * as SentryTypes from '@sentry/browser';
import { getApiBase } from '@/shared/api/apiBase';

export interface BrowserSentryConfig {
  dsn: string;
  environment?: string;
  release?: string;
}

const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^:/?#\s@]+):([^@\s]+)@/gi;
const KEY_VALUE_RE = /\b(password|passwd|pwd|secret|token|apikey|api_key)\s*=\s*([^;,&\s"')]+)/gi;
const BEARER_RE = /\b(Bearer)\s+([A-Za-z0-9._~+/=-]{6,})/gi;
const INLINE_SQL_PATTERNS: RegExp[] = [
  /\bSELECT\s+[^;]{1,400}\bFROM\b/i,
  /\bINSERT\s+INTO\b/i,
  /\bUPDATE\s+["`[\]a-zA-Z0-9_.]+\s+SET\b/i,
  /\bDELETE\s+FROM\b/i,
  /\bMERGE\s+INTO\b/i,
  /\bREPLACE\s+INTO\b/i,
  /\bCREATE\s+OR\s+REPLACE\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|FUNCTION|PROCEDURE|TRIGGER)\b/i,
  /\bCREATE\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|FUNCTION|PROCEDURE|TRIGGER)\b/i,
  /\bALTER\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|USER|ROLE)\b/i,
  /\bDROP\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|FUNCTION|PROCEDURE|TRIGGER)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bTRUNCATE\s+["`[\]a-zA-Z0-9_.]+/i,
  /\bWITH\s+["`[\]a-zA-Z0-9_]+\s+AS\s*\(/i,
  /\bCOPY\s+["`[\]a-zA-Z0-9_.]+\s+(?:FROM|TO)\b/i,
];

function findInlineSqlIndex(text: string): number {
  let earliest = -1;
  for (const pattern of INLINE_SQL_PATTERNS) {
    const match = pattern.exec(text);
    if (match && match.index !== undefined && (earliest === -1 || match.index < earliest)) {
      earliest = match.index;
    }
  }
  return earliest;
}

const PG_KEY_VALUE_DETAIL_RE = /\bKey\s*\([^)]+\)\s*=\s*\([^)]+\)/gi;
const SQL_NEAR_QUOTED_RE = /\b((?:at or )?near\s+)(['"`])[^'"`\r\n]{1,500}\2/gi;
const SENSITIVE_KEY_RE = /(pass|secret|token|apikey|api_key|auth|cookie|dsn|connectionstring|credential|private_key)/i;
const SQL_OR_DATA_KEY_RE =
  /^(?:raw_?sql|sql|sql_?text|sql_?message|sql_?query|sqlmessage|query|query_?text|statement|statements|script|ddl|dml|params|parameters|bindings|rows|row_?data|records|detail)$/i;
const SECRET_QUERY_PARAM_RE =
  /([?&])(assertion|code|state|token|access_token|id_token|refresh_token|code_verifier)=([^&\s#]+)/gi;

/** Scrub embedded credentials, raw SQL, and secret query parameters from a string. */
export function scrubBrowserText(text: string): string {
  let out = text
    .replace(URL_USERINFO_RE, '$1$2:***@')
    .replace(BEARER_RE, '$1 [REDACTED]')
    .replace(KEY_VALUE_RE, '$1=***')
    .replace(SECRET_QUERY_PARAM_RE, '$1$2=[REDACTED]')
    .replace(PG_KEY_VALUE_DETAIL_RE, 'Key ([REDACTED])=([REDACTED])')
    .replace(SQL_NEAR_QUOTED_RE, '$1[SQL REDACTED]');
  const idx = findInlineSqlIndex(out);
  if (idx !== -1) {
    out = `${out.slice(0, idx)}[SQL REDACTED]`;
  }
  return out;
}

/** Recursively scrub credentials, raw SQL, and sensitive keys from plain objects/arrays (bounded & cycle-safe). */
export function scrubBrowserValue(
  value: unknown,
  depth = 0,
  seen = new WeakMap<object, unknown>()
): unknown {
  if (typeof value === 'string') return scrubBrowserText(value);
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (depth > 6) return '[MaxDepth]';
  seen.set(value, '[Circular]');
  if (Array.isArray(value)) {
    const out = value.map((item) => scrubBrowserValue(item, depth + 1, seen));
    seen.set(value, out);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (SQL_OR_DATA_KEY_RE.test(k)) {
      out[k] = '[SQL REDACTED]';
    } else {
      out[k] = scrubBrowserValue(v, depth + 1, seen);
    }
  }
  seen.set(value, out);
  return out;
}

function scrubBrowserRecord(record: Record<string, unknown>): Record<string, unknown> {
  return scrubBrowserValue(record) as Record<string, unknown>;
}

/** Scrub a browser Sentry ErrorEvent before transmission. */
export function scrubBrowserEvent<T extends SentryTypes.ErrorEvent>(event: T): T {
  if (typeof event.message === 'string') {
    event.message = scrubBrowserText(event.message);
  }
  if (event.exception?.values) {
    for (const ex of event.exception.values) {
      if (typeof ex.value === 'string') ex.value = scrubBrowserText(ex.value);
    }
  }
  if (event.request) {
    if (typeof event.request.url === 'string') event.request.url = scrubBrowserText(event.request.url);
    if (typeof event.request.query_string === 'string') {
      event.request.query_string = scrubBrowserText(`?${event.request.query_string}`).replace(/^\?/, '');
    } else if (event.request.query_string && typeof event.request.query_string === 'object') {
      event.request.query_string = scrubBrowserRecord(event.request.query_string as Record<string, unknown>) as Record<
        string,
        string
      >;
    }
    delete event.request.headers;
    delete event.request.cookies;
    delete event.request.data;
  }
  if (event.user) {
    delete event.user.email;
    delete event.user.ip_address;
    delete event.user.username;
  }
  if (event.extra) {
    event.extra = scrubBrowserRecord(event.extra);
  }
  if (event.contexts) {
    event.contexts = scrubBrowserRecord(event.contexts as Record<string, unknown>) as typeof event.contexts;
  }
  if (event.tags) {
    event.tags = scrubBrowserRecord(event.tags as Record<string, unknown>) as typeof event.tags;
  }
  if (event.breadcrumbs) {
    for (const crumb of event.breadcrumbs) {
      if (typeof crumb.message === 'string') crumb.message = scrubBrowserText(crumb.message);
      if (crumb.data) crumb.data = scrubBrowserRecord(crumb.data);
    }
  }
  return event;
}

const MAX_PENDING_BOOT_ERRORS = 5;
let sentryClient: typeof SentryTypes | null = null;
let initStarted = false;
let initSettled = false;
let pendingBootErrors: Array<{ error: unknown; context?: Record<string, unknown> }> = [];

function emitToSentry(
  client: typeof SentryTypes,
  error: unknown,
  context?: Record<string, unknown>
): void {
  client.withScope((scope) => {
    if (context) {
      for (const [k, v] of Object.entries(scrubBrowserRecord(context))) {
        scope.setExtra(k, v);
      }
    }
    client.captureException(error);
  });
}

/** Fetch `/api/config` and lazily initialize `@sentry/browser` if enabled. */
export function initFrontendSentry(): void {
  if (initStarted) return;
  initStarted = true;
  void (async () => {
    try {
      const res = await fetch(`${getApiBase()}/config`, { credentials: 'include' });
      if (!res.ok) return;
      const body = (await res.json()) as { sentry?: BrowserSentryConfig };
      const cfg = body?.sentry;
      if (!cfg?.dsn || !/^https?:\/\//i.test(cfg.dsn)) return;

      const Sentry = await import('@sentry/browser');
      Sentry.init({
        dsn: cfg.dsn,
        environment: cfg.environment || 'production',
        release: cfg.release,
        beforeBreadcrumb(breadcrumb) {
          if (typeof breadcrumb.message === 'string') breadcrumb.message = scrubBrowserText(breadcrumb.message);
          if (breadcrumb.data) breadcrumb.data = scrubBrowserRecord(breadcrumb.data);
          return breadcrumb;
        },
        beforeSend(event) {
          return scrubBrowserEvent(event);
        },
      });
      sentryClient = Sentry;
      for (const item of pendingBootErrors) {
        emitToSentry(Sentry, item.error, item.context);
      }
    } catch {
      /* telemetry is strictly best-effort and never blocks or errors the UI */
    } finally {
      initSettled = true;
      pendingBootErrors = [];
    }
  })();
}

/** Forward a caught UI exception to Sentry when initialized (or queue during boot). */
export function captureFrontendException(error: unknown, context?: Record<string, unknown>): void {
  if (sentryClient) {
    emitToSentry(sentryClient, error, context);
    return;
  }
  if (!initSettled && pendingBootErrors.length < MAX_PENDING_BOOT_ERRORS) {
    pendingBootErrors.push({ error, context });
  }
}
