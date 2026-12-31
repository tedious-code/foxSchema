/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * App info records the active metadata database and key scheme as it answers,
 * and a failure to record never fails the answer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Permission } from '@foxschema/shared';
import type { AppRequest, AuthedRequest, Middleware } from '../../platform/http/types';
import { fakeReply, routeHandler } from '../../platform/http/route-doubles';
import type { AppSettingsStore } from '../../platform/settings/app-settings.service';
import { targetLocks } from '../../platform/guards/target-lock';
import * as metadataRegistry from '../../database/stores/registry';
import { createSystemRoutes } from './system.routes';

vi.mock('../../database/stores/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../database/stores/registry')>();
  return {
    ...actual,
    createMetadataStore: vi.fn(actual.createMetadataStore),
  };
});

function appInfo(settings: Pick<AppSettingsStore, 'set'>, req: Partial<AuthedRequest> = {}) {
  const handler = routeHandler(createSystemRoutes(settings as AppSettingsStore), 'GET', '/app-info');
  const { reply, sent } = fakeReply();
  return {
    run: () => handler(req as AppRequest, reply),
    body: () =>
      sent.body as {
        db: { engine: string; location?: string };
        security: { keyScheme: string; emailBound: boolean; boundEmail?: string };
      },
  };
}

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
  targetLocks.releaseAll();
});

describe('GET /app-info', () => {
  it('is strictly read-only and never mutates app_settings', async () => {
    process.env.APP_DB_ENGINE = 'sqlite';
    process.env.APP_DB_PATH = '/tmp/fox-meta.db';
    const set = vi.fn(async (_key: string, _value: string) => undefined);
    const call = appInfo({ set }, { userId: 'a1', appRole: 'admin' });
    await call.run();
    expect(set).not.toHaveBeenCalled();
    expect(call.body().db.engine).toBe('sqlite');
    expect(call.body().db.location).toBe('fox-meta.db');
  });

  it('omits the database name and boundEmail for non-admin users while keeping them for admins', async () => {
    process.env.APP_DB_ENGINE = 'sqlite';
    process.env.APP_DB_PATH = '/var/lib/foxschema/secret-meta.db';
    process.env.APP_USER_EMAIL = 'admin-owner@example.com';

    for (const role of ['viewer', 'editor', 'owner'] as const) {
      const call = appInfo({ set: vi.fn() }, { userId: `${role}-1`, appRole: role });
      await call.run();
      expect(call.body().db.engine).toBe('sqlite');
      expect(call.body().db.location).toBeUndefined();
      expect(call.body().security.boundEmail).toBeUndefined();
      expect(JSON.stringify(call.body())).not.toContain('/var/lib/foxschema');
      expect(JSON.stringify(call.body())).not.toContain('admin-owner@example.com');
    }

    const adminCall = appInfo({ set: vi.fn() }, { userId: 'admin-1', appRole: 'admin' });
    await adminCall.run();
    expect(adminCall.body().db.location).toBe('secret-meta.db');
    expect(adminCall.body().security.boundEmail).toBe('admin-owner@example.com');
  });
});

describe('where the database is on the host', () => {
  it.each([
    ['sqlite', { APP_DB_PATH: '/home/u1234/domains/fox.example.com/data/fox.db' }, 'fox.db'],
    ['postgres', { APP_DB_URL: 'postgres://fox:s3cret@db.internal:5432/fox_meta' }, 'fox_meta'],
  ])('tells an admin only the name of a %s database', async (engine, vars, name) => {
    Object.assign(process.env, { APP_DB_ENGINE: engine }, vars);
    const call = appInfo({ set: vi.fn() }, { userId: 'a1', appRole: 'admin' });
    await call.run();
    expect(call.body().db).toEqual({ engine, location: name });
    expect(JSON.stringify(call.body())).not.toMatch(/u1234|domains|db\.internal|s3cret/);
  });
});

describe('POST /db/test', () => {
  it('requires admin.drivers permission and refuses non-admin roles', async () => {
    const route = systemRoute('POST', '/db/test');
    for (const role of ['viewer', 'editor', 'owner'] as const) {
      const sent = await guardsAnswer(route.middlewares, caller(role, ['editor.run', 'editor.ddl', 'schema.migrate']));
      expect(sent, role).not.toBe('passed');
      if (sent === 'passed') continue;
      expect(sent.status, role).toBe(403);
      expect(sent.body.missing, role).toEqual(['admin.drivers']);
    }
    expect(await guardsAnswer(route.middlewares, caller('admin'))).toBe('passed');
  });

  it('redacts credentials in error messages when the metadata store probe fails', async () => {
    process.env.LOCAL_SINGLE_USER = 'true';
    vi.mocked(metadataRegistry.createMetadataStore).mockImplementationOnce(() => ({
      init: async () => {
        throw new Error(
          'connect failed for postgres://dbadmin:SuperSecretPass99@127.0.0.1:5432/meta (password=TopSecret88)'
        );
      },
      close: async () => undefined,
    }) as never);
    const handler = routeHandler(createSystemRoutes(), 'POST', '/db/test');
    const { reply, sent } = fakeReply();
    await handler(
      {
        userId: 'admin-1',
        appRole: 'admin',
        body: {
          engine: 'postgres',
          url: 'postgres://dbadmin:SuperSecretPass99@127.0.0.1:5432/meta',
        },
      } as unknown as AppRequest,
      reply
    );
    expect(sent.body.ok).toBe(false);
    expect(String(sent.body.error)).not.toContain('SuperSecretPass99');
    expect(String(sent.body.error)).not.toContain('TopSecret88');
    expect(String(sent.body.error)).toContain('postgres://dbadmin:***@127.0.0.1:5432/meta');
    expect(String(sent.body.error)).toContain('password=***');
  });

  it('returns 400 invalid_input when request body is undefined', async () => {
    process.env.LOCAL_SINGLE_USER = 'true';
    const handler = routeHandler(createSystemRoutes(), 'POST', '/db/test');
    const { reply, sent } = fakeReply();
    await handler(
      { userId: 'admin-1', appRole: 'admin', body: undefined } as unknown as AppRequest,
      reply
    );
    expect(sent.status).toBe(400);
    expect(sent.body.code).toBe('invalid_input');
  });
});

describe('GET /activity', () => {
  it('scopes active tasks to the requester workspace for non-admins and shows all for admins', async () => {
    targetLocks.acquire('postgres://db-a/app/public', {
      userId: 'u-a',
      workspaceId: 'ws-a',
      operation: 'migrate',
    });
    targetLocks.acquire('postgres://db-b/secret/private', {
      userId: 'u-b',
      workspaceId: 'ws-b',
      operation: 'migrate',
    });
    targetLocks.acquire('postgres://db-legacy/app/public', {
      userId: 'u-a',
      operation: 'clone',
    });

    const handler = routeHandler(createSystemRoutes(), 'GET', '/activity');

    const ask = async (req: Partial<AuthedRequest>) => {
      const { reply, sent } = fakeReply();
      await handler(req as AppRequest, reply);
      return sent.body as { count: number; tasks: Array<{ target: string }> };
    };

    // Member of ws-a sees ws-a tasks and their own legacy lock, NOT ws-b.
    const asA = await ask({ userId: 'u-a', appRole: 'viewer', workspaceId: 'ws-a' });
    expect(asA.tasks.map((t) => t.target).sort()).toEqual([
      'postgres://db-a/app/public',
      'postgres://db-legacy/app/public',
    ]);

    // Another member of ws-a sees ws-a tasks, NOT ws-b and NOT u-a's un-scoped lock.
    const asA2 = await ask({ userId: 'u-a2', appRole: 'viewer', workspaceId: 'ws-a' });
    expect(asA2.tasks.map((t) => t.target)).toEqual(['postgres://db-a/app/public']);

    // Demo member of ws-a sees task count/operation, never the host/database/schema target.
    const asDemo = await ask({ userId: 'demo-1', appRole: 'demo', workspaceId: 'ws-a' });
    expect(asDemo.count).toBe(1);
    expect(asDemo.tasks[0].target).toBe('');
    expect(JSON.stringify(asDemo)).not.toContain('db-a');

    // Member of ws-b sees only ws-b tasks.
    const asB = await ask({ userId: 'u-b', appRole: 'editor', workspaceId: 'ws-b' });
    expect(asB.tasks.map((t) => t.target)).toEqual(['postgres://db-b/secret/private']);

    // Admin sees all active tasks across workspaces.
    const asAdmin = await ask({ userId: 'admin-1', appRole: 'admin', workspaceId: 'ws-a' });
    expect(asAdmin.count).toBe(3);
  });
});

const systemRoutes = createSystemRoutes().flatten();
const systemRoute = (method: string, path: string) => {
  const found = systemRoutes.find((r) => r.method === method && r.path === path);
  if (!found) throw new Error(`${method} ${path} is not registered`);
  return found;
};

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

describe('driver inventory routes', () => {
  it('leaves listing drivers open to everyone signed in', async () => {
    expect(await guardsAnswer(systemRoute('GET', '/system/drivers').middlewares, caller('viewer'))).toBe('passed');
  });

  it.each(['/system/drivers/install', '/system/drivers/update', '/system/drivers/remove'] as const)(
    'refuses %s without admin.drivers',
    async (path) => {
      const sent = await guardsAnswer(systemRoute('POST', path).middlewares, caller('owner', ['editor.run']));
      expect(sent).not.toBe('passed');
      if (sent === 'passed') return;
      expect(sent.status).toBe(403);
      expect(sent.body.missing).toEqual(['admin.drivers']);
    }
  );

  it('changes no driver when they ship with the app', async () => {
    process.env.FOXSCHEMA_MANAGED_DRIVERS = 'true';
    for (const path of ['/system/drivers/install', '/system/drivers/update', '/system/drivers/remove']) {
      const { reply, sent } = fakeReply();
      await systemRoute('POST', path).handler({ body: { packageName: 'pg' } } as unknown as AppRequest, reply);
      expect(sent.status, path).toBe(403);
    }
  });

  it('does not update itself with npm when the app ships it', async () => {
    process.env.FOXSCHEMA_MANAGED_DRIVERS = 'true';
    const { reply, sent } = fakeReply();
    await systemRoute('POST', '/updates/apply').handler({ body: {} } as unknown as AppRequest, reply);
    expect(sent.status).toBe(403);
    expect(JSON.stringify(sent.body)).not.toMatch(/npm install/);
  });

  it('lets an admin install, update and remove', async () => {
    for (const path of ['/system/drivers/install', '/system/drivers/update', '/system/drivers/remove']) {
      expect(await guardsAnswer(systemRoute('POST', path).middlewares, caller('admin'))).toBe('passed');
      expect(await guardsAnswer(systemRoute('POST', path).middlewares, caller('editor', ['admin.drivers']))).toBe(
        'passed'
      );
    }
  });
});
