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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

  it('preserves body, signal, method, headers, and duplex: half when given a Request input', async () => {
    const seen: Array<{ url: string; init: RequestInit & { duplex?: string } }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('data:')) return new Response('');
      seen.push({ url, init: (init ?? {}) as RequestInit & { duplex?: string } });
      // Consume the body passed to nativeFetch to verify payload integrity.
      const text = init?.body ? await new Response(init.body).text() : '';
      return new Response(text, { status: 200 });
    }) as typeof fetch;

    const guard = await createGuardedFetch(mockFetch, {
      resolve: rebinding('93.184.216.34'),
      isBlockedIp: () => false,
    });

    const controller = new AbortController();
    const req = new Request('https://api.example.test/items', {
      method: 'POST',
      body: JSON.stringify({ hello: 'world' }),
      headers: { 'content-type': 'application/json', 'x-trace': 'abc-123' },
      signal: controller.signal,
    });

    const res = await guard.fetch(req);
    expect(await res.text()).toBe('{"hello":"world"}');
    expect(seen).toHaveLength(1);
    const call = seen[0]!;
    expect(call.url).toBe('https://api.example.test/items');
    expect(call.init.method).toBe('POST');
    expect(call.init.body).toBeDefined();
    expect(call.init.duplex).toBe('half');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(call.init.signal?.aborted).toBe(false);
    controller.abort();
    expect(call.init.signal?.aborted).toBe(true);
    const forwardedHeaders = new Headers(call.init.headers);
    expect(forwardedHeaders.get('content-type')).toBe('application/json');
    expect(forwardedHeaders.get('x-trace')).toBe('abc-123');
  });

  it('preserves streaming Request body with duplex: half and applies Request + init precedence', async () => {
    const seen: Array<{ url: string; init: RequestInit & { duplex?: string } }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('data:')) return new Response('');
      seen.push({ url, init: (init ?? {}) as RequestInit & { duplex?: string } });
      const text = init?.body ? await new Response(init.body).text() : '';
      return new Response(text, { status: 200 });
    }) as typeof fetch;

    const guard = await createGuardedFetch(mockFetch, {
      resolve: rebinding('93.184.216.34'),
      isBlockedIp: () => false,
    });

    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('stream-payload'));
        c.close();
      },
    });
    const reqController = new AbortController();
    const overrideController = new AbortController();
    const req = new Request('https://api.example.test/upload', {
      method: 'POST',
      body: stream,
      headers: { 'x-original': '1' },
      signal: reqController.signal,
      duplex: 'half',
    } as RequestInit);

    const res = await guard.fetch(req, {
      headers: { 'x-override': '2' },
      signal: overrideController.signal,
    });
    expect(await res.text()).toBe('stream-payload');
    expect(seen).toHaveLength(1);
    const call = seen[0]!;
    expect(call.init.method).toBe('POST');
    expect(call.init.duplex).toBe('half');
    const headers = new Headers(call.init.headers);
    // Fetch standard: init.headers replaces Request.headers.
    expect(headers.get('x-original')).toBeNull();
    expect(headers.get('x-override')).toBe('2');
    // Fetch standard: init.signal overrides Request.signal.
    expect(call.init.signal).toBe(overrideController.signal);

    // Overriding a POST Request to GET must drop the inherited body & duplex.
    const postReq = new Request('https://api.example.test/items', {
      method: 'POST',
      body: 'should-drop',
    });
    await guard.fetch(postReq, { method: 'GET' });
    expect(seen[1]!.init.method).toBe('GET');
    expect(seen[1]!.init.body).toBeUndefined();
    expect(seen[1]!.init.duplex).toBeUndefined();
  });

  it('cancels intermediate redirect response bodies on every hop before following Location', async () => {
    const cancelOrder: string[] = [];
    const cancels: Array<ReturnType<typeof vi.fn>> = [];
    const makeRedirectResponse = (label: string, location: string) => {
      const res = new Response(`redirect-body-${label}`, {
        status: 302,
        headers: { location },
      });
      const origCancel = res.body!.cancel.bind(res.body!);
      const cancelSpy = vi.fn(async () => {
        cancelOrder.push(`cancel:${label}`);
        return origCancel();
      });
      res.body!.cancel = cancelSpy;
      cancels.push(cancelSpy);
      return res;
    };

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('data:')) return new Response('');
      cancelOrder.push(`fetch:${url}`);
      if (url === 'https://a.example.test/start') {
        return makeRedirectResponse('hop1', 'https://a.example.test/mid');
      }
      if (url === 'https://a.example.test/mid') {
        return makeRedirectResponse('hop2', 'https://a.example.test/final');
      }
      return new Response('done', { status: 200 });
    }) as typeof fetch;

    const guard = await createGuardedFetch(mockFetch, {
      resolve: rebinding('93.184.216.34'),
      isBlockedIp: () => false,
    });

    const res = await guard.fetch('https://a.example.test/start');
    expect(await res.text()).toBe('done');
    expect(cancels).toHaveLength(2);
    expect(cancels[0]).toHaveBeenCalledTimes(1);
    expect(cancels[1]).toHaveBeenCalledTimes(1);
    // Each redirect body MUST be cancelled BEFORE fetching the next Location.
    expect(cancelOrder).toEqual([
      'fetch:https://a.example.test/start',
      'cancel:hop1',
      'fetch:https://a.example.test/mid',
      'cancel:hop2',
      'fetch:https://a.example.test/final',
    ]);
  });

  it('strips sensitive auth and API key headers on cross-origin redirects while keeping them same-origin', async () => {
    const seenHeaders: Array<{ url: string; headers: Headers }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('data:')) return new Response('');
      seenHeaders.push({ url, headers: new Headers(init?.headers) });
      if (url === 'https://origin-a.example.test/step1') {
        return new Response('hop1', {
          status: 302,
          headers: { location: 'https://origin-a.example.test/step2' },
        });
      }
      if (url === 'https://origin-a.example.test/step2') {
        return new Response('hop2', {
          status: 302,
          headers: { location: 'https://origin-b.example.test/final' },
        });
      }
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const guard = await createGuardedFetch(mockFetch, {
      resolve: rebinding('93.184.216.34'),
      isBlockedIp: () => false,
    });

    await guard.fetch('https://origin-a.example.test/step1', {
      headers: {
        authorization: 'Bearer secret',
        cookie: 'sid=123',
        'proxy-authorization': 'Basic abc',
        'x-api-key': 'sk-secret',
        'x-auth-token': 'tok-secret',
        'x-amz-security-token': 'aws-sec',
        'x-goog-api-key': 'gcp-key',
        'x-functions-key': 'az-fn-key',
        'ocp-apim-subscription-key': 'az-apim-key',
        'x-non-secret': 'keep-me',
      },
    });

    expect(seenHeaders).toHaveLength(3);
    // Same-origin hop preserves credentials.
    expect(seenHeaders[1]!.headers.get('authorization')).toBe('Bearer secret');
    expect(seenHeaders[1]!.headers.get('x-api-key')).toBe('sk-secret');
    expect(seenHeaders[1]!.headers.get('x-amz-security-token')).toBe('aws-sec');
    // Cross-origin hop strips credentials and API key headers, keeps benign headers.
    const cross = seenHeaders[2]!.headers;
    expect(cross.get('authorization')).toBeNull();
    expect(cross.get('cookie')).toBeNull();
    expect(cross.get('proxy-authorization')).toBeNull();
    expect(cross.get('x-api-key')).toBeNull();
    expect(cross.get('x-auth-token')).toBeNull();
    expect(cross.get('x-amz-security-token')).toBeNull();
    expect(cross.get('x-goog-api-key')).toBeNull();
    expect(cross.get('x-functions-key')).toBeNull();
    expect(cross.get('ocp-apim-subscription-key')).toBeNull();
    expect(cross.get('x-non-secret')).toBe('keep-me');
  });

  it('cancels the final redirect response body when maximum redirects are exceeded', async () => {
    const cancels: Array<ReturnType<typeof vi.fn>> = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('data:')) return new Response('');
      const res = new Response('loop', {
        status: 302,
        headers: { location: 'https://loop.example.test/next' },
      });
      const origCancel = res.body!.cancel.bind(res.body!);
      const cancelSpy = vi.fn(() => origCancel());
      res.body!.cancel = cancelSpy;
      cancels.push(cancelSpy);
      return res;
    }) as typeof fetch;

    const guard = await createGuardedFetch(mockFetch, {
      resolve: rebinding('93.184.216.34'),
      isBlockedIp: () => false,
    });

    await expect(guard.fetch('https://loop.example.test/start')).rejects.toThrow(
      /exceeded maximum redirects/i
    );
    expect(cancels).toHaveLength(6);
    for (const spy of cancels) {
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });
});
