/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Provider sign-in for an app that shows Fox in its own window: the browser
 * signs in, the app gets the session, and nobody else can ask for one.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const KEY = 'k'.repeat(43);
process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.FOXSCHEMA_APP_SIGN_IN_KEY = KEY;

const realFetch = globalThis.fetch;
let app: FastifyInstance;
let base = '';
let put: (path: string, body: unknown) => ReturnType<typeof call>;

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await realFetch(path.startsWith('http') ? path : `${base}/api${path}`, {
    method,
    redirect: 'manual',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return {
    status: res.status,
    text,
    json: text.startsWith('{') ? (JSON.parse(text) as Record<string, never>) : null,
    location: res.headers.get('location') ?? '',
    cookies: res.headers.getSetCookie().map((c) => c.split(';')[0]!),
  };
}
const asApp = (path: string, body: unknown) => call('POST', `/auth/sso/app${path}`, body, { 'x-fox-app-key': KEY });

/** The browser opens the address: its state, and the cookie it now holds. */
async function openInBrowser(url: string) {
  const start = await call('GET', url);
  expect(start.status).toBe(302);
  return {
    state: new URL(start.location).searchParams.get('state')!,
    cookie: start.cookies.find((c) => c.startsWith('sso_state_'))!,
  };
}

function githubSays(email: string, id: number) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    if (url.includes('github.com/login/oauth/access_token')) return json({ access_token: 'at' });
    if (url === 'https://api.github.com/user') return json({ id });
    if (url === 'https://api.github.com/user/emails') return json([{ email, primary: true, verified: true }]);
    return realFetch(input, init);
  });
}
const comeBack = (state: string, cookie: string, code = 'ok') =>
  call('GET', `/auth/sso/github/callback?code=${code}&state=${encodeURIComponent(state)}`, undefined, cookie ? { cookie } : {});

beforeAll(async () => {
  const { createFastifyApp } = await import('../../api/fastify-server');
  app = await createFastifyApp({});
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const setup = await call('POST', '/auth/setup', { email: 'admin@acme.com', password: 'blue-lantern-42' });
  const cookie = setup.cookies.find((c) => c.startsWith('sid='))!;
  put = (path, body) => call('PUT', `/admin/sign-in/${path}`, body, { cookie });
  expect((await put('providers/github', { clientId: 'gh', clientSecret: 'secret' })).status).toBe(200);
  expect((await put('auto-provision', { enabled: true, allowedDomains: ['acme.com'] })).status).toBe(200);
}, 120_000);
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => app?.close());

describe('sign-in through the browser for an app', () => {
  it('keeps the key from programs this server starts', () => {
    expect(process.env.FOXSCHEMA_APP_SIGN_IN_KEY).toBeUndefined();
  });

  it('refuses anyone without the key, and requests that came through a proxy', async () => {
    for (const path of ['', '/collect', '/cancel']) {
      expect((await call('POST', `/auth/sso/app${path}`, { provider: 'github' })).status).toBe(403);
      const wrong = await call('POST', `/auth/sso/app${path}`, {}, { 'x-fox-app-key': 'x'.repeat(43) });
      expect(wrong.status).toBe(403);
      const proxied = await call('POST', `/auth/sso/app${path}`, {}, { 'x-fox-app-key': KEY, 'x-forwarded-for': '203.0.113.9' });
      expect(proxied.status).toBe(403);
    }
  });

  it('gives the session to the app, once, and none to the browser', async () => {
    const asked = await asApp('', { provider: 'github' });
    expect(asked.status).toBe(200);
    const { id, url } = asked.json as unknown as { id: string; url: string };
    expect(url).toBe(`${base}/api/auth/sso/github/start?app=${id}`);
    expect((await asApp('/collect', { id })).json).toEqual({ done: false });

    const { state, cookie } = await openInBrowser(url);
    githubSays('dev@acme.com', 7);
    const page = await comeBack(state, cookie);
    expect(page.status).toBe(200);
    expect(page.text).toContain('You are signed in');
    expect(page.cookies.filter((c) => c.startsWith('sid=') && c !== 'sid=')).toEqual([]);

    const collected = await asApp('/collect', { id });
    expect(collected.json).toEqual({ done: true, next: '/' });
    const sid = collected.cookies.find((c) => c.startsWith('sid='))!;
    const me = await call('GET', '/auth/me', undefined, { cookie: sid });
    expect((me.json as unknown as { user: { email: string } }).user.email).toBe('dev@acme.com');
    expect((await asApp('/collect', { id })).status).toBe(404);
  });

  it('brings the app the link to confirm when the account has a password', async () => {
    const { id, url } = (await asApp('', { provider: 'github' })).json as unknown as { id: string; url: string };
    const { state, cookie } = await openInBrowser(url);
    githubSays('admin@acme.com', 1);
    const page = await comeBack(state, cookie);
    expect(page.cookies.some((c) => c.startsWith('sso_link='))).toBe(false);

    const collected = await asApp('/collect', { id });
    expect(collected.json).toEqual({ done: true, next: '/?sso_link=1' });
    expect(collected.cookies.some((c) => c.startsWith('sid='))).toBe(false);
    const link = collected.cookies.find((c) => c.startsWith('sso_link='))!;
    const pending = await call('GET', '/auth/sso/link', undefined, { cookie: link });
    expect((pending.json as unknown as { pending: { email: string } }).pending.email).toBe('admin@acme.com');
  });

  it('tells the app when the sign-in failed, also when the browser kept no cookie', async () => {
    for (const keepsCookie of [true, false]) {
      const { id, url } = (await asApp('', { provider: 'github' })).json as unknown as { id: string; url: string };
      const { state, cookie } = await openInBrowser(url);
      const page = await comeBack(state, keepsCookie ? cookie : '', keepsCookie ? '' : 'ok');
      expect(page.text).toContain('Sign-in did not finish');
      expect((await asApp('/collect', { id })).json).toMatchObject({ done: true, next: expect.stringContaining('sso_error=') });
    }
  });

  it('signs nobody in once the app gave up, and not from a made-up address', async () => {
    const { id, url } = (await asApp('', { provider: 'github' })).json as unknown as { id: string; url: string };
    const { state, cookie } = await openInBrowser(url);
    await asApp('/cancel', { id });
    githubSays('dev@acme.com', 7);
    const page = await comeBack(state, cookie);
    expect(page.text).toContain('Sign-in did not finish');
    expect(page.cookies.filter((c) => c.startsWith('sid=') && c !== 'sid=')).toEqual([]);

    const madeUp = await call('GET', '/auth/sso/github/start?app=made-up');
    expect(madeUp.status).toBe(200);
    expect(madeUp.text).toContain('Sign-in did not finish');
    expect(madeUp.cookies).toEqual([]);
  });

  it('says so before a browser opens when the sign-in could not come back', async () => {
    // Fox's own Clerk app, which takes people back to fixed addresses only.
    vi.stubEnv('SSO_CLERK_SIGN_IN_PAGE', 'on');
    const builtIn = await asApp('', { provider: 'clerk' });
    vi.unstubAllEnvs();
    expect(builtIn.status).toBe(400);
    expect(builtIn.text).toContain('http://localhost:3210');

    expect((await put('public-url', { url: 'https://fox.acme.com' })).status).toBe(200);
    const elsewhere = await asApp('', { provider: 'github' });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.text).toContain('https://fox.acme.com');
  });
});
