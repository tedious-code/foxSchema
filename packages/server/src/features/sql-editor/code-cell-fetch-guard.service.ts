/**
 * The SSRF guard around `fetch` inside a `-- @node` code cell's sandbox.
 *
 * A cell may call public HTTP(S) endpoints from the server; it may not reach
 * loopback, private networks or cloud metadata through it. The check has to
 * hold at the moment of connecting, not just before: a guard that resolves a
 * host, approves the addresses and then lets `fetch` resolve it again is
 * beaten by DNS rebinding (public on the first answer, private on the second).
 *
 * So the host is resolved exactly once per connection, inside the connector:
 * the dispatcher handed to `fetch` connects through a lookup that refuses
 * any blocked address and returns only what it vetted. TLS keeps the URL's
 * host for SNI and certificate checks, and the Host header is unchanged,
 * because only the address lookup is replaced. Redirects are followed by hand
 * so every hop goes through the same check.
 *
 * The dispatcher is Node's own: `fetch` is undici, and undici keeps its
 * global dispatcher at `globalThis[Symbol.for('undici.globalDispatcher.1')]`
 * — the documented hand-off between undici copies — whose class is undici's
 * `Agent`, constructed here with a `connect.lookup`. No npm undici is bundled.
 * The class is captured when the guard is created, which in the sandbox is
 * before any cell code runs, so a cell cannot plant a different one; it must
 * be undici's plain `Agent` (not, say, an `EnvHttpProxyAgent`). Where it is
 * not available the guard still works but checks before connecting instead
 * (`pinned: false`); a unit test fails on any Node where that happens.
 *
 * In the sandbox, {@link prepareSandboxFetch} then replaces that global
 * dispatcher with one that refuses everything: Node's own Agent there has no
 * guard at all, and code that reached `globalThis` could call `.request()` on
 * it directly — to a literal address, which never passes through a lookup.
 *
 * Pure module: no side effects at import, so the sandbox bundles it and the
 * tests exercise it directly.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** Resolve a hostname to every address it has (dns.lookup `all: true`). */
export type FetchResolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface GuardedFetchOptions {
  /** Name resolution (tests inject one). Default: the system resolver. */
  resolve?: FetchResolver;
  /** Which addresses are refused (tests inject one). Default: {@link isBlockedFetchIp}. */
  isBlockedIp?: (address: string) => boolean;
}

export interface GuardedFetch {
  fetch: typeof fetch;
  /** True when connections go only to the addresses the guard vetted. */
  pinned: boolean;
}

const BLOCKED_FETCH_HOSTS = new Set(['localhost', 'metadata.google.internal', 'metadata.goog']);

const V4_PRIVATE_CIDRS: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT + Alibaba metadata 100.100.100.200
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local & AWS/GCP/Azure cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

/** Error code on a refusal, so it can be told apart from a network failure. */
const REFUSED = 'ERR_FOX_FETCH_REFUSED';

function refused(message: string): Error {
  return Object.assign(new Error(message), { code: REFUSED });
}

function v4Int(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function parseIpv6Hextets(address: string): number[] | null {
  let a = address.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (dotted) {
    const o = dotted.slice(1).map(Number);
    if (o.some((n) => n > 255)) return null;
    a = `${a.slice(0, dotted.index)}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const parts = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

/** Loopback, private, link-local, CGNAT, multicast, reserved — anything not public. */
export function isBlockedFetchIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const n = v4Int(address);
    return V4_PRIVATE_CIDRS.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (v4Int(base) & mask);
    });
  }
  if (family === 6) {
    const h = parseIpv6Hextets(address);
    if (!h) return true;
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zeroUntil = (n: number) => h.slice(0, n).every((x) => x === 0);
    if (h.every((x) => x === 0)) return true; // ::
    if (zeroUntil(7) && h[7] === 1) return true; // ::1
    if (zeroUntil(5) && h[5] === 0xffff) return isBlockedFetchIp(v4(h[6]!, h[7]!));
    if (zeroUntil(6)) return isBlockedFetchIp(v4(h[6]!, h[7]!));
    if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) {
      return isBlockedFetchIp(v4(h[6]!, h[7]!));
    }
    if (h[0] === 0x2002) return isBlockedFetchIp(v4(h[1]!, h[2]!));
    const first = h[0]!;
    return (
      (first & 0xfe00) === 0xfc00 ||
      (first & 0xffc0) === 0xfe80 ||
      (first & 0xffc0) === 0xfec0 ||
      (first & 0xff00) === 0xff00
    );
  }
  return true;
}

/** Resolve `host` and refuse it if any address is blocked; returns the vetted records. */
async function vettedRecords(
  host: string,
  resolve: FetchResolver,
  isBlocked: (address: string) => boolean
): Promise<Array<{ address: string; family: number }>> {
  const records = await resolve(host);
  if (records.length === 0) {
    throw Object.assign(new Error(`Code cell fetch: ${host} did not resolve`), { code: 'ENOTFOUND' });
  }
  for (const record of records) {
    if (isBlocked(record.address)) {
      throw refused(`Code cell fetch refused: ${host} resolves to a non-public address`);
    }
  }
  return records;
}

/**
 * The URL checks that need no DNS: scheme, blocked names, IP literals. A
 * literal never reaches the connector's lookup, so it is checked here.
 */
function assertSafeUrlShape(rawUrl: string, isBlocked: (address: string) => boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Code cell fetch URL is not valid');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw refused(`Code cell fetch refused: protocol ${parsed.protocol} is not allowed`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (BLOCKED_FETCH_HOSTS.has(host) || host.endsWith('.localhost')) {
    throw refused(`Code cell fetch refused: ${host} is not a public address`);
  }
  if (isIP(host) && isBlocked(host)) {
    throw refused(`Code cell fetch refused: ${host} is not a public address`);
  }
  return host;
}

type LookupCallback = (
  error: Error | null,
  address?: string | Array<{ address: string; family: number }>,
  family?: number
) => void;

/** A `net.connect` lookup that resolves once and connects only to vetted addresses. */
function pinnedLookup(resolve: FetchResolver, isBlocked: (address: string) => boolean) {
  return (hostname: string, options: { all?: boolean; family?: number | string }, callback: LookupCallback) => {
    vettedRecords(hostname, resolve, isBlocked).then(
      (records) => {
        const want = options?.family === 4 || options?.family === 'IPv4' ? 4
          : options?.family === 6 || options?.family === 'IPv6' ? 6 : 0;
        const usable = want ? records.filter((r) => r.family === want) : records;
        if (usable.length === 0) {
          callback(Object.assign(new Error(`Code cell fetch: ${hostname} has no IPv${want} address`), { code: 'ENOTFOUND' }));
        } else if (options?.all) {
          callback(null, usable);
        } else {
          callback(null, usable[0]!.address, usable[0]!.family);
        }
      },
      (error: Error) => callback(error)
    );
  };
}

/** Where undici (Node's fetch) keeps its global dispatcher. */
const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

type AgentClass = new (options: { connect: { lookup: ReturnType<typeof pinnedLookup> } }) => unknown;

/**
 * undici's `Agent`, from the global dispatcher Node's fetch installs. A
 * `data:` fetch loads undici without touching the network.
 */
async function nodeUndiciAgent(nativeFetch: typeof fetch): Promise<AgentClass | undefined> {
  const key = GLOBAL_DISPATCHER;
  try {
    await nativeFetch('data:,');
  } catch {
    return undefined;
  }
  if (!Object.hasOwn(globalThis, key)) return undefined;
  const dispatcher = (globalThis as Record<symbol, unknown>)[key] as
    | { constructor?: unknown; dispatch?: unknown }
    | undefined;
  const Agent = dispatcher?.constructor;
  if (typeof Agent !== 'function' || typeof dispatcher?.dispatch !== 'function') return undefined;
  // Cloned with only `connect.lookup` changed, so it must be the plain Agent:
  // a proxy agent's options mean something else.
  if (Agent.name !== 'Agent') return undefined;
  return Agent as AgentClass;
}

/**
 * A dispatcher that refuses every request: what code inside the sandbox finds
 * at undici's global-dispatcher symbol instead of Node's unguarded Agent.
 * Every undici entry point (`request`, `stream`, `pipeline`, `connect`,
 * `upgrade`, and fetch without its own dispatcher) goes through `dispatch`.
 */
class RefusingDispatcher {
  private refusal(): Error {
    return refused('Code cell network access goes through fetch only');
  }
  dispatch(): boolean {
    throw this.refusal();
  }
  request(): Promise<never> {
    return Promise.reject(this.refusal());
  }
  stream(): Promise<never> {
    return Promise.reject(this.refusal());
  }
  pipeline(): never {
    throw this.refusal();
  }
  connect(): Promise<never> {
    return Promise.reject(this.refusal());
  }
  upgrade(): Promise<never> {
    return Promise.reject(this.refusal());
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
  destroy(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Sandbox only — never in the API process, whose own fetch uses the global
 * dispatcher. Builds the guarded fetch, then pins a {@link RefusingDispatcher}
 * at undici's global symbol (not writable, not configurable), so the
 * unguarded Agent — and its constructor — are out of reach. Call before any
 * cell code runs.
 */
export async function prepareSandboxFetch(options: GuardedFetchOptions = {}): Promise<GuardedFetch> {
  const guarded = await createGuardedFetch(globalThis.fetch.bind(globalThis), options);
  Object.defineProperty(globalThis, GLOBAL_DISPATCHER, {
    value: Object.freeze(new RefusingDispatcher()),
    writable: false,
    configurable: false,
    enumerable: false,
  });
  return guarded;
}

const MAX_CODE_CELL_REDIRECTS = 5;

/** Credential and API-key headers stripped whenever a redirect crosses origins. */
const CROSS_ORIGIN_STRIPPED_HEADERS = [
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
  'host',
] as const;

type GuardedRequestInit = RequestInit & { duplex?: 'half' };

function isStreamingBody(body: unknown): boolean {
  if (body === null || body === undefined || typeof body !== 'object') return false;
  if (body instanceof ReadableStream) return true;
  if (
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof URLSearchParams ||
    body instanceof FormData ||
    body instanceof Blob
  ) {
    return false;
  }
  return Symbol.asyncIterator in body || Symbol.iterator in body;
}

/**
 * Resolve `fetch(input, init)` into a concrete URL, normalized `RequestInit`,
 * and caller-requested redirect mode matching Fetch `Request` + `init` precedence.
 */
function buildGuardedRequestState(
  input: string | URL | Request,
  init?: GuardedRequestInit
): { url: string; init: GuardedRequestInit; redirectMode: RequestRedirect } {
  const isReq = input instanceof Request;
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const redirectMode: RequestRedirect =
    init?.redirect ?? (isReq ? input.redirect : 'follow');

  const method = init?.method !== undefined ? init.method : isReq ? input.method : undefined;
  const headers =
    init?.headers !== undefined
      ? new Headers(init.headers)
      : isReq
        ? new Headers(input.headers)
        : undefined;

  const hasInitBody = init !== undefined && 'body' in init && init.body !== undefined;
  const normalizedMethod = (method ?? 'GET').toUpperCase();
  const body = hasInitBody
    ? init.body
    : isReq && input.body !== null && normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD'
      ? input.body
      : undefined;

  const hasInitSignal = init !== undefined && 'signal' in init && init.signal !== undefined;
  const signal = hasInitSignal ? init.signal : isReq ? input.signal : undefined;

  const reqDuplex = isReq ? (input as Request & { duplex?: 'half' }).duplex : undefined;
  const explicitDuplex = init?.duplex;
  const duplex =
    explicitDuplex !== undefined
      ? explicitDuplex
      : body !== undefined && body !== null && (isStreamingBody(body) || (isReq && !hasInitBody))
        ? (reqDuplex ?? 'half')
        : undefined;

  const nextInit: GuardedRequestInit = {
    ...(isReq
      ? {
          cache: input.cache,
          credentials: input.credentials,
          integrity: input.integrity,
          keepalive: input.keepalive,
          mode: input.mode,
          referrer: input.referrer,
          referrerPolicy: input.referrerPolicy,
        }
      : {}),
    ...init,
    ...(method !== undefined ? { method } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(duplex !== undefined ? { duplex } : {}),
    redirect: 'manual',
  };
  // Never allow caller init to smuggle its own undici dispatcher, even in the unpinned fallback.
  delete (nextInit as Record<string, unknown>).dispatcher;
  if (body === undefined) delete nextInit.body;
  if (duplex === undefined) delete nextInit.duplex;
  if (signal === undefined) delete nextInit.signal;

  return { url, init: nextInit, redirectMode };
}

/** The cause a refusal surfaces as; fetch wraps connector errors in "fetch failed". */
function unwrapRefusal(error: unknown): unknown {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause && cause.code === REFUSED ? cause : error;
}

/**
 * Build the guarded `fetch`. Call before any untrusted code runs: it captures
 * the dispatcher class from the global scope.
 */
export async function createGuardedFetch(
  nativeFetch: typeof fetch,
  options: GuardedFetchOptions = {}
): Promise<GuardedFetch> {
  const resolve: FetchResolver =
    options.resolve ?? ((hostname) => dnsLookup(hostname, { all: true, verbatim: true }));
  const isBlocked = options.isBlockedIp ?? isBlockedFetchIp;
  const Agent = await nodeUndiciAgent(nativeFetch);
  const dispatcher = Agent ? new Agent({ connect: { lookup: pinnedLookup(resolve, isBlocked) } }) : undefined;

  const guarded = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const initial = buildGuardedRequestState(input, init as GuardedRequestInit | undefined);
    let currentUrl = initial.url;
    let currentInit: GuardedRequestInit = initial.init;
    const redirectMode = initial.redirectMode;

    for (let hop = 0; hop <= MAX_CODE_CELL_REDIRECTS; hop++) {
      const host = assertSafeUrlShape(currentUrl, isBlocked);
      // Unpinned fallback only: check now, and fetch resolves again (racy).
      if (!dispatcher && !isIP(host)) await vettedRecords(host, resolve, isBlocked);
      let response: Response;
      try {
        // The dispatcher is set last, so a cell's own `init.dispatcher` cannot replace it.
        response = await nativeFetch(currentUrl, {
          ...currentInit,
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit);
      } catch (error: unknown) {
        throw unwrapRefusal(error);
      }
      if (response.status < 300 || response.status >= 400) return response;
      const location = response.headers.get('location');
      if (!location) return response;
      if (redirectMode === 'manual') return response;

      // Cancel the intermediate redirect body before throwing or following the
      // next hop so undici releases the socket/connection back to its pool.
      await response.body?.cancel().catch(() => {});

      if (redirectMode === 'error') {
        throw new TypeError('Code cell fetch failed: redirect mode is error');
      }
      if (hop === MAX_CODE_CELL_REDIRECTS) {
        throw new Error(`Code cell fetch exceeded maximum redirects (${MAX_CODE_CELL_REDIRECTS})`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      const sameOrigin = new URL(nextUrl).origin === new URL(currentUrl).origin;
      const nextHeaders = new Headers(currentInit.headers);
      if (!sameOrigin) {
        for (const header of CROSS_ORIGIN_STRIPPED_HEADERS) {
          nextHeaders.delete(header);
        }
      }
      const method = (currentInit.method ?? 'GET').toUpperCase();
      const dropBodyToGet =
        (response.status === 303 && method !== 'GET' && method !== 'HEAD') ||
        ((response.status === 301 || response.status === 302) && method === 'POST');
      if (dropBodyToGet) {
        nextHeaders.delete('content-length');
        nextHeaders.delete('content-type');
        nextHeaders.delete('content-encoding');
        nextHeaders.delete('content-language');
        nextHeaders.delete('content-location');
      }
      currentInit = {
        ...currentInit,
        method: dropBodyToGet ? 'GET' : method,
        headers: nextHeaders,
        redirect: 'manual',
      };
      if (dropBodyToGet) {
        delete currentInit.body;
        delete currentInit.duplex;
      }
      currentUrl = nextUrl;
    }
    throw new Error('Code cell fetch redirect loop aborted');
  }) as typeof fetch;

  return { fetch: guarded, pinned: dispatcher !== undefined };
}
