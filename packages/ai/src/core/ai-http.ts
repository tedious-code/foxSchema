/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What every AI service has in common: one request, and what to say when it
 * fails. Neither the key, the question nor the answer is ever logged, and an
 * error says what to do without quoting them.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AiDown, AiError } from './ai-error';

const TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
export const MODELS_MAX_BYTES = 2 * 1024 * 1024;

const WHERE = 'App users & roles → AI';
const METADATA_REFUSED = 'ERR_FOX_AI_METADATA';
const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');
const nativeFetch = globalThis.fetch;

export type AiDnsLookup = (host: string) => Promise<Array<{ address: string; family: number }>>;

export interface CallAiOptions {
  maxBytes?: number;
  lookup?: AiDnsLookup;
}

type LookupCallback = (
  error: Error | null,
  address?: string | Array<{ address: string; family: number }>,
  family?: number
) => void;

type AgentClass = new (options: { connect: { lookup: unknown } }) => { close: () => Promise<void> };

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
  const parts = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

function isMetadataIpv4(ip: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!v4) return false;
  const a = Number(v4[1]);
  const b = Number(v4[2]);
  const c = Number(v4[3]);
  const d = Number(v4[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;
  // Link-local / AWS/GCP/Azure IMDS (169.254.0.0/16), Alibaba (100.100.100.200), Oracle (192.0.0.192).
  return (
    (a === 169 && b === 254) ||
    (a === 100 && b === 100 && c === 100 && d === 200) ||
    (a === 192 && b === 0 && c === 0 && d === 192)
  );
}

/**
 * Link-local and cloud instance metadata IPs that an AI endpoint must never hit,
 * while intentionally preserving loopback (127.0.0.1, ::1) and private RFC1918 LANs
 * for local models such as Ollama.
 */
export function isMetadataIp(address: string): boolean {
  const clean = address.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(clean);
  if (family === 4) return isMetadataIpv4(clean);
  if (family === 6) {
    const h = parseIpv6Hextets(clean);
    if (!h) return true;
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zeroUntil = (n: number) => h.slice(0, n).every((x) => x === 0);
    // fe80::/10 link-local
    if ((h[0]! & 0xffc0) === 0xfe80) return true;
    // AWS EC2 IPv6 IMDS (fd00:ec2::254)
    if (h[0] === 0xfd00 && h[1] === 0x0ec2 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 0x0254) {
      return true;
    }
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (zeroUntil(5) && h[5] === 0xffff) return isMetadataIpv4(v4(h[6]!, h[7]!));
    // IPv4-compatible IPv6 (::/96), excluding :: and ::1
    if (zeroUntil(6) && !(h[6] === 0 && (h[7] === 0 || h[7] === 1))) return isMetadataIpv4(v4(h[6]!, h[7]!));
    // NAT64 well-known prefix (64:ff9b::/96)
    if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) {
      return isMetadataIpv4(v4(h[6]!, h[7]!));
    }
    // 6to4 (2002::/16)
    if (h[0] === 0x2002) return isMetadataIpv4(v4(h[1]!, h[2]!));
    return false;
  }
  return false;
}

/** Where cloud machines keep their own credentials (hostname or IP literal). */
export function isMetadataHost(host: string): boolean {
  const clean = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    clean === 'metadata' ||
    clean === 'metadata.google.internal' ||
    clean.endsWith('.metadata.google.internal') ||
    clean === 'metadata.goog' ||
    clean.endsWith('.metadata.goog') ||
    clean.startsWith('metadata.')
  ) {
    return true;
  }
  return isIP(clean) !== 0 && isMetadataIp(clean);
}

/** A connect-time DNS lookup that refuses cloud metadata / link-local IPs while preserving local/private hosts. */
export function createAiPinnedLookup(resolve: AiDnsLookup = (host) => dnsLookup(host, { all: true, verbatim: true })) {
  return (host: string, opts: { all?: boolean; family?: number | string }, done: LookupCallback) => {
    resolve(host).then((records) => {
      if (records.length === 0) return done(new Error(`Could not resolve "${host}".`));
      if (records.some((r) => isMetadataIp(r.address))) {
        return done(
          Object.assign(new Error(`Host "${host}" resolves to a cloud metadata or link-local address.`), { code: METADATA_REFUSED })
        );
      }
      if (opts?.all) return done(null, records);
      const want = opts?.family === 6 || opts?.family === 'IPv6' ? 6 : opts?.family === 4 || opts?.family === 'IPv4' ? 4 : 0;
      const pick = records.find((r) => !want || r.family === want);
      return pick ? done(null, pick.address, pick.family) : done(new Error(`"${host}" has no IPv${want} address.`));
    }, done);
  };
}

let cachedAgentClass: Promise<AgentClass | null> | undefined;
let cachedDefaultDispatcher: Promise<{ close: () => Promise<void> } | null> | undefined;

async function nodeAgent(): Promise<AgentClass | null> {
  if (!cachedAgentClass) {
    cachedAgentClass = (async () => {
      try {
        await nativeFetch('data:,');
      } catch {
        return null;
      }
      const dispatcher = (globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER] as { constructor?: unknown } | undefined;
      const Agent = dispatcher?.constructor;
      return typeof Agent === 'function' && Agent.name === 'Agent' ? (Agent as AgentClass) : null;
    })();
  }
  return cachedAgentClass;
}

async function getDefaultDispatcher(): Promise<{ close: () => Promise<void> } | null> {
  if (!cachedDefaultDispatcher) {
    cachedDefaultDispatcher = nodeAgent().then((Agent) => (Agent ? new Agent({ connect: { lookup: createAiPinnedLookup() } }) : null));
  }
  return cachedDefaultDispatcher;
}

function isMetadataRefusal(error: unknown): boolean {
  const err = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return err?.code === METADATA_REFUSED || err?.cause?.code === METADATA_REFUSED;
}

async function readBoundedJson<T>(res: Response, maxBytes: number): Promise<T> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new AiError('unavailable', 'The AI answer was too large. Try again.');
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new AiError('unavailable', 'The AI answer was too large. Try again.');
    }
    return JSON.parse(text) as T;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AiError('unavailable', 'The AI answer was too large. Try again.');
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks, total));
  return JSON.parse(text) as T;
}

function refusalFor(who: string, status: number, retryAfter: string | null): AiError {
  const wait = Number(retryAfter);
  const later = Number.isFinite(wait) && wait > 0 ? { retryAfterSec: Math.ceil(wait) } : undefined;
  if (status === 401) return new AiError('unavailable', `${who} did not accept the AI key. An admin can replace it in ${WHERE}.`);
  if (status === 402) return new AiError('unavailable', `The ${who} account behind the AI key has a billing problem or no credit left.`);
  if (status === 403) return new AiError('unavailable', `The AI key may not use this model. An admin can choose another in ${WHERE}.`);
  if (status === 404) return new AiError('unavailable', `${who} does not offer the chosen model to this key. An admin can choose another in ${WHERE}.`);
  if (status === 413) return new AiError('payload_too_large', 'The question is too large for the AI.');
  if (status === 429) return new AiDown('unavailable', `The AI key has reached its limit at ${who}. Try again in a little while.`, later);
  if (status >= 500) return new AiDown('unavailable', `${who} is busy or has a problem right now. Try again in a little while.`, later);
  // A 400 is mostly Fox's own mistake, but an empty balance is one too.
  return new AiError(
    'unavailable',
    `${who} refused the request (${status}). Check that the account behind the AI key has credit and that the model can use tools.`
  );
}

/** The answer's JSON. */
export async function callAi<T>(
  who: string,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
  options?: CallAiOptions
): Promise<T> {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    throw new AiError('invalid_input', 'Fox cannot use this address for an AI.');
  }
  if (isMetadataHost(host)) {
    throw new AiError('invalid_input', 'Fox cannot use this address for an AI.');
  }

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const failed = (otherwise: AiError): AiError => {
    if (signal?.aborted) return new AiError('unavailable', 'Stopped.');
    return timeout.aborted ? new AiDown('timeout', 'The AI took too long to answer. Try a shorter question or a faster model.') : otherwise;
  };

  let customDispatcher: { close: () => Promise<void> } | null = null;
  let dispatcher: { close: () => Promise<void> } | null = null;
  if (options?.lookup) {
    const Agent = await nodeAgent();
    if (Agent) {
      customDispatcher = new Agent({ connect: { lookup: createAiPinnedLookup(options.lookup) } });
      dispatcher = customDispatcher;
    } else if (!isIP(host.replace(/^\[|\]$/g, ''))) {
      const records = await options.lookup(host);
      if (records.some((r) => isMetadataIp(r.address))) {
        throw new AiError('invalid_input', 'Fox cannot use this address for an AI.');
      }
    }
  } else {
    dispatcher = await getDefaultDispatcher();
    if (!dispatcher && globalThis.fetch === nativeFetch && !isIP(host.replace(/^\[|\]$/g, ''))) {
      try {
        const records = await dnsLookup(host, { all: true, verbatim: true });
        if (records.some((r) => isMetadataIp(r.address))) {
          throw new AiError('invalid_input', 'Fox cannot use this address for an AI.');
        }
      } catch (error) {
        if (error instanceof AiError) throw error;
      }
    }
  }

  let res: Response;
  try {
    // A redirect would carry the key to another host.
    res = await fetch(url, {
      ...init,
      ...(dispatcher ? { dispatcher } : {}),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    } as RequestInit);
  } catch (error: unknown) {
    if (isMetadataRefusal(error)) {
      throw new AiError('invalid_input', 'Fox cannot use this address for an AI.');
    }
    throw failed(new AiDown('unavailable', `Fox could not reach ${who}. Check that this server can connect to it.`));
  } finally {
    await customDispatcher?.close().catch(() => undefined);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw refusalFor(who, res.status, res.headers.get('retry-after'));
  }
  try {
    return await readBoundedJson<T>(res, options?.maxBytes ?? DEFAULT_MAX_BYTES);
  } catch (error: unknown) {
    if (error instanceof AiError) throw error;
    throw failed(new AiError('unavailable', 'The AI answer was cut off. Try again.'));
  }
}

export const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
