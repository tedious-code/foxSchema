/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A server set up from another machine without the setup code, on a real
 * listener. Whoever got there first has an account; until someone enters the
 * code, that account must be worth nothing: every write is refused, nothing
 * else can join, and the owner can take it back.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';
import { FEATURES, createFeatureContext } from '../../app/feature-registry';
import { getStore } from '../../database/store';
import { AuthModule } from '../../platform/identity/auth.service';
import { READ_ONLY_ACCOUNT } from '../../platform/authorization/read-only';
import { SignInSettings } from '../../platform/identity/sign-in-settings.service';
import { setupCode } from '../../platform/identity/setup-code';
import { sqlCategoriesIn } from '../workflow/workflow-connection-grants.service';

const FIRST = { email: 'first@example.com', password: 'amber-forest-42' };
const OWNER = { email: 'owner@example.com', password: 'blue-lantern-42' };

const auth = new AuthModule();
let app: FastifyInstance;
let base = '';
let visitor = 0;

/** From another machine, a new one each time so no test spends another's sign-in allowance. */
async function call(method: string, path: string, body?: unknown, cookie = '') {
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: {
      cookie,
      'x-forwarded-for': `203.0.113.${(visitor = (visitor % 250) + 1)}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0]! };
}

const firstAccount = async () => {
  const made = await call('POST', '/auth/setup', FIRST);
  expect(made.status, made.text).toBe(200);
  return made;
};

beforeAll(async () => {
  const { createFastifyApp } = await import('../../api/fastify-server');
  app = await createFastifyApp({});
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/api`;
}, 120_000);

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  const store = await getStore();
  for (const table of ['sessions', 'auth_codes', 'user_identities', 'workspaces', 'users', 'app_settings']) {
    await store.run(`DELETE FROM ${table}`);
  }
});

describe('setting up from another machine without the code', () => {
  it('creates the account and says it is limited, not that a code is needed', async () => {
    expect((await call('GET', '/auth/setup')).json).toMatchObject({
      setupRequired: true,
      setupCodeRequired: false,
      confirmLater: true,
      serverUnconfirmed: false,
    });
    const { json, cookie } = await firstAccount();
    expect(json.user).toMatchObject({ email: FIRST.email, role: 'demo', serverUnconfirmed: true });
    expect([...json.user.permissions].sort()).toEqual([...DEFAULT_ROLE_PERMISSIONS.demo, 'account.self'].sort());

    const me = (await call('GET', '/auth/me', undefined, cookie)).json;
    expect(me.user.role).toBe('demo');
    expect(me.workspace.role).toBe('viewer');
    expect(me.emailVerification).toBeNull();
    // The same after signing in again.
    expect((await call('POST', '/auth/login', FIRST)).json.user.role).toBe('demo');
  });

  it('asks for the code first when the install already holds someone’s data', async () => {
    await auth.ownerAccount(); // what the CLI, or an install without sign-in, leaves behind
    expect((await call('GET', '/auth/setup')).json).toMatchObject({ setupCodeRequired: true, confirmLater: false });
    const refused = await call('POST', '/auth/setup', FIRST);
    expect(refused.status).toBe(403);
    expect(refused.json.error).toMatch(/already has connections/i);
    expect((await call('POST', '/auth/setup', { ...OWNER, code: setupCode() })).json.user.role).toBe('admin');
  });

  it('gives full access straight away to someone who has the code', async () => {
    const done = await call('POST', '/auth/setup', { ...OWNER, code: setupCode().toLowerCase() });
    expect(done.json.user.role).toBe('admin');
    expect(done.json.user.serverUnconfirmed).toBeUndefined();
    expect((await call('GET', '/auth/setup')).json.serverUnconfirmed).toBe(false);
  });

  it('says a wrong code is wrong, and does not fall back to a limited account', async () => {
    const wrong = await call('POST', '/auth/setup', { ...OWNER, code: 'I23O-5678' });
    expect(wrong.status).toBe(403);
    expect(wrong.json.error).toMatch(/not right.*0-9 and A-F/i);
    expect((await auth.setupState()).setupRequired).toBe(true);
  });
});

describe('while the server is unconfirmed', () => {
  it('refuses the account every write that a demo visitor is refused', async () => {
    const { cookie } = await firstAccount();
    const ctx = createFeatureContext();
    const writes = FEATURES.flatMap((f) => f.mounts)
      .filter((m) => m.access === 'user' || m.access === 'registered')
      .flatMap((m) => m.routes(ctx).flatten(m.prefix))
      .filter((r) => r.method !== 'GET' && r.reads !== true);
    expect(writes.length).toBeGreaterThan(50);
    const allowed: string[] = [];
    for (const r of writes) {
      const path = r.path.replace(/^\/api/, '').replace(/:(\w+)/g, '00000000-0000-0000-0000-000000000000');
      const { status, json } = await call(r.method, path, {}, cookie);
      if (status !== 403 || json?.error !== READ_ONLY_ACCOUNT) allowed.push(`${r.method} ${r.path} → ${status}`);
    }
    expect(allowed).toEqual([]);
  }, 60_000);

  it('refuses connection details typed into a query, and what only an admin reads', async () => {
    const { cookie } = await firstAccount();
    const inline = { dialect: 'sqlite', option: { database: ':memory:' }, schema: 'main' };
    const run = await call('POST', '/sql/execute', { ...inline, sql: 'SELECT 1', connection: inline }, cookie);
    expect(run.status).toBeGreaterThanOrEqual(400);
    const compare = await call('POST', '/compare', { source: inline, target: inline }, cookie);
    expect(compare.status, compare.text).toBe(403);
    for (const path of ['/admin/users', '/admin/sign-in', '/admin/policy']) {
      expect((await call('GET', path, undefined, cookie)).status, path).toBe(403);
    }
    expect((await call('GET', '/app-info', undefined, cookie)).json.db.location).toBeUndefined();
  });

  it('gives workflows nothing to run as that account', async () => {
    const { json, cookie } = await firstAccount();
    const workspace = (await call('GET', '/auth/me', undefined, cookie)).json.workspace.id;
    expect(await sqlCategoriesIn(json.user.id, workspace)).toEqual(['read']);
    await auth.confirmServer();
    expect(await sqlCategoriesIn(json.user.id, workspace)).toContain('ddl');
  });

  it('lets nobody else in, and mails nobody', async () => {
    const { cookie } = await firstAccount();
    const open = vi.spyOn(SignInSettings.prototype, 'selfRegistration').mockResolvedValue({ enabled: true, source: 'env' } as never);
    try {
      expect((await call('GET', '/auth/setup')).json).toMatchObject({ selfRegistration: false, signInPage: null });
      expect((await call('POST', '/auth/register', { email: 'walk-in@example.com', password: 'walk-in-pass-9' })).status).toBe(403);
    } finally {
      open.mockRestore();
    }
    await expect(
      auth.resolveSsoSignIn({ provider: 'google', subject: 's1', email: 'walk-in@example.com', autoProvision: { enabled: true, allowedDomains: ['example.com'] } })
    ).rejects.toThrow(/confirm this server/i);
    expect((await call('POST', '/auth/verify/send', {}, cookie)).status).toBe(403);
    const { n } = (await (await getStore()).get<{ n: number }>('SELECT COUNT(*) AS n FROM users'))!;
    expect(Number(n)).toBe(1);
  });

  it('never answers with the code', async () => {
    const { cookie } = await firstAccount();
    const code = setupCode();
    const answers = await Promise.all([
      call('GET', '/auth/setup'),
      call('GET', '/auth/me', undefined, cookie),
      call('GET', '/app-info', undefined, cookie),
      call('GET', '/system/services', undefined, cookie),
      call('POST', '/auth/setup/code-announce', {}),
      call('POST', '/auth/setup/confirm', { code: 'AAAA-AAAA' }, cookie),
      call('POST', '/auth/setup', OWNER),
    ]);
    for (const a of answers) {
      expect(a.text).not.toContain(code);
      expect(a.text).not.toContain(process.env.APP_ENCRYPTION_KEY!);
    }
  });
});

describe('confirming the server', () => {
  it('needs a session and the right code, then restores the admin for good', async () => {
    const { cookie } = await firstAccount();
    const code = setupCode();
    expect((await call('POST', '/auth/setup/confirm', { code })).status).toBe(401);
    const wrong = await call('POST', '/auth/setup/confirm', { code: '0000-0000' }, cookie);
    expect(wrong.status).toBe(403);
    expect(wrong.json.error).toMatch(/not right/i);
    expect((await call('GET', '/admin/users', undefined, cookie)).status).toBe(403);

    const done = await call('POST', '/auth/setup/confirm', { code }, cookie);
    expect(done.status, done.text).toBe(200);
    expect(done.json.user.role).toBe('admin');
    expect(done.json.user.serverUnconfirmed).toBeUndefined();
    expect((await call('GET', '/admin/users', undefined, cookie)).status).toBe(200);
    expect((await call('GET', '/auth/me', undefined, cookie)).json.workspace.role).toBe('owner');

    // Once: the code is spent, and there is nothing left to confirm or take over.
    expect(setupCode()).not.toBe(code);
    expect((await call('POST', '/auth/setup/confirm', { code }, cookie)).status).toBe(409);
    expect((await call('POST', '/auth/setup', { ...OWNER, code: setupCode() })).status).toBe(409);
  });

  it('takes the encryption key in place of the code', async () => {
    const { cookie } = await firstAccount();
    const done = await call('POST', '/auth/setup/confirm', { code: process.env.APP_ENCRYPTION_KEY }, cookie);
    expect(done.json.user.role).toBe('admin');
  });

  it('gives a guesser only a few tries', async () => {
    const { cookie } = await firstAccount();
    const guess = () =>
      fetch(`${base}/auth/setup/confirm`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' },
        body: JSON.stringify({ code: '0000-0000' }),
      });
    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push((await guess()).status);
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(403));
    expect(statuses[20]).toBe(429);
  });
});

describe('the owner taking over a server someone else reached first', () => {
  it('gets the account with the code, and the other person is out', async () => {
    const stranger = await firstAccount();
    const second = await call('POST', '/auth/login', FIRST);
    const reset = (await auth.requestPasswordReset(FIRST.email))!;
    expect((await call('GET', '/auth/setup')).json.serverUnconfirmed).toBe(true);

    expect((await call('POST', '/auth/setup', OWNER)).status).toBe(409);
    expect((await call('POST', '/auth/setup', { ...OWNER, code: '0000-0000' })).status).toBe(403);
    // The stranger's own session is no proof either.
    expect((await call('POST', '/auth/setup', OWNER, stranger.cookie)).status).toBe(409);

    const taken = await call('POST', '/auth/setup', { ...OWNER, code: setupCode() });
    expect(taken.status, taken.text).toBe(200);
    expect(taken.json.user).toMatchObject({ id: stranger.json.user.id, email: OWNER.email, role: 'admin' });

    for (const cookie of [stranger.cookie, second.cookie]) {
      expect((await call('GET', '/auth/me', undefined, cookie)).json).toEqual({ user: null });
    }
    expect((await call('POST', '/auth/login', FIRST)).status).toBe(401);
    expect((await call('POST', '/auth/password/reset', { code: reset.code, password: 'stranger-back-9' })).status).toBe(400);
    expect((await call('GET', '/admin/users', undefined, taken.cookie)).json.users).toHaveLength(1);
  });

  it('leaves no session to a sign-in or a reset that was under way', async () => {
    for (let round = 0; round < 3; round++) {
      await (await getStore()).run('DELETE FROM users');
      await firstAccount();
      const reset = (await auth.requestPasswordReset(FIRST.email))!;
      const attempts = await Promise.allSettled([
        auth.takeOverUnconfirmed(OWNER.email, OWNER.password),
        auth.login(FIRST.email, FIRST.password, `a${round}`),
        auth.redeemCode(reset.code, 'stranger-back-9'),
      ]);
      expect(attempts[0]!.status).toBe('fulfilled');
      for (const other of attempts.slice(1)) {
        if (other.status !== 'fulfilled') continue;
        expect(await auth.getUserByToken((other.value as { token: string }).token)).toBeNull();
      }
      expect((await auth.login(OWNER.email, OWNER.password)).user.role).toBe('admin');
    }
  });
});
