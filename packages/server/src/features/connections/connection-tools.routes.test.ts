/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Who may install a driver. Checking one is for everyone signed in — the SQL
 * editor asks on every failed run — but installing runs npm on the server.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Permission } from '@foxschema/shared';
import type { ConnectionModule } from '@foxschema/db';
import type { AuthedRequest, Middleware } from '../../platform/http/types';
import { fakeReply } from '../../platform/http/route-doubles';
import type { ConnectionResolver } from '../../platform/connections/resolve';
import { createConnectionToolRoutes } from './connection-tools.routes';

const routes = createConnectionToolRoutes({
  connectionModule: {} as ConnectionModule,
  resolveRef: (async () => {
    throw new Error('not used');
  }) as unknown as ConnectionResolver['resolveRef'],
}).flatten();

const route = (method: string, path: string) => {
  const found = routes.find((r) => r.method === method && r.path === path);
  if (!found) throw new Error(`${method} ${path} is not registered`);
  return found;
};

/** What a route's guards answer `caller`, or 'passed' when they let it through. */
async function guardsAnswer(middlewares: unknown[], caller: Partial<AuthedRequest>) {
  const { reply, sent } = fakeReply();
  for (const middleware of middlewares as Middleware[]) {
    let passed = false;
    await middleware(caller as AuthedRequest, reply, () => (passed = true));
    if (!passed) return sent;
  }
  return 'passed' as const;
}

const caller = (appRole: 'viewer' | 'editor' | 'owner' | 'admin', permissions: Permission[] = []) => ({
  userId: `${appRole}-1`,
  appRole,
  permissions: new Set<Permission>(permissions),
});

describe('drivers that ship with the app', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses an install, and says so in the check', async () => {
    vi.stubEnv('FOXSCHEMA_MANAGED_DRIVERS', 'true');
    const { reply, sent } = fakeReply();
    await route('POST', '/driver/install').handler({ body: { dialect: 'redis' } } as unknown as AuthedRequest, reply);
    expect(sent.status).toBe(403);
    expect(sent.body).toMatchObject({ success: false, code: 'forbidden' });

    const tools = createConnectionToolRoutes({
      connectionModule: { checkDriver: () => ({ packageName: 'redis', installed: false }) } as unknown as ConnectionModule,
      resolveRef: (async () => undefined) as unknown as ConnectionResolver['resolveRef'],
    }).flatten();
    const check = fakeReply();
    await tools
      .find((r) => r.path === '/driver/check')!
      .handler({ query: { dialect: 'redis' } } as unknown as AuthedRequest, check.reply);
    expect(check.sent.body).toMatchObject({ packageName: 'redis', managed: true });
  });
});

describe('driver routes', () => {
  it('refuses an install from an account without admin.drivers, whatever its workspace role', async () => {
    const install = route('POST', '/driver/install');
    for (const role of ['viewer', 'editor', 'owner'] as const) {
      const sent = await guardsAnswer(install.middlewares, caller(role, ['editor.run', 'editor.ddl', 'workspace.settings']));
      expect(sent, role).not.toBe('passed');
      if (sent === 'passed') continue;
      expect(sent.status, role).toBe(403);
      expect(sent.body.missing, role).toEqual(['admin.drivers']);
    }
  });

  it('lets an admin install, and an account granted admin.drivers', async () => {
    const install = route('POST', '/driver/install');
    expect(await guardsAnswer(install.middlewares, caller('admin'))).toBe('passed');
    expect(await guardsAnswer(install.middlewares, caller('editor', ['admin.drivers']))).toBe('passed');
  });

  it('leaves checking a driver open to everyone signed in', async () => {
    const check = route('GET', '/driver/check');
    expect(await guardsAnswer(check.middlewares, caller('viewer'))).toBe('passed');
  });
});

describe('POST /connection/test', () => {
  it('refuses callers without any database-access permission', async () => {
    const testRoute = route('POST', '/connection/test');
    const sent = await guardsAnswer(testRoute.middlewares, caller('viewer', ['workflow.access', 'git.view']));
    expect(sent).not.toBe('passed');
    if (sent === 'passed') return;
    expect(sent.status).toBe(403);
    expect(sent.body.missing).toEqual(['schema.browse', 'schema.compare', 'editor.run', 'utility.access']);
  });

  it('allows callers with schema.browse, schema.compare, editor.run, utility.access, or admin', async () => {
    const testRoute = route('POST', '/connection/test');
    expect(await guardsAnswer(testRoute.middlewares, caller('admin'))).toBe('passed');
    for (const perm of ['schema.browse', 'schema.compare', 'editor.run', 'utility.access'] as const) {
      expect(await guardsAnswer(testRoute.middlewares, caller('viewer', [perm])), perm).toBe('passed');
    }
  });

  it('redacts credentials from connection error messages', async () => {
    const toolRoutes = createConnectionToolRoutes({
      connectionModule: {
        testConnection: async () => {
          throw new Error('connect ECONNREFUSED postgres://admin:TopSecret42@10.0.0.5:5432/prod password=OtherSecret99');
        },
      } as unknown as ConnectionModule,
      resolveRef: (async () => ({ dialect: 'postgres', option: {}, schema: '' })) as unknown as ConnectionResolver['resolveRef'],
    }).flatten();
    const testRoute = toolRoutes.find((r) => r.method === 'POST' && r.path === '/connection/test')!;
    const { reply, sent } = fakeReply();
    await testRoute.handler(
      { userId: 'u1', appRole: 'editor', workspaceId: 'w1', body: {} } as unknown as AuthedRequest,
      reply
    );
    expect(sent.body.success).toBe(false);
    expect(String(sent.body.error)).not.toContain('TopSecret42');
    expect(String(sent.body.error)).not.toContain('OtherSecret99');
    expect(String(sent.body.error)).toContain('***');
  });

  /** Run /connection/test with a resolver and a driver that behave as given. */
  async function runTest(
    resolveRef: () => Promise<unknown>,
    testConnection: () => Promise<unknown>
  ) {
    const toolRoutes = createConnectionToolRoutes({
      connectionModule: { testConnection } as unknown as ConnectionModule,
      resolveRef: resolveRef as unknown as ConnectionResolver['resolveRef'],
    }).flatten();
    const testRoute = toolRoutes.find((r) => r.method === 'POST' && r.path === '/connection/test')!;
    const { reply, sent } = fakeReply();
    await testRoute.handler(
      { userId: 'u1', appRole: 'editor', workspaceId: 'w1', body: {} } as unknown as AuthedRequest,
      reply
    );
    return sent;
  }

  it('answers a failed login or unreachable server as a connection error (4xx), never a 500', async () => {
    const resolved = async () => ({ dialect: 'sqlserver', option: {}, schema: '' });
    for (const driverError of [
      new Error("Login failed for user 'sa'."),
      new Error('Failed to connect to localhost:1433 - Could not connect (sequence)'),
    ]) {
      const sent = await runTest(resolved, async () => {
        throw driverError;
      });
      expect(sent.status, driverError.message).toBe(400);
      expect(sent.body).toMatchObject({ success: false, code: 'invalid_input' });
      expect(String(sent.body.error)).toContain(driverError.message.slice(0, 12));
    }
  });

  it('keeps the status of a refused or missing saved connection', async () => {
    const { ServiceError } = await import('../../platform/contracts/actor');
    const missing = await runTest(async () => {
      throw new ServiceError('not_found', 'Saved connection not found');
    }, async () => ({ success: true }));
    expect(missing.status).toBe(404);
    const refused = await runTest(async () => {
      throw new ServiceError('forbidden', 'no');
    }, async () => ({ success: true }));
    expect(refused.status).toBe(403);
  });

  it('rejects empty or whitespace database paths for SQLite and DuckDB with 400', async () => {
    for (const dialect of ['sqlite', 'duckdb']) {
      for (const option of [{}, { database: '' }, { database: '   ' }, { connectionString: '   ' }]) {
        const testConnection = vi.fn(async () => ({ success: true }));
        const sent = await runTest(
          async () => ({ dialect, option, schema: 'main' }),
          testConnection
        );
        expect(sent.status, `${dialect} ${JSON.stringify(option)}`).toBe(400);
        expect(sent.body).toMatchObject({ success: false, code: 'invalid_input' });
        expect(String(sent.body.error)).toMatch(/database file path is required/i);
        expect(testConnection).not.toHaveBeenCalled();
      }
    }
  });

  it('allows explicit :memory: or non-empty file path for SQLite and DuckDB', async () => {
    for (const [dialect, option] of [
      ['sqlite', { database: '/tmp/demo.db' }],
      ['sqlite', { database: ':memory:' }],
      ['duckdb', { database: '/tmp/demo.duckdb' }],
      ['duckdb', { database: ':memory:' }],
    ] as const) {
      const testConnection = vi.fn(async () => ({ success: true, version: '1.0' }));
      const sent = await runTest(
        async () => ({ dialect, option, schema: 'main' }),
        testConnection
      );
      expect(sent.status ?? 200, `${dialect} ${JSON.stringify(option)}`).toBe(200);
      expect(sent.body).toMatchObject({ success: true });
      expect(testConnection).toHaveBeenCalledTimes(1);
    }
  });
});
