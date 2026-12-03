/**
 * The SSRF guard a `-- @node` cell's `fetch` goes through.
 *
 * The guard used to resolve a host, check the addresses, and then let fetch
 * resolve it again to connect. A DNS server that answers a public address the
 * first time and a private one the second (DNS rebinding) walked straight past
 * it. These tests stand in for such a server with an injected resolver, and a
 * local HTTP server as the "private" target that must never be reached.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuardedFetch, isBlockedFetchIp, type FetchResolver } from './code-cell-fetch-guard.service';

/** What the local server saw: the Host header of every request. */
const hits: string[] = [];
let port = 0;
let server: ReturnType<typeof createServer>;

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res) => {
    hits.push(String(req.headers.host));
    if (req.url === '/redirect') {
      res.writeHead(302, { location: `http://second.test:${port}/` });
      res.end();
      return;
    }
    res.end('reached');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

/** In these tests 127.x stands for "private" and everything else for "public". */
const blockLoopbackV4 = (ip: string) => ip.startsWith('127.');

/** A resolver that answers each lookup from `answers` in turn (the last repeats). */
function rebinding(...answers: string[]): FetchResolver & { calls: string[] } {
  const calls: string[] = [];
  const resolve = (async (hostname: string) => {
    calls.push(hostname);
    const address = answers[Math.min(calls.length - 1, answers.length - 1)]!;
    return [{ address, family: address.includes(':') ? 6 : 4 }];
  }) as FetchResolver & { calls: string[] };
  resolve.calls = calls;
  return resolve;
}

describe('the code-cell fetch guard', () => {
  it('pins the connection on this Node (the guard is not check-then-resolve-again)', async () => {
    const guard = await createGuardedFetch(fetch);
    expect(guard.pinned).toBe(true);
  });

  it('connects to the address it vetted, so DNS rebinding cannot reach a private host', async () => {
    // Two servers on one port: ::1 plays the public host the resolver names
    // first, 127.0.0.1 the private one it names on any later lookup. A guard
    // that checked and then let the connection resolve again would reach
    // 127.0.0.1 (through this resolver) or nothing at all (through the
    // system's, which has never heard of rebind.test). Only a connection
    // pinned to the one vetted answer reaches ::1 — which is what this asserts.
    const seen: string[] = [];
    const listener = (label: string) =>
      createServer((_req, res) => {
        seen.push(label);
        res.end(label);
      });
    const v6 = listener('public');
    const v6Port = await new Promise<number | null>((resolve) => {
      v6.once('error', () => resolve(null));
      v6.listen(0, '::1', () => resolve((v6.address() as { port: number }).port));
    });
    if (v6Port === null) return; // no IPv6 loopback on this machine
    const v4 = listener('private');
    await new Promise<void>((r) => v4.listen(v6Port, '127.0.0.1', r));
    try {
      const resolve = rebinding('::1', '127.0.0.1');
      const guard = await createGuardedFetch(fetch, { resolve, isBlockedIp: blockLoopbackV4 });
      const res = await guard.fetch(`http://rebind.test:${v6Port}/`);
      expect(await res.text()).toBe('public');
      expect(seen, 'the request went somewhere other than the vetted address').toEqual(['public']);
      expect(resolve.calls).toEqual(['rebind.test']);
    } finally {
      await new Promise<void>((r) => v4.close(() => r()));
      await new Promise<void>((r) => v6.close(() => r()));
    }
  });

  it('refuses a host that resolves to a blocked address, with the reason', async () => {
    hits.length = 0;
    const guard = await createGuardedFetch(fetch, {
      resolve: rebinding('127.0.0.1'),
      isBlockedIp: blockLoopbackV4,
    });
    await expect(guard.fetch(`http://private.test:${port}/`)).rejects.toThrow(
      /private\.test resolves to a non-public address/
    );
    expect(hits).toEqual([]);
  });

  it('reaches an allowed host once, at the vetted address, with its own Host header', async () => {
    hits.length = 0;
    const resolve = rebinding('127.0.0.1');
    const guard = await createGuardedFetch(fetch, { resolve, isBlockedIp: () => false });
    const res = await guard.fetch(`http://allowed.test:${port}/`);
    expect(await res.text()).toBe('reached');
    expect(hits).toEqual([`allowed.test:${port}`]);
    expect(resolve.calls).toEqual(['allowed.test']);
  });

  it('checks every redirect hop again', async () => {
    hits.length = 0;
    // first.test is allowed (and is the local server); second.test is not.
    const resolve = (async (hostname: string) => [
      { address: hostname === 'first.test' ? '127.0.0.1' : '127.0.0.2', family: 4 },
    ]) as FetchResolver;
    const guard = await createGuardedFetch(fetch, {
      resolve,
      isBlockedIp: (ip) => ip === '127.0.0.2',
    });
    await expect(guard.fetch(`http://first.test:${port}/redirect`)).rejects.toThrow(
      /second\.test resolves to a non-public address/
    );
    expect(hits).toEqual([`first.test:${port}`]);
  });

  it('refuses literal private addresses and blocked names without resolving them', async () => {
    const resolve = rebinding('8.8.8.8');
    const guard = await createGuardedFetch(fetch, { resolve });
    for (const url of [
      'http://127.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:10.0.0.1]/',
      'http://localhost/',
      'http://metadata.google.internal/',
    ]) {
      await expect(guard.fetch(url), url).rejects.toThrow(/not a public address/);
    }
    expect(resolve.calls).toEqual([]);
  });

  it('classifies addresses', () => {
    expect(isBlockedFetchIp('10.1.2.3')).toBe(true);
    expect(isBlockedFetchIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedFetchIp('fd00::1')).toBe(true);
    expect(isBlockedFetchIp('93.184.216.34')).toBe(false);
    expect(isBlockedFetchIp('2606:4700::1111')).toBe(false);
  });
});
