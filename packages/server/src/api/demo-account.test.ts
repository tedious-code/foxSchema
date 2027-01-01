/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A demo account against a real server.
 *
 * Its login is public, so whatever it may write, every visitor shares. These
 * tests ask the server that ships, over a socket, the way `http-contract.test.ts`
 * does: a guard wired to the wrong mount passes every unit test and still
 * lets the demo save connections.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';
import { getStore } from '../database/store';
import { READ_ONLY_ACCOUNT as DEMO_READ_ONLY } from '../platform/authorization/read-only';
import { FEATURES, createFeatureContext } from '../app/feature-registry';

let port = 0;
let app: FastifyInstance;
let admin = '';
let demo = '';
let demoId = '';
let viewer = '';

/** Every route the features mount, with its mount's access, built once. */
let routeTable: Array<{ method: string; path: string; access: string; reads: boolean }> | null = null;
function mountedRoutes() {
  if (!routeTable) {
    const ctx = createFeatureContext();
    routeTable = FEATURES.flatMap((f) => f.mounts).flatMap((m) =>
      m.routes(ctx).flatten(m.prefix).map((r) => ({ method: r.method, path: r.path, access: m.access, reads: r.reads === true }))
    );
  }
  return routeTable;
}

/**
 * The writes declared to only read (`reads` beside their handler). A read-only
 * account (the Demo role) may call exactly these: adding one here is a review
 * of whether it really changes nothing a visitor would share.
 */
const REVIEWED_READS = [
  'POST /api/compare',
  // Testing a saved connection by connectionId only reads; inline details are
  // still refused inside resolveRef (inline-connections.routes.test.ts).
  'POST /api/connection/test',
  'POST /api/schema/column-dependencies',
  'POST /api/schema/db-access',
  'POST /api/schema/dba-utility',
  'POST /api/schema/early-warnings',
  'POST /api/schema/index-fragmentation',
  'POST /api/schema/index-fragmentation-batch',
  'POST /api/schema/list',
  'POST /api/schema/load',
  'POST /api/schema/server-config',
  'POST /api/schema/session-locks',
  'POST /api/schema/table-health',
  'POST /api/schema/table-insight',
  'POST /api/schema/top-sql',
  'POST /api/sql/code-cell/transpile',
  'POST /api/sql/execute',
  'POST /api/sql/explain',
  // Rolls back and closes only the caller's own editor sessions: it changes
  // nothing another visitor shares, and a read-only visitor's SELECTs open
  // sessions too, so it must be able to end them.
  'POST /api/sql/session/release',
  // Joining a public workspace lets a demo account access shared demo
  // connections while staying capped at viewer/demo read-only permissions.
  'POST /api/workspaces/:id/join',
  'POST /api/workspaces/:id/select',
  'PUT /api/user/preferences',
];

const DEMO_EMAIL = 'demo-visitor@example.com';
const DEMO_PASSWORD = 'shared-demo-login-9';

async function call(method: string, path: string, cookie: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    redirect: 'manual',
    headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
}

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

beforeAll(async () => {
  const { createFastifyApp } = await import('./fastify-server');
  app = await createFastifyApp({});
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as { port: number }).port;

  const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'demo-admin@example.com', password: 'correct-horse-staple-9' }),
  });
  expect(setup.status, await setup.clone().text()).toBe(200);
  admin = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;

  const made = await call('POST', '/admin/users', admin, { email: DEMO_EMAIL, password: DEMO_PASSWORD, role: 'demo' });
  expect(made.status, made.text).toBe(200);
  demoId = made.json.user.id;
  demo = await login(DEMO_EMAIL, DEMO_PASSWORD);

  const v = await call('POST', '/admin/users', admin, { email: 'demo-viewer@example.com', password: 'viewer-pass-12', role: 'viewer' });
  expect(v.status, v.text).toBe(200);
  viewer = await login('demo-viewer@example.com', 'viewer-pass-12');
}, 120_000);

afterAll(async () => {
  await app?.close();
});

describe('a demo account', () => {
  it('has the Demo role’s permissions, and no more in a workspace that made it an owner', async () => {
    const me = (await call('GET', '/auth/me', demo)).json;
    expect(me.user.role).toBe('demo');
    expect([...me.user.permissions].sort()).toEqual([...DEFAULT_ROLE_PERMISSIONS.demo].sort());

    // An admin makes the shared demo login an owner somewhere. Every visitor
    // would get an owner's keys there; it still acts as Demo.
    const ws = (await call('POST', '/workspaces', admin, { name: 'Demo data' })).json.workspace;
    expect((await call('PUT', `/workspaces/${ws.id}/members/${demoId}`, admin, { role: 'owner' })).status).toBe(200);
    const there = (await call('GET', '/auth/me', demo, undefined, { 'x-fox-workspace': ws.id })).json;
    // It acts as a viewer there, so every service that reads its role sees one.
    expect(there.workspace).toMatchObject({ id: ws.id, role: 'viewer' });
    for (const p of ['editor.dml', 'editor.ddl', 'editor.grant', 'schema.migrate', 'workspace.members', 'secrets.view']) {
      expect(there.user.permissions, p).not.toContain(p);
    }
    expect(there.user.permissions).toContain('editor.run');
    // The pending invites (other people's emails) and script writing stay closed.
    expect((await call('GET', `/workspaces/${ws.id}/invites`, demo)).status).toBe(403);
    expect((await call('GET', '/workspaces/scripts', demo, undefined, { 'x-fox-workspace': ws.id })).json.canWrite).toBe(false);
    // Nor does it run its own workspace's members.
    const own = (await call('GET', '/workspaces', demo)).json.workspaces.find((w: { personal: boolean }) => w.personal);
    expect((await call('GET', `/workspaces/${own.id}/invites`, demo)).status).toBe(403);
  });

  it('is refused every write behind sign-in except the few that read — before the route runs', async () => {
    const guarded = mountedRoutes().filter((r) => (r.access === 'user' || r.access === 'registered') && r.method !== 'GET');
    expect(guarded.length).toBeGreaterThan(50);
    const allowed = new Set(guarded.filter((r) => r.reads).map((r) => `${r.method} ${r.path}`));

    const wrong: string[] = [];
    for (const route of guarded) {
      const key = `${route.method} ${route.path}`;
      const path = route.path.replace(/^\/api/, '').replace(/:(\w+)/g, '00000000-0000-0000-0000-000000000000');
      const { status, json } = await call(route.method, path, demo, {});
      const refusedAsDemo = status === 403 && json?.error === DEMO_READ_ONLY;
      if (allowed.has(key) === refusedAsDemo) wrong.push(`${key} → ${status} ${json?.error ?? ''}`);
    }
    expect(wrong, 'allow-listed routes must pass the guard; every other write must be refused').toEqual([]);
  }, 120_000);

  it('declares reads on exactly the reviewed writes — a new one is a deliberate change here', () => {
    const declared = mountedRoutes()
      .filter((r) => r.reads && r.method !== 'GET')
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(declared).toEqual(REVIEWED_READS);
  });

  it('runs the reads it is allowed: the guard lets them through to their own checks', async () => {
    // An empty request reaches the route and is refused for its input, not for being a demo.
    const run = await call('POST', '/sql/execute', demo, {});
    expect(run.status).toBe(400);
    expect(run.json.error).not.toBe(DEMO_READ_ONLY);
    expect((await call('PUT', '/user/preferences', demo, { onboardingCompleted: true })).status).toBe(200);
    expect((await call('GET', '/connections', demo)).status).toBe(200);
    // And it switches between the workspaces it is in.
    const own = (await call('GET', '/workspaces', demo)).json.workspaces.find((w: { personal: boolean }) => w.personal);
    expect((await call('POST', `/workspaces/${own.id}/select`, demo, {})).status).toBe(200);
  });

  it('spends its own allowance, not the next visitor’s, on the same login', async () => {
    const from = (ip: string) => call('POST', '/sql/execute', demo, {}, { 'x-forwarded-for': ip });
    const first = await Promise.all(Array.from({ length: 121 }, () => from('203.0.113.1')));
    expect(first.filter((r) => r.status === 429)).toHaveLength(1);
    expect((await from('203.0.113.2')).status).toBe(400);

    // An ordinary account is one caller wherever it calls from.
    const own = (ip: string) => call('POST', '/sql/execute', viewer, {}, { 'x-forwarded-for': ip });
    await Promise.all(Array.from({ length: 120 }, () => own('203.0.113.1')));
    expect((await own('203.0.113.2')).status).toBe(429);
  });

  it('cannot sign the other visitors out', async () => {
    const otherVisitor = await login(DEMO_EMAIL, DEMO_PASSWORD);
    const res = await call('POST', '/auth/sign-out-others', demo, {});
    expect(res.status).toBe(403);
    expect(res.json.error).toBe(DEMO_READ_ONLY);
    expect((await call('GET', '/auth/me', otherVisitor)).json.user?.email).toBe(DEMO_EMAIL);
    // Everyone else still can.
    expect((await call('POST', '/auth/sign-out-others', viewer, {})).status).toBe(200);
  });

  it('cannot have verification mail sent to its address by a visitor', async () => {
    const res = await call('POST', '/auth/verify/send', demo, {});
    expect(res.status).toBe(403);
    expect(res.json.error).toBe(DEMO_READ_ONLY);
  });

  it('can request a password reset code without leaking account existence or uids', async () => {
    const store = await getStore();
    const codes = async (email: string) =>
      Number(
        (
          await store.get<{ n: number }>(
            `SELECT COUNT(*) AS n FROM auth_codes c JOIN users u ON u.id = c.user_id WHERE u.email = ? AND c.purpose = 'reset'`,
            [email]
          )
        )?.n ?? 0
      );
    // Identical reply for demo, viewer, and unknown addresses (no user enumeration).
    const knownViewer = await call('POST', '/auth/password/forgot', '', { email: 'demo-viewer@example.com' });
    const knownDemo = await call('POST', '/auth/password/forgot', '', { email: DEMO_EMAIL });
    const unknown = await call('POST', '/auth/password/forgot', '', { email: 'nobody-here@example.com' });
    expect(knownViewer.status).toBe(200);
    expect(knownDemo.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(knownDemo.json).toEqual(unknown.json);
    await expect.poll(() => codes('demo-viewer@example.com'), { timeout: 5_000 }).toBe(1);
    await expect.poll(() => codes(DEMO_EMAIL), { timeout: 5_000 }).toBe(1);
    // Probing /password/code with a userId or guessed code never leaks an account.
    expect((await call('POST', '/auth/password/code', '', { code: demoId })).status).toBe(404);
    expect((await call('POST', '/auth/password/code', '', { uid: demoId })).status).toBe(404);
  });

  it('can join a public demo workspace and use shared connections without leaking other users or private workspaces', async () => {
    // Admin sets up a public Demo Workspace (even with joinRole=editor) + a private workspace.
    const pubWs = (await call('POST', '/workspaces', admin, { name: 'Public Demo Workspace' })).json.workspace;
    expect(
      (await call('PATCH', `/workspaces/${pubWs.id}`, admin, { visibility: 'public', joinRole: 'editor' })).status
    ).toBe(200);
    const privWs = (await call('POST', '/workspaces', admin, { name: 'Private Admin Workspace' })).json.workspace;

    // Admin adds a shared SQLite connection + a shared MySQL connection (with real host/port/user) in the public workspace.
    const sharedConn = await call(
      'POST',
      '/connections',
      admin,
      { name: 'Demo Shared DB', dialect: 'sqlite', option: { database: '/tmp/secret-demo-path.db' } },
      { 'x-fox-workspace': pubWs.id }
    );
    expect(sharedConn.status, sharedConn.text).toBe(200);
    const sharedMysql = await call(
      'POST',
      '/connections',
      admin,
      {
        name: 'Demo MariaDB',
        dialect: 'mariadb',
        schema: 'demo_schema_a',
        option: { host: '195.35.39.55', port: 3306, database: 'demo_a', username: 'u698797151_demo', password: 'secret-db-password' },
      },
      { 'x-fox-workspace': pubWs.id }
    );
    expect(sharedMysql.status, sharedMysql.text).toBe(200);
    const privConn = await call(
      'POST',
      '/connections',
      admin,
      { name: 'Secret Admin DB', dialect: 'sqlite', option: { database: ':memory:' } },
      { 'x-fox-workspace': privWs.id }
    );
    expect(privConn.status, privConn.text).toBe(200);

    // First request auto-joins demo into the public workspace (not private) and lands there by default.
    const mine = await call('GET', '/workspaces', demo);
    expect(mine.status).toBe(200);
    expect(mine.json.currentId).toBe(pubWs.id);
    expect(mine.json.workspaces.map((w: { id: string }) => w.id)).toContain(pubWs.id);
    expect(mine.json.workspaces.map((w: { id: string }) => w.id)).not.toContain(privWs.id);
    expect(mine.text).not.toContain('demo-admin@example.com');

    // Discover never exposes private workspaces or admin emails (pubWs is already joined).
    const discovered = await call('GET', '/workspaces/discover', demo);
    expect(discovered.status).toBe(200);
    expect(discovered.json.workspaces.map((w: { id: string }) => w.id)).not.toContain(privWs.id);
    expect(discovered.text).not.toContain('demo-admin@example.com');

    // Explicit join on the public workspace remains idempotent and capped to viewer, never editor.
    const joined = await call('POST', `/workspaces/${pubWs.id}/join`, demo, {});
    expect(joined.status, joined.text).toBe(200);
    expect(joined.json.role).toBe('viewer');

    // Demo cannot join a private workspace by ID (404, no existence leak).
    expect((await call('POST', `/workspaces/${privWs.id}/join`, demo, {})).status).toBe(404);

    // Demo selects the public workspace and sees ONLY credential name + dialect (no host, port, database, schema, username, password, or file path).
    expect((await call('POST', `/workspaces/${pubWs.id}/select`, demo, {})).status).toBe(200);
    const conns = await call('GET', `/connections?uid=${admin}`, demo, undefined, { 'x-fox-workspace': pubWs.id });
    expect(conns.status).toBe(200);
    expect(conns.json.connections.map((c: { name: string }) => c.name).sort()).toEqual(['Demo MariaDB', 'Demo Shared DB']);
    expect(conns.text).not.toContain('Secret Admin DB');
    expect(conns.text).not.toContain('195.35.39.55');
    expect(conns.text).not.toContain('3306');
    expect(conns.text).not.toContain('demo_a');
    expect(conns.text).not.toContain('demo_schema_a');
    expect(conns.text).not.toContain('u698797151_demo');
    expect(conns.text).not.toContain('secret-db-password');
    expect(conns.text).not.toContain('/tmp/secret-demo-path.db');

    // Demo can test a saved connection in the joined public workspace (needed for Compare —
    // reaches the driver instead of 403 READ_ONLY_ACCOUNT), while inline connection details stay refused.
    const testSaved = await call(
      'POST',
      '/connection/test',
      demo,
      { connectionId: sharedConn.json.connection.id },
      { 'x-fox-workspace': pubWs.id }
    );
    expect(testSaved.status, testSaved.text).not.toBe(403);
    expect(testSaved.json.error).not.toBe(DEMO_READ_ONLY);
    const testInline = await call(
      'POST',
      '/connection/test',
      demo,
      { dialect: 'sqlite', option: { database: ':memory:' } },
      { 'x-fox-workspace': pubWs.id }
    );
    expect(testInline.status).toBe(403);

    // Demo cannot access the private workspace via header spoofing (404, no existence leak).
    const spoofed = await call('GET', '/connections', demo, undefined, { 'x-fox-workspace': privWs.id });
    expect(spoofed.status).toBe(404);

    // Demo cannot add, edit, or delete connections in the public workspace.
    expect(
      (
        await call(
          'POST',
          '/connections',
          demo,
          { name: 'Rogue DB', dialect: 'sqlite', option: { database: ':memory:' } },
          { 'x-fox-workspace': pubWs.id }
        )
      ).status
    ).toBe(403);
    expect(
      (await call('DELETE', `/connections/${sharedConn.json.connection.id}`, demo, undefined, { 'x-fox-workspace': pubWs.id })).status
    ).toBe(403);

    // Security: listing members of the public workspace must NOT leak other users' IDs or emails.
    const members = await call('GET', `/workspaces/${pubWs.id}/members`, demo);
    expect(members.status).toBe(200);
    expect(members.json.members).toHaveLength(1);
    expect(members.json.members[0]).toMatchObject({ userId: demoId, email: DEMO_EMAIL, addedBy: null });
    expect(members.text).not.toContain('demo-admin@example.com');

    // Security: invites, admin users, and all-workspaces stay forbidden.
    expect((await call('GET', `/workspaces/${pubWs.id}/invites`, demo)).status).toBe(403);
    expect((await call('GET', '/workspaces/all', demo)).status).toBe(403);
    expect((await call('GET', '/admin/users', demo)).status).toBe(403);
  });
});

describe('demo mode', () => {
  it('shows the sign-in page its hint only while on, and only an admin sets it', async () => {
    expect((await call('GET', '/auth/setup', '')).json.demo).toEqual({ on: false });

    const hint = `Demo login: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`;
    const saved = await call('PUT', '/admin/sign-in/demo', admin, { on: true, hint });
    expect(saved.status, saved.text).toBe(200);
    expect((await call('GET', '/auth/setup', '')).json.demo).toEqual({ on: true, hint });

    expect((await call('PUT', '/admin/sign-in/demo', demo, { on: false })).status).toBe(403);
    expect((await call('PUT', '/admin/sign-in/demo', viewer, { on: false })).status).toBe(403);
    expect((await call('PUT', '/admin/sign-in/demo', admin, { hint: 'x'.repeat(301) })).status).toBe(400);
    expect((await call('PUT', '/admin/sign-in/demo', admin, { on: 'yes' })).status).toBe(400);

    // Off again: the hint is kept for next time, and not shown.
    expect((await call('PUT', '/admin/sign-in/demo', admin, { on: false })).status).toBe(200);
    expect((await call('GET', '/auth/setup', '')).json.demo).toEqual({ on: false });
    expect((await call('GET', '/admin/sign-in', admin)).json.demo).toEqual({ on: false, hint });
  });
});
