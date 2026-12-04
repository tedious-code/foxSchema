/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { createServer, type IncomingMessage } from 'node:http';
import { createConnection } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertHttpTargetAllowed,
  createPinnedHttpFetch,
  createPinnedLookup,
  isBlockedIp,
  type HttpDnsResolver,
} from './http-target.js';

describe('assertHttpTargetAllowed', () => {
  it.each([
    'http://localhost/api/health',
    'http://127.0.0.1:3210/api/hooks/x',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]:3210/',
    'http://[::ffff:7f00:1]:3210/',
    'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://100.100.100.200/latest/meta-data/',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/',
    'http://10.0.0.1/internal',
    'http://172.16.0.5/internal',
    'http://192.168.1.10/admin',
    'http://100.64.0.1/tailscale',
    'http://[::ffff:10.0.0.1]/',
    'http://[64:ff9b::127.0.0.1]/',
  ])('refuses %s', async (url) => {
    await expect(assertHttpTargetAllowed(url, { resolveHost: false })).rejects.toThrow(/not a public address/);
  });

  it('allows a public HTTPS URL without resolving DNS when a test fetch is injected', async () => {
    await expect(
      assertHttpTargetAllowed('https://api.example.com/items', { resolveHost: false }),
    ).resolves.toBeUndefined();
  });

  it('classifies public vs private/loopback/metadata IPs accurately', () => {
    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('2606:4700::1111')).toBe(false);
    expect(isBlockedIp('10.0.0.1', false)).toBe(true);
    expect(isBlockedIp('10.0.0.1', true)).toBe(false);
    // Loopback and cloud metadata stay blocked even with allowPrivateLan=true.
    expect(isBlockedIp('127.0.0.1', true)).toBe(true);
    expect(isBlockedIp('169.254.169.254', true)).toBe(true);
    expect(isBlockedIp('fd00:ec2::254', true)).toBe(true);
  });
});

function canConnectLoopback(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

describe('createPinnedHttpFetch (DNS-rebinding SSRF protection)', () => {
  const hits: string[] = [];
  let port = 0;
  let server: ReturnType<typeof createServer>;
  let loopbackAllowed = false;

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res) => {
      hits.push(String(req.headers.host));
      res.end('reached');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
    loopbackAllowed = await canConnectLoopback(port);
    hits.length = 0;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const blockLoopbackV4 = (ip: string) => ip.startsWith('127.');

  function rebindingResolver(...answers: string[]): HttpDnsResolver & { calls: string[] } {
    const calls: string[] = [];
    const resolve = (async (hostname: string) => {
      calls.push(hostname);
      const address = answers[Math.min(calls.length - 1, answers.length - 1)]!;
      return [{ address, family: address.includes(':') ? 6 : 4 }];
    }) as HttpDnsResolver & { calls: string[] };
    resolve.calls = calls;
    return resolve;
  }

  it('uses undici Agent IP pinning on this Node runtime', async () => {
    const pinned = await createPinnedHttpFetch();
    try {
      expect(pinned.pinned).toBe(true);
    } finally {
      await pinned.close();
    }
  });

  it('createPinnedLookup resolves once, vets every address, and respects IP family filters', async () => {
    // Multi-record response with one public and one private IP must be refused outright.
    const mixedLookup = createPinnedLookup(
      async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
      (ip) => isBlockedIp(ip, false),
    );
    await expect(
      new Promise((resolve, reject) => {
        mixedLookup('dual.test', {}, (err, addr) => (err ? reject(err) : resolve(addr)));
      }),
    ).rejects.toThrow(/not a public address/);

    // Public-only response returns vetted IP on a single lookup and supports `all: true` + family filtering.
    const rebind = rebindingResolver('93.184.216.34', '127.0.0.1');
    const safeLookup = createPinnedLookup(rebind, (ip) => isBlockedIp(ip, false));
    const single = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      safeLookup('public.test', { family: 4 }, (err, address, family) => {
        if (err) reject(err);
        else resolve({ address: String(address), family: Number(family) });
      });
    });
    expect(single).toEqual({ address: '93.184.216.34', family: 4 });
    expect(rebind.calls).toEqual(['public.test']);

    // Empty DNS result rejects with ENOTFOUND.
    const emptyLookup = createPinnedLookup(async () => [], () => false);
    await expect(
      new Promise((resolve, reject) => {
        emptyLookup('missing.test', {}, (err, addr) => (err ? reject(err) : resolve(addr)));
      }),
    ).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });

  it('attaches the pinned undici Agent dispatcher to outgoing requests and blocks literal private IPs before DNS', async () => {
    const resolve = rebindingResolver('93.184.216.34');
    let seenDispatcher: unknown;
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === 'data:,') return globalThis.fetch(input);
      seenDispatcher = (init as { dispatcher?: unknown } | undefined)?.dispatcher;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const pinned = await createPinnedHttpFetch({ resolve, fetch: fakeFetch });
    try {
      expect(pinned.pinned).toBe(true);
      await expect(pinned.fetch('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
        /not a public address/,
      );
      expect(resolve.calls).toEqual([]);

      const res = await pinned.fetch('https://api.example.com/data');
      expect(await res.text()).toBe('ok');
      expect(seenDispatcher).toBeDefined();
      expect((seenDispatcher as { constructor?: { name?: string } }).constructor?.name).toBe('Agent');
    } finally {
      await pinned.close();
    }
  });

  it('refuses a hostname that resolves to a blocked IP without connecting', async () => {
    hits.length = 0;
    const pinned = await createPinnedHttpFetch({
      resolve: rebindingResolver('127.0.0.1'),
      isBlockedIp: blockLoopbackV4,
    });
    try {
      await expect(pinned.fetch(`http://private.test:${port}/`)).rejects.toThrow(/not a public address/);
      expect(hits).toEqual([]);
    } finally {
      await pinned.close();
    }
  });

  it('pins the connection to the single vetted DNS answer so DNS rebinding cannot reach a private IP', async () => {
    if (!loopbackAllowed) return; // OS sandbox disallows outbound loopback TCP connect()
    const seen: string[] = [];
    const makeListener = (label: string) =>
      createServer((_req, res) => {
        seen.push(label);
        res.end(label);
      });

    const v6 = makeListener('public');
    const v6Port = await new Promise<number | null>((resolve) => {
      v6.once('error', () => resolve(null));
      v6.listen(0, '::1', () => resolve((v6.address() as { port: number }).port));
    });
    if (v6Port === null) return; // IPv6 loopback unavailable in this environment

    const v4 = makeListener('private');
    await new Promise<void>((resolve) => v4.listen(v6Port, '127.0.0.1', resolve));

    const resolve = rebindingResolver('::1', '127.0.0.1');
    const pinned = await createPinnedHttpFetch({ resolve, isBlockedIp: blockLoopbackV4 });
    try {
      const response = await pinned.fetch(`http://rebind.test:${v6Port}/`);
      expect(await response.text()).toBe('public');
      expect(seen).toEqual(['public']);
      expect(resolve.calls).toEqual(['rebind.test']);
    } finally {
      await pinned.close();
      await new Promise<void>((r) => v4.close(() => r()));
      await new Promise<void>((r) => v6.close(() => r()));
    }
  });

  it('preserves the original Host header when connecting to the pinned IP', async () => {
    if (!loopbackAllowed) return; // OS sandbox disallows outbound loopback TCP connect()
    hits.length = 0;
    const resolve = rebindingResolver('127.0.0.1');
    const pinned = await createPinnedHttpFetch({
      resolve,
      isBlockedIp: () => false,
    });
    try {
      const response = await pinned.fetch(`http://api.allowed.test:${port}/`);
      expect(await response.text()).toBe('reached');
      expect(hits).toEqual([`api.allowed.test:${port}`]);
      expect(resolve.calls).toEqual(['api.allowed.test']);
    } finally {
      await pinned.close();
    }
  });
});
