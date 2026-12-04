/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * HTTP pipes must not reach this process or cloud metadata. A public webhook
 * with a granted connection used to be able to fetch localhost:3210 from inside
 * the API, and a check-then-fetch guard was vulnerable to DNS rebinding.
 *
 * To prevent DNS rebinding, the host is resolved once per connection inside
 * undici's connector (`Agent` with a custom `connect.lookup`). TLS keeps the
 * URL's hostname for SNI and certificate validation, and the `Host` header is
 * untouched because only the address lookup is replaced.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** Resolve a hostname to all of its IP addresses (`dns.lookup` with `all: true`). */
export type HttpDnsResolver = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface PinnedHttpFetchOptions {
  /** Custom DNS resolver (tests inject one). Default: `dns/promises.lookup`. */
  resolve?: HttpDnsResolver;
  /** Allow RFC1918/CGNAT/ULA private LAN ranges; loopback & metadata remain blocked. */
  allowPrivateLan?: boolean;
  /** Custom blocked-IP predicate (tests inject one). Default: {@link isBlockedIp}. */
  isBlockedIp?: (address: string) => boolean;
  /** Underlying fetch implementation. Default: `globalThis.fetch`. */
  fetch?: typeof fetch;
}

export interface PinnedHttpFetch {
  fetch: typeof fetch;
  /** True when connections are pinned to the single vetted DNS lookup via undici's Agent. */
  pinned: boolean;
  /** Close the underlying dispatcher pool when no longer needed. */
  close: () => Promise<void>;
}

const BLOCKED_HOSTS = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata.goog',
]);

/** Error code attached to SSRF refusals so they can be unwrapped from undici's `fetch failed`. */
const REFUSED_CODE = 'ERR_FOX_HTTP_REFUSED';

function refused(target: string): Error {
  return Object.assign(
    new Error(
      `HTTP request refused: ${target} is not a public address (loopback, link-local, and cloud metadata are blocked)`,
    ),
    { code: REFUSED_CODE },
  );
}

function refusedProtocol(protocol: string): Error {
  return Object.assign(
    new Error(`HTTP request refused: ${protocol} is not allowed`),
    { code: REFUSED_CODE },
  );
}

/** Unwrap an SSRF refusal nested as `error.cause` by undici's `fetch`. */
export function unwrapHttpRefusal(error: unknown): unknown {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause && cause.code === REFUSED_CODE ? cause : error;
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

function isBlockedIpv4(ip: string, allowPrivateLan: boolean): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!v4) return false;
  const a = Number(v4[1]);
  const b = Number(v4[2]);
  const c = Number(v4[3]);
  const d = Number(v4[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;
  // Always blocked: loopback, unspecified, link-local / cloud metadata.
  if (
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 100 && b === 100 && c === 100 && d === 200)
  ) {
    return true;
  }
  if (allowPrivateLan) return false;
  // Private RFC1918, CGNAT, benchmark, multicast, and reserved ranges.
  return (
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Loopback, unspecified, link-local, cloud metadata, multicast, and (unless opted in) private LAN ranges. */
export function isBlockedIp(address: string, allowPrivateLan = false): boolean {
  const family = isIP(address);
  if (family === 4) return isBlockedIpv4(address, allowPrivateLan);
  if (family === 6) {
    const h = parseIpv6Hextets(address);
    if (!h) return true;
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zeroUntil = (n: number) => h.slice(0, n).every((x) => x === 0);
    if (h.every((x) => x === 0)) return true; // ::
    if (zeroUntil(7) && h[7] === 1) return true; // ::1
    if (zeroUntil(5) && h[5] === 0xffff) return isBlockedIpv4(v4(h[6]!, h[7]!), allowPrivateLan);
    if (zeroUntil(6)) return isBlockedIpv4(v4(h[6]!, h[7]!), allowPrivateLan);
    if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) {
      return isBlockedIpv4(v4(h[6]!, h[7]!), allowPrivateLan);
    }
    if (h[0] === 0x2002) return isBlockedIpv4(v4(h[1]!, h[2]!), allowPrivateLan);
    const first = h[0]!;
    if ((first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xff00) === 0xff00) {
      return true;
    }
    if ((first & 0xfe00) === 0xfc00) {
      // Always block AWS EC2 IPv6 IMDS (fd00:ec2::254); block all ULA unless private LAN opted in.
      if (h[0] === 0xfd00 && h[1] === 0x0ec2 && h[7] === 0x0254) return true;
      return !allowPrivateLan;
    }
    return false;
  }
  return true;
}

function hostnameOf(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw refusedProtocol(parsed.protocol);
  }
  return parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

function assertSafeTargetShape(
  url: string,
  isBlocked: (address: string) => boolean,
): string {
  let host: string;
  try {
    host = hostnameOf(url);
  } catch (error) {
    if (error instanceof TypeError) throw new Error('HTTP request URL is not valid');
    throw error;
  }
  if (BLOCKED_HOSTS.has(host) || host.endsWith('.localhost')) throw refused(host);
  if (isIP(host) && isBlocked(host)) throw refused(host);
  return host;
}

async function vettedRecords(
  host: string,
  resolve: HttpDnsResolver,
  isBlocked: (address: string) => boolean,
): Promise<Array<{ address: string; family: number }>> {
  const records = await resolve(host);
  if (records.length === 0) {
    throw Object.assign(new Error(`HTTP request failed: ${host} did not resolve`), {
      code: 'ENOTFOUND',
    });
  }
  for (const record of records) {
    if (isBlocked(record.address)) throw refused(host);
  }
  return records;
}

/** Throw when `url` would hit this host, IPv4/IPv6 loopback, link-local metadata, or private LAN. */
export async function assertHttpTargetAllowed(
  url: string,
  options: { resolveHost?: boolean; allowPrivateLan?: boolean } = {},
): Promise<void> {
  const allowPrivateLan =
    options.allowPrivateLan ?? process.env.FOXFLOW_ALLOW_PRIVATE_HTTP === 'true';
  const isBlocked = (address: string) => isBlockedIp(address, allowPrivateLan);
  const host = assertSafeTargetShape(url, isBlocked);
  if (options.resolveHost === false || isIP(host)) return;
  await vettedRecords(
    host,
    (hostname) => lookup(hostname, { all: true, verbatim: true }),
    isBlocked,
  );
}

type LookupCallback = (
  error: Error | null,
  address?: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

/** A `net.connect` lookup that resolves once and connects only to vetted addresses. */
export function createPinnedLookup(
  resolve: HttpDnsResolver,
  isBlocked: (address: string) => boolean,
) {
  return (
    hostname: string,
    options: { all?: boolean; family?: number | string },
    callback: LookupCallback,
  ) => {
    vettedRecords(hostname, resolve, isBlocked).then(
      (records) => {
        const want =
          options?.family === 4 || options?.family === 'IPv4'
            ? 4
            : options?.family === 6 || options?.family === 'IPv6'
              ? 6
              : 0;
        const usable = want ? records.filter((r) => r.family === want) : records;
        if (usable.length === 0) {
          callback(
            Object.assign(
              new Error(`HTTP request failed: ${hostname} has no IPv${want} address`),
              { code: 'ENOTFOUND' },
            ),
          );
        } else if (options?.all) {
          callback(null, usable);
        } else {
          callback(null, usable[0]!.address, usable[0]!.family);
        }
      },
      (error: Error) => callback(error),
    );
  };
}

/** Where Node's bundled undici stores its global dispatcher. */
const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

interface UndiciAgentInstance {
  close?: () => Promise<void>;
}

type UndiciAgentClass = new (options: {
  connect: { lookup: ReturnType<typeof createPinnedLookup> };
}) => UndiciAgentInstance;

/** Obtain Node's built-in undici `Agent` without adding an npm undici dependency. */
async function nodeUndiciAgent(
  nativeFetch: typeof fetch,
): Promise<UndiciAgentClass | undefined> {
  try {
    await nativeFetch('data:,');
  } catch {
    return undefined;
  }
  if (!Object.hasOwn(globalThis, GLOBAL_DISPATCHER)) return undefined;
  const dispatcher = (globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER] as
    | { constructor?: unknown; dispatch?: unknown }
    | undefined;
  const Agent = dispatcher?.constructor;
  if (typeof Agent !== 'function' || typeof dispatcher?.dispatch !== 'function') {
    return undefined;
  }
  // Only clone plain Agent so we never misconfigure a custom proxy dispatcher.
  if (Agent.name !== 'Agent') return undefined;
  return Agent as UndiciAgentClass;
}

/**
 * Create a `fetch` wrapper that pins DNS resolution to the single vetted
 * lookup inside undici's connector, eliminating check-then-fetch DNS rebinding
 * while preserving the original hostname for `Host` and TLS SNI.
 */
export async function createPinnedHttpFetch(
  options: PinnedHttpFetchOptions = {},
): Promise<PinnedHttpFetch> {
  const nativeFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const allowPrivateLan =
    options.allowPrivateLan ?? process.env.FOXFLOW_ALLOW_PRIVATE_HTTP === 'true';
  const isBlocked =
    options.isBlockedIp ?? ((address: string) => isBlockedIp(address, allowPrivateLan));
  const resolve: HttpDnsResolver =
    options.resolve ?? ((hostname) => lookup(hostname, { all: true, verbatim: true }));

  const Agent = await nodeUndiciAgent(nativeFetch);
  const dispatcher = Agent
    ? new Agent({ connect: { lookup: createPinnedLookup(resolve, isBlocked) } })
    : undefined;

  const pinnedFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const host = assertSafeTargetShape(rawUrl, isBlocked);
    if (!dispatcher && !isIP(host)) {
      await vettedRecords(host, resolve, isBlocked);
    }
    try {
      return await nativeFetch(input, {
        ...init,
        ...(dispatcher ? { dispatcher } : {}),
      } as RequestInit);
    } catch (error: unknown) {
      throw unwrapHttpRefusal(error);
    }
  }) as typeof fetch;

  return {
    fetch: pinnedFetch,
    pinned: dispatcher !== undefined,
    close: async () => {
      await dispatcher?.close?.();
    },
  };
}

let cachedPublicFetch: Promise<PinnedHttpFetch> | undefined;
let cachedPrivateLanFetch: Promise<PinnedHttpFetch> | undefined;

/**
 * Shared process-wide pinned fetch for production workflow HTTP pipes,
 * cached per `allowPrivateLan` policy to reuse undici's connection pool.
 */
export function getDefaultPinnedHttpFetch(
  allowPrivateLan = process.env.FOXFLOW_ALLOW_PRIVATE_HTTP === 'true',
): Promise<PinnedHttpFetch> {
  if (allowPrivateLan) {
    if (!cachedPrivateLanFetch) {
      cachedPrivateLanFetch = createPinnedHttpFetch({ allowPrivateLan: true }).catch((error) => {
        cachedPrivateLanFetch = undefined;
        throw error;
      });
    }
    return cachedPrivateLanFetch;
  }
  if (!cachedPublicFetch) {
    cachedPublicFetch = createPinnedHttpFetch({ allowPrivateLan: false }).catch((error) => {
      cachedPublicFetch = undefined;
      throw error;
    });
  }
  return cachedPublicFetch;
}
