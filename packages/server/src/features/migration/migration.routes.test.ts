/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Running a migration needs `schema.migrate`, checked at the route.
 *
 * `/migration/execute` applies DDL to a real database, and unlike Compare it
 * has no service of its own that checks the permission again: the route guard
 * is the only thing between a viewer and the target. So the refusal has to
 * come before anything else, the connection lookup included.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Permission } from '@foxschema/shared';
import type { AuthedRequest } from '../../platform/http/types';
import { bindRoutes } from '../../platform/http/fastify-bind';
import { createMigrationRoutes } from './migration.routes';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(permissions: Permission[]) {
  // Rejecting stops a permitted request at the connection lookup, so nothing
  // past the guard needs a real database.
  const resolveRef = vi.fn().mockRejectedValue(new Error('no such connection'));
  // Named after the method the route calls, so "never ran" can fail.
  const runMigration = vi.fn();
  const router = createMigrationRoutes({
    resolveRef,
    migrationModule: { execute: runMigration } as never,
    migrationHistory: {} as never,
    connectionModule: {} as never,
    sqlGenerator: {} as never,
    captureLiveSchema: vi.fn(),
    normalizeTableSchemas: vi.fn(),
    gitMigrations: { read: vi.fn(), recordApplied: vi.fn(), commitRequired: vi.fn(), canSee: vi.fn() },
  });
  app = Fastify();
  app.addHook('onRequest', async (req) => {
    const authed = req as unknown as AuthedRequest;
    authed.userId = 'some-user';
    authed.appRole = 'viewer';
    authed.permissions = new Set(permissions);
  });
  bindRoutes(app, router.flatten());
  await app.ready();
  return { server: app, resolveRef, runMigration };
}

const execute = (server: FastifyInstance) =>
  server.inject({
    method: 'POST',
    url: '/migration/execute',
    payload: { connectionId: 'c1', steps: [{ sql: 'DROP TABLE orders' }] },
  });

describe('POST /migration/execute', () => {
  it('refuses an actor without schema.migrate before looking up the connection', async () => {
    // Everything short of migrating: browsing, comparing, running SQL.
    const { server, resolveRef, runMigration } = await serve(['schema.browse', 'schema.compare', 'editor.run']);
    const res = await execute(server);

    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('forbidden');
    expect(resolveRef).not.toHaveBeenCalled();
    expect(runMigration).not.toHaveBeenCalled();
  });

  it('lets an actor with schema.migrate past the guard', async () => {
    const { server, resolveRef } = await serve(['schema.migrate']);
    const res = await execute(server);

    expect(res.json().code).not.toBe('forbidden');
    expect(resolveRef).toHaveBeenCalledOnce();
  });

  it.each(['redis', 'mongodb'])('refuses a %s target: it can be browsed, not migrated', async (dialect) => {
    const { server, resolveRef, runMigration } = await serve(['schema.migrate']);
    resolveRef.mockResolvedValue({ dialect, option: {}, schema: '' });
    const res = await execute(server);

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('has no schema to compare');
    expect(runMigration).not.toHaveBeenCalled();
  });
});

/**
 * O1 (2026-12-13): a continueOnError run with failed steps reported
 * `done success: true`. It now reports `partial` — and what applied is still
 * snapshotted and recorded as a partial success, not as a failure.
 */
describe('POST /migration/execute — a continueOnError run that partly failed', () => {
  it('is recorded as PARTIAL_SUCCESS and its result snapshotted', async () => {
    const finish = vi.fn(async () => undefined);
    const captureLiveSchema = vi.fn(async () => ({ changed: true, versionNumber: 2, changeCount: 1 }));
    const router = createMigrationRoutes({
      resolveRef: vi.fn(async () => ({ dialect: 'sqlite', option: { database: ':memory:' }, schema: 'main' })),
      migrationModule: {
        execute: vi.fn(async (_d: string, _o: unknown, _s: string, _steps: unknown, send: (e: unknown) => void) => {
          send({ type: 'start', total: 2 });
          send({ type: 'object', objectName: 'a', objectType: 'TABLE', action: 'CREATE', status: 'FAILED', error: 'boom' });
          send({ type: 'object', objectName: 'b', objectType: 'TABLE', action: 'CREATE', status: 'SUCCESS' });
          send({ type: 'done', success: false, rolledBack: false, partial: true });
        }),
      } as never,
      migrationHistory: { start: vi.fn(async () => 'run-1'), finish } as never,
      connectionModule: { getProvider: () => ({}) } as never,
      sqlGenerator: {} as never,
      captureLiveSchema: captureLiveSchema as never,
      normalizeTableSchemas: vi.fn(),
      gitMigrations: { read: vi.fn(), recordApplied: vi.fn(), commitRequired: vi.fn(async () => false), canSee: vi.fn() },
    });
    app = Fastify();
    app.addHook('onRequest', async (req) => {
      const authed = req as unknown as AuthedRequest;
      authed.userId = 'some-user';
      authed.appRole = 'admin';
      authed.permissions = new Set<Permission>(['schema.migrate']);
    });
    bindRoutes(app, router.flatten());
    await app.ready();
    await app.inject({
      method: 'POST',
      url: '/migration/execute',
      payload: { connectionId: 'c1', continueOnError: true, steps: [] },
    });
    expect(finish).toHaveBeenCalledWith('run-1', expect.objectContaining({ status: 'PARTIAL_SUCCESS' }));
    expect(captureLiveSchema).toHaveBeenCalled();
  });
});

describe('POST /migration/execute, when the connection lookup is refused', () => {
  it('answers 403, not 400: inline details from a caller who may not use them', async () => {
    const { ServiceError } = await import('../../platform/contracts/actor');
    const { INLINE_CONNECTION_REFUSED } = await import('../../platform/authorization/connection-access');
    const { server, resolveRef, runMigration } = await serve(['schema.migrate']);
    resolveRef.mockRejectedValue(new ServiceError('forbidden', INLINE_CONNECTION_REFUSED));
    const res = await server.inject({
      method: 'POST',
      url: '/migration/execute',
      payload: { dialect: 'postgres', option: { host: '10.0.0.5' }, steps: [{ sql: 'DROP TABLE orders' }] },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'forbidden', error: INLINE_CONNECTION_REFUSED });
    expect(runMigration).not.toHaveBeenCalled();
  });
});

