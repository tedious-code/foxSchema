/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * POST /data-migrate/execute classifies each op as the target's database
 * reads it, so a row op cannot carry a second statement that only the
 * database sees.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeReply, routeHandler } from '../../platform/http/route-doubles';
import { createDataMigrateRoutes } from './data-migrate.routes';
import { executeDataMigrateOps } from './data-migrate-execute';
import { DATA_MIGRATE_MAX_OPS } from '@foxschema/shared';

vi.mock('./data-migrate-execute', () => ({ executeDataMigrateOps: vi.fn(async () => ({ results: [] })) }));

describe('POST /data-migrate/execute', () => {
  beforeEach(() => vi.mocked(executeDataMigrateOps).mockClear());

  it('refuses an op that its database splits into two statements', async () => {
    const handler = routeHandler(
      createDataMigrateRoutes({
        resolveRef: vi.fn().mockResolvedValue({ dialect: 'postgres', option: {}, schema: 'public' }),
        dataMigrateHistory: {} as never,
      }),
      'POST',
      '/data-migrate/execute'
    );
    const { reply, sent } = fakeReply();
    // A backslash is a plain character in a PostgreSQL string: the quote
    // closes after it and the DELETE runs as a statement of its own.
    const op = { op: 'insert', key: 'k1', sql: "INSERT INTO t VALUES ('a\\'); DELETE FROM users; --')" };
    await handler({ body: { connectionId: 'c1', ops: [op] }, userId: 'u1', appRole: 'admin' } as never, reply as never);

    expect(sent.status).toBe(400);
    expect(sent.body.error).toMatch(/single statement/);
    expect(executeDataMigrateOps).not.toHaveBeenCalled();
  });

  it('takes up to DATA_MIGRATE_MAX_OPS (2,000) ops, and refuses one more', async () => {
    const handler = routeHandler(
      createDataMigrateRoutes({
        resolveRef: vi.fn().mockResolvedValue({ dialect: 'sqlite', option: {}, schema: '' }),
        dataMigrateHistory: {} as never,
      }),
      'POST',
      '/data-migrate/execute'
    );
    const ops = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ op: 'insert', key: `id=${i}`, sql: `INSERT INTO t (id) VALUES (${i})` }));
    const call = async (n: number) => {
      const { reply, sent } = fakeReply();
      await handler({ body: { connectionId: 'c1', ops: ops(n) }, userId: 'u1', appRole: 'admin' } as never, reply as never);
      return sent;
    };
    expect(DATA_MIGRATE_MAX_OPS).toBe(2000);
    const over = await call(2001);
    expect(over.status).toBe(400);
    expect(over.body.error).toMatch(/At most 2000 ops/);
    expect(executeDataMigrateOps).not.toHaveBeenCalled();
    await call(2000);
    expect(executeDataMigrateOps).toHaveBeenCalledOnce();
  });

  it('counts the statements inside a code fence', async () => {
    const handler = routeHandler(
      createDataMigrateRoutes({
        resolveRef: vi.fn().mockResolvedValue({ dialect: 'postgres', option: {}, schema: 'public' }),
        dataMigrateHistory: {} as never,
      }),
      'POST',
      '/data-migrate/execute'
    );
    const { reply, sent } = fakeReply();
    // The fence lines are comments to the database, which runs both writes.
    // Its verb reads as a delete, so only the count stands between the UPDATE
    // and an op priced as a delete.
    const op = { op: 'delete', key: 'k1', sql: '/* x */\n-- @node\nDELETE FROM a WHERE id = 1;\nUPDATE b SET x = 1;\n-- @end' };
    await handler({ body: { connectionId: 'c1', ops: [op] }, userId: 'u1', appRole: 'admin' } as never, reply as never);

    expect(sent.status).toBe(400);
    expect(sent.body.error).toMatch(/single statement/);
    expect(executeDataMigrateOps).not.toHaveBeenCalled();
  });

  describe('Transaction on an engine with none', () => {
    const run = async (dialect: string, useTransaction: boolean | undefined) => {
      const handler = routeHandler(
        createDataMigrateRoutes({
          resolveRef: vi.fn().mockResolvedValue({ dialect, option: {}, schema: undefined }),
          dataMigrateHistory: {} as never,
        }),
        'POST',
        '/data-migrate/execute'
      );
      const { reply, sent } = fakeReply();
      const op = { op: 'insert', key: 'k1', sql: "INSERT INTO t (id, name) VALUES (1, 'a')" };
      const body = { connectionId: 'c1', ops: [op], continueOnError: false, useTransaction };
      await handler({ body, userId: 'u1', appRole: 'admin' } as never, reply as never);
      return sent;
    };

    it('refuses to promise a rollback Redis cannot give', async () => {
      // Its adapter's begin and rollback do nothing, so a mid-batch failure
      // left the earlier rows written under a "rolled back" Transaction.
      const sent = await run('redis', true);

      expect(sent.status).toBe(400);
      expect(sent.body.error).toMatch(/Redis cannot undo a write/);
      expect(sent.body.error).toMatch(/Turn Transaction off/);
      expect(executeDataMigrateOps).not.toHaveBeenCalled();
    });

    it('runs without one when the client does not ask', async () => {
      // The flag defaulted to on when omitted; on Redis that default is the
      // same false promise, so it follows the engine instead.
      const sent = await run('redis', undefined);

      expect(sent.status).not.toBe(400);
      expect(vi.mocked(executeDataMigrateOps).mock.calls[0]?.[4]).toMatchObject({ useTransaction: false });
    });

    it('still wraps the batch where the engine can roll it back', async () => {
      await run('postgres', true);
      expect(vi.mocked(executeDataMigrateOps).mock.calls[0]?.[4]).toMatchObject({ useTransaction: true });
    });
  });
});

describe('POST /data-migrate/execute sequence resync', () => {
  beforeEach(() => vi.mocked(executeDataMigrateOps).mockClear());
  const run = async (dialect: string, sequenceResync: unknown) => {
    const handler = routeHandler(
      createDataMigrateRoutes({
        resolveRef: vi.fn().mockResolvedValue({ dialect, option: {}, schema: 'demo_b' }),
        dataMigrateHistory: {} as never,
      }),
      'POST',
      '/data-migrate/execute'
    );
    const { reply, sent } = fakeReply();
    const op = { op: 'insert', key: 'id=1', sql: "INSERT INTO items (id, name) VALUES (1, 'a')" };
    await handler({ body: { connectionId: 'c1', ops: [op], sequenceResync }, userId: 'u1', appRole: 'admin' } as never, reply as never);
    return sent;
  };

  it('builds the Postgres resync from the table and columns the client names', async () => {
    await run('postgres', { table: 'items', columns: ['id'] });
    const opts = vi.mocked(executeDataMigrateOps).mock.calls[0]?.[4];
    expect(opts?.sequenceResync?.statements?.[0]?.params).toEqual(['"demo_b"."items"', 'id']);
  });

  it('asks for nothing on MySQL, and refuses a malformed request', async () => {
    await run('mysql', { table: 'items', columns: ['id'] });
    expect(vi.mocked(executeDataMigrateOps).mock.calls[0]?.[4]?.sequenceResync).toBeUndefined();

    vi.mocked(executeDataMigrateOps).mockClear();
    const sent = await run('postgres', { table: 'items', columns: 'id' });
    expect(sent.status).toBe(400);
    expect(executeDataMigrateOps).not.toHaveBeenCalled();
  });
});

describe('POST /data-migrate/execute, when the connection lookup is refused', () => {
  it('answers 403, not 400: inline details from a caller who may not use them', async () => {
    const { ServiceError } = await import('../../platform/contracts/actor');
    const { INLINE_CONNECTION_REFUSED } = await import('../../platform/authorization/connection-access');
    const handler = routeHandler(
      createDataMigrateRoutes({
        resolveRef: vi.fn().mockRejectedValue(new ServiceError('forbidden', INLINE_CONNECTION_REFUSED)),
        dataMigrateHistory: {} as never,
      }),
      'POST',
      '/data-migrate/execute'
    );
    const { reply, sent } = fakeReply();
    const op = { op: 'insert', key: 'k1', sql: 'INSERT INTO t VALUES (1)' };
    await handler({ body: { dialect: 'postgres', option: { host: '10.0.0.5' }, ops: [op] }, userId: 'u1' } as never, reply as never);
    expect(sent.status).toBe(403);
    expect(sent.body).toMatchObject({ code: 'forbidden', error: INLINE_CONNECTION_REFUSED });
    expect(executeDataMigrateOps).not.toHaveBeenCalled();
  });
});

