/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `fetch` for an address someone typed in, that only ever connects to public
 * hosts. The host is resolved once, inside the connector, and the connection
 * goes to an address from that answer: resolving to check and letting `fetch`
 * resolve again is beaten by DNS rebinding. TLS and the Host header keep the
 * URL's name, because only the lookup is replaced.
 *
 * The connector is Node's own undici `Agent`, reached through its global
 * dispatcher, the same way the code-cell and workflow guards do it.
 */
import { lookup as dnsLookup } from 'node:dns/promises';

export type PublicFetchLookup = (host: string) => Promise<Array<{ address: string; family: number }>>;

export interface PublicFetch {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** False only where Node's Agent cannot be reached; the caller must then check first. */
  pinned: boolean;
  close: () => Promise<void>;
}

const REFUSED = 'ERR_FOX_NOT_PUBLIC';
const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');
const nativeFetch = globalThis.fetch;

type LookupCallback = (
  error: Error | null,
  address?: string | Array<{ address: string; family: number }>,
  family?: number
) => void;
type AgentClass = new (options: { connect: { lookup: unknown } }) => { close: () => Promise<void> };

async function nodeAgent(): Promise<AgentClass | null> {
  try {
    // undici, and with it the global dispatcher, loads on the first use.
    await nativeFetch('data:,');
  } catch {
    return null;
  }
  const dispatcher = (globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER] as { constructor?: unknown } | undefined;
  const Agent = dispatcher?.constructor;
  // Only the plain Agent: a proxy dispatcher takes other options.
  return typeof Agent === 'function' && Agent.name === 'Agent' ? (Agent as AgentClass) : null;
}

export async function createPublicFetch(options: {
  isBlocked: (address: string) => boolean;
  lookup?: PublicFetchLookup;
}): Promise<PublicFetch> {
  const resolve = options.lookup ?? ((host) => dnsLookup(host, { all: true }));
  const lookup = (host: string, opts: { all?: boolean; family?: number | string }, done: LookupCallback) => {
    resolve(host).then((records) => {
      if (records.length === 0) return done(new Error(`Could not resolve "${host}".`));
      if (records.some((r) => options.isBlocked(r.address))) {
        return done(
          Object.assign(new Error(`Host "${host}" resolves to a private or reserved IP address.`), { code: REFUSED })
        );
      }
      if (opts?.all) return done(null, records);
      const want = opts?.family === 6 || opts?.family === 'IPv6' ? 6 : opts?.family === 4 || opts?.family === 'IPv4' ? 4 : 0;
      const pick = records.find((r) => !want || r.family === want);
      return pick ? done(null, pick.address, pick.family) : done(new Error(`"${host}" has no IPv${want} address.`));
    }, done);
  };
  const Agent = await nodeAgent();
  const dispatcher = Agent ? new Agent({ connect: { lookup } }) : null;
  return {
    pinned: dispatcher !== null,
    fetch: async (url, init) => {
      try {
        return await fetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) } as RequestInit);
      } catch (error: unknown) {
        // undici reports every connect error as "fetch failed"; say why.
        const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
        throw cause?.code === REFUSED ? cause : error;
      }
    },
    close: async () => {
      await dispatcher?.close();
    },
  };
}
