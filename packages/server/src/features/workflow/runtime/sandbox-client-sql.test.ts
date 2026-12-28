/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The parent's half of delegated SQL: the sandbox child opens SQLite sessions
 * here over reverse RPC, one call per open / statement / BEGIN / COMMIT.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WorkflowSandboxClient } from './sandbox-client.js';

type Reply = { ok: boolean; result?: unknown; error?: { message?: string } };

/** Calls the client's reverse-RPC handler the way a child message would. */
function harness() {
  const client = new WorkflowSandboxClient({
    encryptionKey: '00'.repeat(32),
    resolveFoxSchemaConnection: async () => undefined,
    loadRuntimeConfig: async () => ({}) as never,
  });
  const replies = new Map<string, Reply>();
  const internals = client as unknown as {
    sendToChild: (msg: { id: string } & Reply) => void;
    handleReverseRpc: (id: string, method: string, params: unknown) => Promise<void>;
  };
  internals.sendToChild = (msg) => void replies.set(msg.id, msg);
  let next = 0;
  const call = async <T>(method: string, params: unknown): Promise<T> => {
    const id = `rpc-${next++}`;
    await internals.handleReverseRpc(id, method, params);
    const reply = replies.get(id)!;
    if (!reply.ok) throw new Error(reply.error?.message ?? 'rpc failed');
    return reply.result as T;
  };
  return { call };
}

describe('delegated SQLite sessions on one file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fox-sandbox-sql-'));
  const file = join(dir, 'target.db');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const Database = createRequire(import.meta.url)('better-sqlite3');
  const setup = new Database(file);
  setup.exec('CREATE TABLE staged (id INTEGER PRIMARY KEY, source TEXT)');
  setup.close();

  it('queues a second transaction until the first commits instead of nesting it', async () => {
    // What two batches reaching one SQLite write pipe at once send. On one
    // shared handle the second BEGIN used to fail with "cannot start a
    // transaction within a transaction"; on two dedicated handles (since the
    // editor needed real sessions) it met the file lock instead. Sessions on
    // one file now take turns through one gate (sessionGateFor).
    const { call } = harness();
    const open = { dialect: 'sqlite', option: { database: file }, dedicated: true };
    const a = (await call<{ sessionId: string }>('sqlOpen', open)).sessionId;
    const b = (await call<{ sessionId: string }>('sqlOpen', open)).sessionId;
    const insert = (sessionId: string, id: number, source: string) =>
      call('sqlQuery', { sessionId, sql: 'INSERT INTO staged (id, source) VALUES (?, ?)', params: [id, source] });

    await call('sqlTx', { sessionId: a, action: 'begin' });
    let bBegan = false;
    const bBegin = call('sqlTx', { sessionId: b, action: 'begin' }).then(() => {
      bBegan = true;
    });
    let bRead = false;
    const bQuery = call<Array<{ n: number }>>('sqlQuery', {
      sessionId: b,
      sql: 'SELECT count(*) AS n FROM staged',
      params: [],
    }).then((rows) => {
      bRead = true;
      return rows;
    });

    await insert(a, 1, 'a');
    await new Promise((resolve) => setImmediate(resolve));
    expect(bBegan).toBe(false);
    expect(bRead).toBe(false);

    await call('sqlTx', { sessionId: a, action: 'rollback' });
    await bBegin;
    // B's statement waited out A's transaction, so it never saw A's rolled-back row.
    expect(await bQuery).toEqual([{ n: 0 }]);
    await insert(b, 2, 'b');
    await call('sqlTx', { sessionId: b, action: 'commit' });
    await call('sqlClose', { sessionId: a });
    await call('sqlClose', { sessionId: b });

    const check = new Database(file, { readonly: true });
    expect(check.prepare('SELECT id, source FROM staged').all()).toEqual([{ id: 2, source: 'b' }]);
    check.close();
  });

  it('rolls back and frees the handle when a session closes mid-transaction', async () => {
    const { call } = harness();
    const open = { dialect: 'sqlite', option: { database: file }, dedicated: true };
    const a = (await call<{ sessionId: string }>('sqlOpen', open)).sessionId;
    const b = (await call<{ sessionId: string }>('sqlOpen', open)).sessionId;

    await call('sqlTx', { sessionId: a, action: 'begin' });
    await call('sqlQuery', { sessionId: a, sql: 'INSERT INTO staged (id, source) VALUES (?, ?)', params: [9, 'lost'] });
    // The child crashed or went idle between BEGIN and COMMIT.
    await call('sqlClose', { sessionId: a });

    await call('sqlTx', { sessionId: b, action: 'begin' });
    const rows = await call('sqlQuery', { sessionId: b, sql: 'SELECT id FROM staged WHERE id = 9', params: [] });
    await call('sqlTx', { sessionId: b, action: 'commit' });
    await call('sqlClose', { sessionId: b });
    expect(rows).toEqual([]);
  });

  it('hands a result over in batches, and leaves nothing open when the child stops early', async () => {
    const { call } = harness();
    const { sessionId } = await call<{ sessionId: string }>('sqlOpen', {
      dialect: 'sqlite',
      option: { database: file },
      dedicated: false,
    });
    type Batch = { rows: { i: number }[]; done: boolean };
    const sql = 'WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 25) SELECT i FROM s';
    const read = (extra = {}) => call<Batch>('sqlRead', { sessionId, sql, params: [], batchSize: 10, ...extra });
    const temp = () =>
      call('sqlQuery', { sessionId, sql: 'SELECT name FROM sqlite_temp_master', params: [] });

    const seen: number[] = [];
    let batch = await read();
    while (!batch.done) {
      expect(batch.rows.length).toBeLessThanOrEqual(10);
      seen.push(...batch.rows.map((row) => row.i));
      batch = await call<Batch>('sqlReadNext', { sessionId });
    }
    expect(seen).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));

    await read();
    expect(await temp()).toEqual([]);
    expect(await call<Batch>('sqlReadNext', { sessionId })).toEqual({ rows: [], done: true });
    expect((await read({ maxRows: 4 })).rows).toHaveLength(4);

    // The shared handle outlives the session: a read it left open must not.
    await read();
    await call('sqlClose', { sessionId });
    const again = await call<{ sessionId: string }>('sqlOpen', { dialect: 'sqlite', option: { database: file }, dedicated: false });
    expect(
      await call('sqlQuery', { sessionId: again.sessionId, sql: 'SELECT name FROM sqlite_temp_master', params: [] })
    ).toEqual([]);
    await expect(
      call('sqlRead', { sessionId: again.sessionId, sql: "ATTACH 'x.db' AS x", params: [], batchSize: 1 })
    ).rejects.toThrow(/attach/i);
    await call('sqlClose', { sessionId: again.sessionId });
  });
});
