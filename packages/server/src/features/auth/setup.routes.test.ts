/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * First-run setup and account creation over HTTP, on a real listener.
 *
 * Setup makes whoever completes it the admin, so the protection is the point:
 * from anywhere but this machine a full account needs the code printed in the
 * server log, a proxy header never makes a request look local, it runs once,
 * and after it only an admin can let anyone else in. What an account made
 * without the code may do is `confirm-server.routes.test.ts`.
 *
 * Here the CLI has already made the local account, so the code comes first.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { request as httpRequest } from 'node:http';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

import { AuthModule } from '../../platform/identity/auth.service';
import { setupCode } from '../../platform/identity/setup-code';

let app: FastifyInstance;
let base = '';

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any; cookie: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]! };
}

/**
 * Like `call`, over node:http so the Host header is ours to choose (fetch
 * always sends the URL's authority).
 */
function rawCall(
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string>
): Promise<{ status: number; json: any }> {
  const url = new URL(`${base}${path}`);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method,
        headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...headers },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => {
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Looks like it came through a reverse proxy on this host. */
const PROXIED = { 'x-forwarded-for': '203.0.113.7' };

beforeAll(async () => {
  const { createFastifyApp } = await import('../../api/fastify-server');
  app = await createFastifyApp({});
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/api`;
  await new AuthModule().ownerAccount();
}, 120_000);

afterAll(async () => {
  await app?.close();
});

describe('first-run setup over HTTP', () => {
  let adminCookie = '';

  it('nobody signed in is an answer, not an error', async () => {
    const me = await call('GET', '/auth/me');
    expect(me.status).toBe(200);
    expect(me.json).toEqual({ user: null });
  });

  it('asks a proxied caller for the setup code, and not a local one', async () => {
    expect((await call('GET', '/auth/setup')).json).toMatchObject({
      setupRequired: true,
      setupCodeRequired: false,
    });
    // Without explicit FOX_TRUST_LOCAL_DEV_PROXY, ANY forwarding header
    // (including X-Forwarded-For: 127.0.0.1) must still require the setup code.
    expect((await call('GET', '/auth/setup', undefined, { 'x-forwarded-for': '127.0.0.1' })).json).toMatchObject({
      setupRequired: true,
      setupCodeRequired: true,
    });
    expect((await call('GET', '/auth/setup', undefined, PROXIED)).json).toMatchObject({
      setupRequired: true,
      setupCodeRequired: true,
    });

    const oldDevProxy = process.env.FOX_TRUST_LOCAL_DEV_PROXY;
    try {
      process.env.FOX_TRUST_LOCAL_DEV_PROXY = 'true';
      expect((await call('GET', '/auth/setup', undefined, { 'x-forwarded-for': '127.0.0.1' })).json).toMatchObject({
        setupRequired: true,
        setupCodeRequired: false,
      });
      expect((await call('GET', '/auth/setup', undefined, PROXIED)).json).toMatchObject({
        setupRequired: true,
        setupCodeRequired: true,
      });
    } finally {
      if (oldDevProxy === undefined) delete process.env.FOX_TRUST_LOCAL_DEV_PROXY;
      else process.env.FOX_TRUST_LOCAL_DEV_PROXY = oldDevProxy;
    }
  });

  it('does not mistake an unlabelled loopback production proxy for the local owner', async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    const oldLocalBypass = process.env.FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE;
      expect((await call('GET', '/auth/setup')).json).toMatchObject({
        setupRequired: true,
        setupCodeRequired: true,
      });
      expect(
        (
          await call('POST', '/auth/setup', {
            email: 'proxy-attacker@example.com',
            password: 'proxy-attacker-42',
          })
        ).status
      ).toBe(403);

      process.env.FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE = 'true';
      expect((await call('GET', '/auth/setup')).json).toMatchObject({
        setupRequired: true,
        setupCodeRequired: false,
      });
    } finally {
      if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = oldNodeEnv;
      if (oldLocalBypass === undefined) delete process.env.FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE;
      else process.env.FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE = oldLocalBypass;
    }
  });

  it('refuses remote setup code rotation while allowing re-printing the code in logs without leaking it', async () => {
    const before = setupCode();
    // Remote callers must NOT be able to rotate/invalidate the setup code.
    const rotateDenied = await call('POST', '/auth/setup/code-announce', { regenerate: true }, PROXIED);
    expect(rotateDenied.status).toBe(403);
    expect(setupCode()).toBe(before);

    // Re-printing the existing code without rotation is allowed and never leaks it.
    const announced = await call('POST', '/auth/setup/code-announce', { regenerate: false }, PROXIED);
    expect(announced.status).toBe(200);
    expect(announced.json).toEqual({ ok: true });
    expect(JSON.stringify(announced.json)).not.toContain(before);
    expect(setupCode()).toBe(before);

    const creds = { email: 'owner@example.com', password: 'blue-lantern-42' };
    expect((await call('POST', '/auth/setup', creds, PROXIED)).status).toBe(403);
    expect((await call('POST', '/auth/setup', { ...creds, code: 'AAAA-AAAA' }, PROXIED)).status).toBe(403);
  });

  it('does not take a DNS-rebound page (a foreign Host on a loopback socket) for the local owner', async () => {
    const port = new URL(base).port;
    const rebound = { host: `rebind.example:${port}`, origin: `http://rebind.example:${port}` };
    // The browser addresses `rebind.example`, which now resolves to 127.0.0.1:
    // the socket is loopback, Origin matches Host, yet nobody at this machine asked.
    expect((await rawCall('GET', '/auth/setup', undefined, rebound)).json).toMatchObject({
      setupRequired: true,
      setupCodeRequired: true,
    });
    const claimed = await rawCall(
      'POST',
      '/auth/setup',
      { email: 'rebinder@example.com', password: 'rebinder-pass-42' },
      rebound
    );
    expect(claimed.status).toBe(403);
    expect(claimed.json.error).toMatch(/setup code/i);

    // The same name forwarded by the trusted dev proxy (Vite rewrites Host).
    const oldDevProxy = process.env.FOX_TRUST_LOCAL_DEV_PROXY;
    try {
      process.env.FOX_TRUST_LOCAL_DEV_PROXY = 'true';
      const viaVite = { host: `localhost:${port}`, 'x-forwarded-for': '127.0.0.1', 'x-forwarded-host': 'rebind.example:5173' };
      expect((await rawCall('GET', '/auth/setup', undefined, viaVite)).json).toMatchObject({ setupCodeRequired: true });
      const viaLocalVite = { ...viaVite, 'x-forwarded-host': 'localhost:5173' };
      expect((await rawCall('GET', '/auth/setup', undefined, viaLocalVite)).json).toMatchObject({ setupCodeRequired: false });
    } finally {
      if (oldDevProxy === undefined) delete process.env.FOX_TRUST_LOCAL_DEV_PROXY;
      else process.env.FOX_TRUST_LOCAL_DEV_PROXY = oldDevProxy;
    }

    // The owner's own browser on `localhost` still needs no code.
    expect((await rawCall('GET', '/auth/setup', undefined, { host: `localhost:${port}` })).json).toMatchObject({
      setupCodeRequired: false,
    });
  });

  it('accepts a proxied setup with the code from the log, once', async () => {
    const creds = { email: 'owner@example.com', password: 'blue-lantern-42', code: setupCode().toLowerCase() };
    const done = await call('POST', '/auth/setup', creds, PROXIED);
    expect(done.status).toBe(200);
    expect(done.json.user.role).toBe('admin');
    adminCookie = done.cookie;

    const again = await call('POST', '/auth/setup', { email: 'late@example.com', password: 'late-pass-11' });
    expect(again.status).toBe(409);
    expect((await call('GET', '/auth/setup')).json.setupRequired).toBe(false);
  });

  it('marks the session cookie Secure when the request came over HTTPS, outside production too', async () => {
    const oldNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      const signIn = (headers: Record<string, string>) =>
        fetch(`${base}/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ email: 'owner@example.com', password: 'blue-lantern-42' }),
        });
      // TLS ended at a reverse proxy this server trusts (a loopback peer here).
      const overHttps = await signIn({ 'x-forwarded-proto': 'https' });
      expect(overHttps.status).toBe(200);
      expect(overHttps.headers.get('set-cookie')).toMatch(/;\s*Secure/i);
      // Plain-HTTP localhost development keeps working: a Secure cookie would not be sent back.
      const overHttp = await signIn({});
      expect(overHttp.status).toBe(200);
      expect(overHttp.headers.get('set-cookie')).not.toMatch(/;\s*Secure/i);
    } finally {
      if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = oldNodeEnv;
    }
  });

  it('in production, leaves Secure off only for the local install asked directly: Safari drops it on http://localhost', async () => {
    const saved = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      const cookie = async (headers: Record<string, string> = {}) => {
        const res = await fetch(`${base}/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ email: 'owner@example.com', password: 'blue-lantern-42' }),
        });
        expect(res.status).toBe(200);
        return res.headers.get('set-cookie');
      };
      delete process.env.FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE;
      expect(await cookie(), 'a hosted server').toMatch(/;\s*Secure/i);

      process.env.FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE = 'true';
      expect(await cookie(), 'the local install').not.toMatch(/;\s*Secure/i);
      expect(await cookie({ 'x-forwarded-for': '203.0.113.9' }), 'through a proxy').toMatch(/;\s*Secure/i);
      expect(await cookie({ 'x-forwarded-proto': 'https' }), 'over HTTPS').toMatch(/;\s*Secure/i);
    } finally {
      process.env = saved;
    }
  });

  it('enables self-registration by default and allows an admin to close it', async () => {
    expect((await call('GET', '/auth/setup')).json.selfRegistration).toBe(true);
    const disable = await call(
      'PUT',
      '/admin/sign-in/self-registration',
      { enabled: false },
      { cookie: adminCookie }
    );
    expect(disable.status).toBe(200);
    expect((await call('GET', '/auth/setup')).json.selfRegistration).toBe(false);
    const res = await call('POST', '/auth/register', { email: 'walk-in@example.com', password: 'walk-in-pass' });
    expect(res.status).toBe(403);
    expect(res.json.error).toBe('Accounts are created by an administrator. Ask yours to add you.');
  });

  it('allows admin-toggleable self-registration with least-privilege role, password policy, and duplicate checks', async () => {
    // Enable self-registration as admin.
    const enable = await call(
      'PUT',
      '/admin/sign-in/self-registration',
      { enabled: true },
      { cookie: adminCookie }
    );
    expect(enable.status).toBe(200);
    expect((await call('GET', '/auth/setup')).json.selfRegistration).toBe(true);

    // Rejects weak passwords.
    const weak = await call('POST', '/auth/register', {
      email: 'weak@example.com',
      password: 'password123',
    });
    expect(weak.status).toBe(400);

    // Creates a non-admin account, sets session cookie, and ignores any caller-supplied role: 'admin'.
    const registered = await call('POST', '/auth/register', {
      email: 'signup-user@example.com',
      password: 'amber-forest-42',
      role: 'admin',
      news: false,
    });
    expect(registered.status).toBe(200);
    expect(registered.json.user.email).toBe('signup-user@example.com');
    expect(registered.json.user.role).toBe('viewer');
    expect(registered.cookie).toMatch(/^sid=/);

    // Newly registered user has a valid session and personal workspace.
    const me = await call('GET', '/auth/me', undefined, { cookie: registered.cookie });
    expect(me.status).toBe(200);
    expect(me.json.user.email).toBe('signup-user@example.com');
    expect(me.json.user.role).toBe('viewer');
    expect(me.json.workspace).toMatchObject({ personal: true });

    // Non-admin cannot toggle self-registration.
    const forbiddenToggle = await call(
      'PUT',
      '/admin/sign-in/self-registration',
      { enabled: false },
      { cookie: registered.cookie }
    );
    expect(forbiddenToggle.status).toBe(403);

    // Duplicate email returns 409 conflict.
    const dup = await call('POST', '/auth/register', {
      email: 'SIGNUP-USER@example.com',
      password: 'amber-forest-99',
    });
    expect(dup.status).toBe(409);

    // Admin can configure defaultRole for new sign-ups (including demo or admin) and rejects invalid roles.
    const badRole = await call(
      'PUT',
      '/admin/sign-in/self-registration',
      { defaultRole: 'superadmin' },
      { cookie: adminCookie }
    );
    expect(badRole.status).toBe(400);

    const setDemoRole = await call(
      'PUT',
      '/admin/sign-in/self-registration',
      { defaultRole: 'demo' },
      { cookie: adminCookie }
    );
    expect(setDemoRole.status).toBe(200);

    const demoSignup = await call('POST', '/auth/register', {
      email: 'signup-demo@example.com',
      password: 'amber-forest-77',
    });
    expect(demoSignup.status).toBe(200);
    expect(demoSignup.json.user.role).toBe('demo');
    expect(demoSignup.json.user.permissions).not.toContain('app.write');
    expect(demoSignup.json.user.permissions).not.toContain('schema.migrate');

    const setAdminRole = await call(
      'PUT',
      '/admin/sign-in/self-registration',
      { defaultRole: 'admin' },
      { cookie: adminCookie }
    );
    expect(setAdminRole.status).toBe(200);

    const adminSignup = await call('POST', '/auth/register', {
      email: 'signup-admin@example.com',
      password: 'amber-forest-88',
    });
    expect(adminSignup.status).toBe(200);
    expect(adminSignup.json.user.role).toBe('admin');

    // Reset default role back to viewer and disable self-registration.
    const disable = await call(
      'PUT',
      '/admin/sign-in/self-registration',
      { enabled: false, defaultRole: 'viewer' },
      { cookie: adminCookie }
    );
    expect(disable.status).toBe(200);
    expect((await call('GET', '/auth/setup')).json.selfRegistration).toBe(false);
    const closed = await call('POST', '/auth/register', {
      email: 'after-close@example.com',
      password: 'amber-forest-77',
    });
    expect(closed.status).toBe(403);
  });

  it('lets an admin add an account that can then sign in, and nobody else add one', async () => {
    const added = await call(
      'POST',
      '/admin/users',
      { email: 'teammate@example.com', password: 'green-river-17', role: 'viewer' },
      { cookie: adminCookie }
    );
    expect(added.status).toBe(200);
    expect(added.json.user.role).toBe('viewer');

    const login = await call('POST', '/auth/login', { email: 'teammate@example.com', password: 'green-river-17' });
    expect(login.status).toBe(200);

    const byViewer = await call(
      'POST',
      '/admin/users',
      { email: 'another@example.com', password: 'another-pass', role: 'admin' },
      { cookie: login.cookie }
    );
    expect(byViewer.status).toBe(403);
    expect((await call('POST', '/admin/users', { email: 'x@example.com', password: 'xxxxxxxx' })).status).toBe(401);
  });
});
