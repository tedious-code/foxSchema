/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * P0-9 (2026-12-07): editor transactions were handed back to the shared pool,
 * and the editor's session hopped between connections.
 *
 * - MariaDB: tab 1 `BEGIN; UPDATE` on connection 1268; Utilities later ran on
 *   1268; tab 1's ROLLBACK ran on a new connection and undid nothing; 1268 kept
 *   its locks until KILL.
 * - SQL Server: the session hopped 58 → 57 → 67; ROLLBACK said "no corresponding
 *   BEGIN TRANSACTION"; tabs and destinations shared sessions.
 * - TiDB: Utilities ran on the session holding the user's BEGIN.
 * - Db2: one run's statements alternated between two connections.
 * - CockroachDB: an aborted transaction survived on a pooled connection.
 *
 * These drive POST /sql/execute against a fake database whose connections
 * have ids and a transaction flag, and whose pool hands back the most recently
 * returned connection — as mysql2's and pg's do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Permission } from '@foxschema/shared';

interface FakeConn {
  id: number;
  dest: string;
  pooled: boolean;
  inTx: boolean;
  closed: boolean;
  broken?: string;
  pgState?: 'idle' | 'open' | 'failed';
}

const fake = vi.hoisted(() => {
  const state = {
    nextId: 1,
    idle: new Map<string, FakeConn[]>(),
    conns: [] as FakeConn[],
    log: [] as { conn: number; sql: string; inTx: boolean }[],
    /** Connections handed back to the pool while a transaction was open on them. */
    pooledInTx: [] as number[],
    failures: [] as { match: RegExp; error: string; code?: string }[],
    adapterCalls: [] as { conn: number; call: string }[],
    /** Hand out the longest-idle connection first (round robin), like ibm_db's pool under load. */
    fifo: false,
  };
  const isBegin = (sql: string) => /^\s*(BEGIN|START\s+TRANSACTION)\b/i.test(sql);
  const isEnd = (sql: string) => /^\s*(COMMIT|ROLLBACK)\b/i.test(sql);
  return { state, isBegin, isEnd };
});

vi.mock('@foxschema/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('@foxschema/db')>();
  const { state, isBegin, isEnd } = fake;
  class FakeFactory {
    static async create(_dialect: string, option: { host?: string; database?: string }, opts: { pooled?: boolean } = {}) {
      const dest = `${option.host ?? ''}/${option.database ?? ''}`;
      const pooled = opts.pooled !== false;
      if (pooled) {
        const list = state.idle.get(dest);
        const reuse = state.fifo ? list?.shift() : list?.pop();
        if (reuse) return reuse;
      }
      const conn: FakeConn = { id: state.nextId++, dest, pooled, inTx: false, closed: false };
      state.conns.push(conn);
      return conn;
    }
    static async close(_dialect: string, conn: FakeConn) {
      if (conn.pooled) {
        if (conn.inTx) state.pooledInTx.push(conn.id);
        const list = state.idle.get(conn.dest) ?? [];
        list.push(conn);
        state.idle.set(conn.dest, list);
      } else {
        conn.closed = true;
      }
    }
    static executePositional() {
      return null;
    }
    static async executeOnConnection(dialect: string, conn: FakeConn, sql: string) {
      if (conn.closed) throw new Error('Connection is closed.');
      if (conn.broken) throw new Error(conn.broken);
      state.log.push({ conn: conn.id, sql, inTx: conn.inTx });
      const failure = state.failures.find((f) => f.match.test(sql));
      if (failure) {
        state.failures.splice(state.failures.indexOf(failure), 1);
        if (dialect === 'postgres' && conn.inTx) conn.pgState = 'failed';
        throw Object.assign(new Error(failure.error), failure.code ? { code: failure.code } : {});
      }
      if (isBegin(sql)) conn.inTx = true;
      if (isEnd(sql)) conn.inTx = false;
      if (dialect === 'postgres') conn.pgState = conn.inTx ? (conn.pgState === 'failed' ? 'failed' : 'open') : 'idle';
      return [];
    }
    static transactionState(dialect: string, conn: FakeConn) {
      return dialect === 'postgres' ? (conn.pgState ?? 'idle') : 'unknown';
    }
  }
  const fakeAdapter = {
    setCurrentSchema: async () => undefined,
    beginTransaction: async (conn: FakeConn) => {
      state.adapterCalls.push({ conn: conn.id, call: 'begin' });
      conn.inTx = true;
    },
    commitTransaction: async (conn: FakeConn) => {
      state.adapterCalls.push({ conn: conn.id, call: 'commit' });
      conn.inTx = false;
    },
    rollbackTransaction: async (conn: FakeConn) => {
      state.adapterCalls.push({ conn: conn.id, call: 'rollback' });
      conn.inTx = false;
      conn.pgState = 'idle';
    },
  };
  return { ...real, ConnectionFactory: FakeFactory, getAdapter: () => fakeAdapter };
});

import { fakeReply, routeHandler } from '../../platform/http/route-doubles';
import { createEditorRoutes, oneTransactionRefusal } from './editor.routes';
import { EditorSessionRegistry, isConnectionLost, transactionEffect } from './editor-session.service';

const { state } = fake;
const PERMISSIONS: Permission[] = ['editor.run', 'editor.dml', 'editor.ddl'];

let registry: EditorSessionRegistry;
let clock = 0;

function routes(dialect: string) {
  return createEditorRoutes({
    // Each saved connection is its own destination (host/database).
    resolveRef: vi.fn(async (_scope: unknown, ref: { connectionId?: string }) => ({
      dialect,
      option: { host: 'db', database: ref.connectionId ?? 'demo_a' },
      schema: undefined,
    })) as never,
    MAX_STATEMENTS: 25,
    MAX_STATEMENT_LENGTH: 100_000,
    isRunnableStatement: () => true,
    editorSessions: registry,
  } as never);
}

async function post(dialect: string, body: Record<string, unknown>, path = '/sql/execute') {
  const handler = routeHandler(routes(dialect), 'POST', path);
  const { reply, sent } = fakeReply();
  await handler(
    { body: { connectionId: 'demo_a', ...body }, userId: 'u1', appRole: 'member', permissions: new Set(PERMISSIONS) } as never,
    reply as never,
  );
  return sent;
}

/** One statement from a tab, as the editor sends it. */
const tab = (dialect: string, id: string, sql: string, extra: Record<string, unknown> = {}) =>
  post(dialect, { statements: [sql], session: { id }, ...extra });

const connOf = (sql: string) => state.log.filter((e) => e.sql.includes(sql)).map((e) => e.conn);

beforeEach(() => {
  state.nextId = 1;
  state.idle.clear();
  state.conns.length = 0;
  state.log.length = 0;
  state.pooledInTx.length = 0;
  state.failures.length = 0;
  state.adapterCalls.length = 0;
  state.fifo = false;
  clock = 1_000_000;
  registry = new EditorSessionRegistry({ now: () => clock }, { idleMs: 60_000, transactionIdleMs: 300_000 });
});

afterEach(async () => {
  await registry.closeAll();
});

describe('editor sessions keep a transaction on one connection (P0-9)', () => {
  it('MariaDB walk: BEGIN, UPDATE and ROLLBACK share one connection that no other work touches', async () => {
    await tab('mariadb', 'tab-1', 'BEGIN');
    const updated = await tab('mariadb', 'tab-1', 'UPDATE orders SET qty = 2 WHERE id = 1');
    // Utilities → User Connections: no session, a pooled connection.
    await post('mariadb', { statements: ['SELECT * FROM information_schema.processlist'] });
    // Tab 2 blocks on tab 1's row lock and times out.
    state.failures.push({ match: /UPDATE orders SET qty = 3/, error: 'Lock wait timeout exceeded; try restarting transaction' });
    const blocked = await tab('mariadb', 'tab-2', 'UPDATE orders SET qty = 3 WHERE id = 1');
    expect(blocked.body.results[0]).toMatchObject({ ok: false });
    const rolledBack = await tab('mariadb', 'tab-1', 'ROLLBACK');

    const [tabConn] = connOf('BEGIN');
    // No connection went back to the pool with a transaction open.
    expect(state.pooledInTx).toEqual([]);
    expect(connOf('UPDATE orders SET qty = 2')).toEqual([tabConn]);
    expect(connOf('ROLLBACK')).toEqual([tabConn]);
    expect(updated.body.session).toMatchObject({ inTransaction: true });
    expect(rolledBack.body.session).toMatchObject({ inTransaction: false });
    // Utilities and tab 2 never ran on tab 1's connection, nor inside its transaction.
    for (const sql of ['processlist', 'UPDATE orders SET qty = 3']) {
      const entry = state.log.find((e) => e.sql.includes(sql))!;
      expect(entry.conn).not.toBe(tabConn);
      expect(entry.inTx).toBe(false);
    }
    // The session's connection is its own, never a pooled one.
    expect(state.conns.find((c) => c.id === tabConn)!.pooled).toBe(false);
  });

  it('a lock-wait timeout on the tab itself does not drop the pin', async () => {
    await tab('mariadb', 'tab-1', 'BEGIN');
    state.failures.push({ match: /UPDATE t/, error: 'Lock wait timeout exceeded; try restarting transaction' });
    const failed = await tab('mariadb', 'tab-1', 'UPDATE t SET a = 1');
    expect(failed.body.session).toMatchObject({ inTransaction: true });
    await tab('mariadb', 'tab-1', 'ROLLBACK');
    expect(new Set([...connOf('BEGIN'), ...connOf('UPDATE t'), ...connOf('ROLLBACK')]).size).toBe(1);
  });

  it('SQL Server: two tabs, and one tab on two destinations, get separate sessions', async () => {
    await tab('sqlserver', 'tab-a', 'BEGIN TRAN');
    await tab('sqlserver', 'tab-b', 'SELECT @@SPID AS b');
    await post('sqlserver', { connectionId: 'demo_b', statements: ['SELECT @@SPID AS a_on_b'], session: { id: 'tab-a' } });
    await tab('sqlserver', 'tab-a', 'ROLLBACK TRAN');

    const a = connOf('BEGIN TRAN')[0];
    expect(connOf('ROLLBACK TRAN')).toEqual([a]);
    expect(connOf('AS b')[0]).not.toBe(a);
    expect(connOf('AS a_on_b')[0]).not.toBe(a);
    expect(connOf('AS a_on_b')[0]).not.toBe(connOf('AS b')[0]);
  });

  it('Db2: every statement of a run, and a session setting, stay on one connection', async () => {
    // A pool with two idle connections that it hands out in turn.
    state.fifo = true;
    await Promise.all([1, 2].map((n) => post('db2', { statements: [`VALUES ${n}`] })));
    state.log.length = 0;
    await tab('db2', 'tab-1', 'SET CURRENT LOCK TIMEOUT 5');
    await post('db2', { statements: ['UPDATE t SET a = 1', 'UPDATE t SET a = 2'], session: { id: 'tab-1' } });
    await tab('db2', 'tab-1', 'UPDATE t SET a = 3');
    expect(new Set(state.log.map((e) => e.conn)).size).toBe(1);
  });

  it('a lost connection fails clearly, closes the orphan, and the next run is told before anything runs', async () => {
    await tab('mariadb', 'tab-1', 'BEGIN');
    const pinned = state.conns[0]!;
    pinned.broken = 'Connection lost: The server closed the connection.';

    const failed = await tab('mariadb', 'tab-1', 'UPDATE t SET a = 1');
    expect(failed.body.results[0].ok).toBe(false);
    expect(failed.body.results[0].error).toMatch(/open transaction was lost/);
    expect(failed.body.session).toMatchObject({ inTransaction: false, lost: true });
    expect(state.adapterCalls).toContainEqual({ conn: pinned.id, call: 'rollback' });
    expect(pinned.closed).toBe(true);

    // The user's ROLLBACK must not quietly run on a fresh connection.
    const next = await tab('mariadb', 'tab-1', 'ROLLBACK');
    expect(next.status).toBe(409);
    expect(next.body.error).toMatch(/open transaction was lost/);
    expect(connOf('ROLLBACK')).toEqual([]);

    // Once told, the tab starts over on a new connection.
    await tab('mariadb', 'tab-1', 'SELECT 1 AS again');
    expect(connOf('AS again')[0]).not.toBe(pinned.id);
  });

  it('after a server restart or reload, a tab that had a transaction is told instead of run', async () => {
    const sent = await tab('cockroachdb', 'tab-1', 'UPDATE t SET a = 1', { session: { id: 'tab-1', expectTransaction: true } });
    expect(sent.status).toBe(409);
    expect(sent.body.error).toMatch(/transaction is gone/);
    expect(state.log).toEqual([]);
    expect(state.conns).toEqual([]);
  });

  it('an open transaction left idle is rolled back and closed, and the tab hears why', async () => {
    await tab('mariadb', 'tab-1', 'BEGIN');
    await tab('mariadb', 'tab-1', 'UPDATE t SET a = 1');
    const pinned = state.conns[0]!;
    clock += 300_001;
    await registry.sweep();
    expect(state.adapterCalls).toContainEqual({ conn: pinned.id, call: 'rollback' });
    expect(pinned.closed).toBe(true);

    const next = await tab('mariadb', 'tab-1', 'COMMIT', { session: { id: 'tab-1', expectTransaction: true } });
    expect(next.status).toBe(409);
    expect(next.body.error).toMatch(/rolled back: it sat unused/);
    expect(connOf('COMMIT')).toEqual([]);
  });

  it('CockroachDB: an aborted transaction is reported, and releasing the tab rolls it back and closes it', async () => {
    await tab('postgres', 'tab-1', 'BEGIN');
    state.failures.push({ match: /ALTER TABLE/, error: 'relation "nope" does not exist' });
    const failed = await tab('postgres', 'tab-1', 'ALTER TABLE nope ADD COLUMN c int');
    expect(failed.body.session).toMatchObject({ inTransaction: true, aborted: true });

    const pinned = state.conns[0]!;
    const released = await post('postgres', { session: { id: 'tab-1' } }, '/sql/session/release');
    expect(released.body).toEqual({ released: 1, rolledBack: 1 });
    expect(state.adapterCalls).toContainEqual({ conn: pinned.id, call: 'rollback' });
    expect(pinned.closed).toBe(true);
    // Schema load, Utilities — anything pooled — never sees that connection.
    await post('postgres', { statements: ['SELECT 1 AS schema_load'] });
    expect(connOf('AS schema_load')[0]).not.toBe(pinned.id);
  });

  it('Oracle: SET TRANSACTION opens a transaction the adapter keeps, and ROLLBACK goes through it', async () => {
    await tab('oracle', 'tab-1', 'SET TRANSACTION READ WRITE');
    await tab('oracle', 'tab-1', 'UPDATE t SET a = 1');
    const done = await tab('oracle', 'tab-1', 'ROLLBACK');

    const pinned = state.conns[0]!.id;
    expect(state.adapterCalls).toEqual([
      { conn: pinned, call: 'begin' },
      { conn: pinned, call: 'rollback' },
    ]);
    expect(connOf('UPDATE t')).toEqual([pinned]);
    expect(done.body.session).toMatchObject({ inTransaction: false });
  });

  it('Oracle: a SET TRANSACTION that fails leaves the adapter committing each statement again (B2)', async () => {
    state.failures.push({ match: /SET TRANSACTION/, error: 'ORA-02179: valid options: ISOLATION LEVEL { SERIALIZABLE | READ COMMITTED }' });
    const failed = await tab('oracle', 'tab-1', 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    expect(failed.body.results[0].ok).toBe(false);
    expect(failed.body.session).toMatchObject({ inTransaction: false });
    // The adapter was told a transaction began before the statement ran; the
    // failure must undo that, or every later write stays uncommitted and is
    // rolled back when the session closes.
    const conn = state.conns[0]!;
    expect(conn.inTx).toBe(false);
    expect(state.adapterCalls.map((c) => c.call)).toEqual(['begin', 'rollback']);

    // A later SET TRANSACTION still opens one through the adapter.
    await tab('oracle', 'tab-1', 'SET TRANSACTION READ WRITE');
    expect(state.adapterCalls.map((c) => c.call)).toEqual(['begin', 'rollback', 'begin']);
  });

  it('server shutdown rolls back and closes every session', async () => {
    await tab('mariadb', 'tab-1', 'BEGIN');
    await registry.closeAll();
    expect(state.adapterCalls).toContainEqual({ conn: state.conns[0]!.id, call: 'rollback' });
    expect(state.conns[0]!.closed).toBe(true);
  });
});

describe('requests without a session never leave a transaction on a pooled connection (P0-9)', () => {
  it('refuses a BEGIN left open, before touching the database', async () => {
    const sent = await post('mariadb', { statements: ['BEGIN'] });
    expect(sent.status).toBe(400);
    expect(sent.body.error).toMatch(/no editor session/);
    expect(state.conns).toEqual([]);
  });

  it('runs BEGIN … COMMIT sent together on a connection of its own, closed afterwards', async () => {
    const sent = await post('mariadb', { statements: ['BEGIN', 'UPDATE t SET a = 1', 'COMMIT'] });
    expect(sent.body.results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    expect(state.conns).toHaveLength(1);
    expect(state.conns[0]).toMatchObject({ pooled: false, closed: true });
  });

  it('runs One transaction on a connection of its own', async () => {
    await post('postgres', { statements: ['UPDATE t SET a = 1', 'UPDATE t SET a = 2'], transaction: true });
    expect(state.conns[0]).toMatchObject({ pooled: false, closed: true });
    expect(state.pooledInTx).toEqual([]);
  });

  it('refuses One transaction inside a tab whose transaction is already open', async () => {
    await tab('postgres', 'tab-1', 'BEGIN');
    const sent = await post('postgres', {
      statements: ['UPDATE t SET a = 1', 'UPDATE t SET a = 2'],
      transaction: true,
      session: { id: 'tab-1' },
    });
    expect(sent.status).toBe(400);
    expect(sent.body.error).toMatch(/already has an open transaction/);
    expect(connOf('UPDATE t')).toEqual([]);
  });
});

/**
 * Review 2026-12-13 (S4): every tab that ran anything held a dedicated
 * connection — 10 users × 10 tabs was 100 PostgreSQL connections. A tab pins
 * one only while a transaction is open or after a statement that leaves
 * session state (SET, USE, ALTER SESSION, a temporary table); everything else
 * runs on the pool. Pinned sessions per destination are capped.
 */
describe('editor sessions pin a connection only when the tab needs one (S4)', () => {
  it('reads and autocommitted writes run on the pool and pin nothing', async () => {
    const read = await tab('postgres', 'tab-1', 'SELECT 1 AS one');
    await tab('postgres', 'tab-1', 'UPDATE t SET a = 1');
    expect(registry.size()).toBe(0);
    expect(state.conns.every((c) => c.pooled)).toBe(true);
    expect(read.body.session).toMatchObject({ id: 'tab-1', inTransaction: false });
  });

  it('BEGIN pins the tab to one connection until COMMIT, then lets it go', async () => {
    await tab('postgres', 'tab-1', 'BEGIN');
    expect(registry.size()).toBe(1);
    await tab('postgres', 'tab-1', 'UPDATE t SET a = 1');
    const committed = await tab('postgres', 'tab-1', 'COMMIT');
    expect(committed.body.session).toMatchObject({ inTransaction: false });
    const pinned = state.conns.find((c) => !c.pooled)!;
    expect(new Set([...connOf('BEGIN'), ...connOf('UPDATE t'), ...connOf('COMMIT')])).toEqual(new Set([pinned.id]));
    expect(registry.size()).toBe(0);
    expect(pinned.closed).toBe(true);
    await tab('postgres', 'tab-1', 'SELECT 2 AS after_commit');
    expect(connOf('AS after_commit')[0]).not.toBe(pinned.id);
  });

  it('a session setting keeps the pin: later statements see it', async () => {
    await tab('mysql', 'tab-1', "SET @who = 'me'");
    await tab('mysql', 'tab-1', 'SELECT @who AS who');
    expect(registry.size()).toBe(1);
    expect(new Set([...connOf('SET @who'), ...connOf('AS who')]).size).toBe(1);
    expect(state.conns.find((c) => c.id === connOf('AS who')[0])!.pooled).toBe(false);
  });

  it('caps pinned sessions per destination with a clear refusal, and other destinations still work', async () => {
    registry = new EditorSessionRegistry({ now: () => clock }, { idleMs: 60_000, transactionIdleMs: 300_000, maxPerDestination: 2 });
    await tab('postgres', 'tab-1', 'BEGIN');
    await tab('postgres', 'tab-2', 'BEGIN');
    const third = await tab('postgres', 'tab-3', 'BEGIN');
    expect(third.status).toBe(409);
    expect(third.body.error).toMatch(/2 editor sessions .*this database/i);
    expect(connOf('BEGIN')).toHaveLength(2);
    // Reading on the same database needs no pin and still runs.
    const read = await tab('postgres', 'tab-3', 'SELECT 3 AS still_reads');
    expect(read.body.results[0].ok).toBe(true);
    const other = await post('postgres', { connectionId: 'demo_b', statements: ['BEGIN'], session: { id: 'tab-3' } });
    expect(other.body.results[0].ok).toBe(true);
    expect(other.body.session).toMatchObject({ inTransaction: true });
  });
});

/** S7: COMMIT or ROLLBACK with nothing open says so — on Oracle each statement commits on its own. */
describe('COMMIT and ROLLBACK with no open transaction (S7)', () => {
  it('Oracle: ROLLBACK after an UPDATE that already committed says so', async () => {
    await tab('oracle', 'tab-1', 'UPDATE t SET a = 1');
    const rolled = await tab('oracle', 'tab-1', 'ROLLBACK');
    expect(rolled.body.results[0].ok).toBe(true);
    expect(rolled.body.session.notice).toMatch(/no transaction was open/i);
    expect(rolled.body.session.notice).toMatch(/SET TRANSACTION/);
  });

  it('PostgreSQL: COMMIT with nothing open says so; COMMIT of a real transaction does not', async () => {
    const lone = await tab('postgres', 'tab-1', 'COMMIT');
    expect(lone.body.session.notice).toMatch(/no transaction was open/i);
    await tab('postgres', 'tab-1', 'BEGIN');
    const real = await tab('postgres', 'tab-1', 'COMMIT');
    expect(real.body.session.notice).toBeUndefined();
  });
});

/** S3: the idle sweep never holds up a request, and a session is closed once. */
describe('editor session sweep (S3)', () => {
  function registryWith(hangRollbackOf: Set<string>) {
    const calls = { rollback: [] as string[], close: [] as string[] };
    let n = 0;
    const r = new EditorSessionRegistry(
      {
        open: async () => ({ id: `c${++n}` }),
        close: async (_d, c) => {
          calls.close.push((c as { id: string }).id);
        },
        adapter: () => ({
          beginTransaction: async () => undefined,
          commitTransaction: async () => undefined,
          rollbackTransaction: (c) => {
            calls.rollback.push((c as { id: string }).id);
            return hangRollbackOf.has((c as { id: string }).id) ? new Promise<void>(() => undefined) : Promise.resolve();
          },
        }),
        transactionState: () => 'unknown',
        now: () => clock,
      },
      { idleMs: 60_000, transactionIdleMs: 300_000 },
    );
    return { r, calls };
  }
  const ref = (id: string) => ({ owner: 'u1', id, dialect: 'postgres', option: { host: 'db', database: 'demo_a' } });
  /** Work that leaves a transaction open, so the session stays pinned. */
  const openTx = async (_s: unknown, tracker: { open: boolean }) => {
    tracker.open = true;
    return [];
  };

  it("a request does not wait for the rollback of another tab's dead session", async () => {
    const { r } = registryWith(new Set(['c1']));
    await r.run(ref('dead'), openTx);
    clock += 300_001;
    const started = Date.now();
    const raced = await Promise.race([
      r.run(ref('alive'), openTx).then(() => 'ran'),
      new Promise((resolve) => setTimeout(() => resolve('waited'), 1_000)),
    ]);
    expect(raced).toBe('ran');
    expect(Date.now() - started).toBeLessThan(1_000);
    await r.closeAll();
  });

  it('two sweeps at once roll back and close each expired session once', async () => {
    const { r, calls } = registryWith(new Set());
    await r.run(ref('tab-1'), openTx);
    await r.run(ref('tab-2'), openTx);
    clock += 300_001;
    await Promise.all([r.sweep(), r.sweep(), r.release('u1', 'tab-2')]);
    expect(calls.rollback.sort()).toEqual(['c1', 'c2']);
    expect(calls.close.sort()).toEqual(['c1', 'c2']);
    await r.closeAll();
  });
});

/** Nits from the 2026-12-13 review. */
describe('transaction text and lost connections read per dialect and per error code', () => {
  it("a T-SQL IF … BEGIN … END block is not a transaction's begin or end", () => {
    expect(transactionEffect('sqlserver', 'IF @@TRANCOUNT > 0 BEGIN UPDATE t SET a = 1; END')).toBeNull();
    expect(transactionEffect('sqlserver', 'BEGIN TRAN')).toBe('begin');
    // A T-SQL batch with no `;` is still two statements: the COMMIT ends the transaction.
    expect(transactionEffect('sqlserver', 'UPDATE t SET a = 1 COMMIT')).toBe('commit');
    expect(transactionEffect('sqlserver', 'BEGIN TRAN UPDATE t SET a = 1')).toBe('begin');
    expect(transactionEffect('postgres', 'END')).toBe('commit');
    expect(transactionEffect('sqlite', 'BEGIN')).toBe('begin');
  });

  it('an error code decides before the message text', () => {
    // PostgreSQL echoing the user's value back: a failed statement, not a dead connection.
    expect(isConnectionLost(Object.assign(new Error('invalid input syntax for type integer: "Connection lost"'), { code: '22P02' }))).toBe(false);
    expect(isConnectionLost(Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }))).toBe(true);
    expect(isConnectionLost(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isConnectionLost(Object.assign(new Error('Connection lost - socket hang up'), { code: 'ESOCKET' }))).toBe(true);
    expect(isConnectionLost(Object.assign(new Error('ORA-03113: end-of-file on communication channel'), { code: 'ORA-03113', errorNum: 3113 }))).toBe(true);
    expect(isConnectionLost(Object.assign(new Error('Lock wait timeout exceeded'), { code: 'ER_LOCK_WAIT_TIMEOUT' }))).toBe(false);
    // No code: the text is all there is.
    expect(isConnectionLost(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isConnectionLost('Connection terminated unexpectedly')).toBe(true);
  });

  it('a statement whose error only mentions a lost connection keeps the session and its transaction', async () => {
    await tab('postgres', 'tab-1', 'BEGIN');
    state.failures.push({ match: /::int/, error: 'invalid input syntax for type integer: "Connection lost"', code: '22P02' });
    const failed = await tab('postgres', 'tab-1', "SELECT 'Connection lost'::int");
    expect(failed.body.results[0].ok).toBe(false);
    expect(failed.body.session.lost).toBeUndefined();
    expect(registry.size()).toBe(1);
  });
});

/** Review 2026-12-13: One transaction's refusal said SET autocommit = 0 "would commit the statements before it". */
describe('One transaction refusal wording', () => {
  it('SET autocommit = 0: says what it does, not that it commits the statements before it', () => {
    const refusal = oneTransactionRefusal('mysql', ['UPDATE t SET a = 1', 'SET autocommit = 0'])!;
    expect(refusal).toMatch(/SET autocommit = 0 commits nothing/);
    expect(refusal).not.toMatch(/would commit the statements before it/);
    expect(refusal).toMatch(/statement 2 \(SET\)/);
  });

  it('DDL on MySQL still names the commit it causes', () => {
    expect(oneTransactionRefusal('mysql', ['UPDATE t SET a = 1', 'CREATE TABLE x (id int)'])).toMatch(
      /statement 2 \(CREATE\) would commit the statements before it/,
    );
  });
});

describe('a read-only caller runs in a read-only session (security audit 2026-12, P1)', () => {
  async function postAs(permissions: Permission[], dialect: string, body: Record<string, unknown>) {
    const handler = routeHandler(routes(dialect), 'POST', '/sql/execute');
    const { reply, sent } = fakeReply();
    await handler(
      { body: { connectionId: 'demo_a', ...body }, userId: 'u1', appRole: 'member', permissions: new Set(permissions) } as never,
      reply as never,
    );
    return sent;
  }

  it('a Viewer tab reads on the pool inside a read-only session, and the connection goes back read-write', async () => {
    const sent = await postAs(['editor.run'], 'postgres', { statements: ['SELECT a FROM t'], session: { id: 'tab-v' } });
    expect(sent.body.results[0]).toMatchObject({ ok: true });
    const sqls = state.log.map((e) => e.sql);
    expect(sqls[0]).toBe('SET default_transaction_read_only = on');
    expect(sqls.at(-1)).toBe('RESET default_transaction_read_only');
    expect(new Set(state.log.map((e) => e.conn)).size).toBe(1);
    expect(state.pooledInTx).toEqual([]);
  });

  it('refuses to read-only run inside a transaction the tab opened with more rights', async () => {
    await postAs(PERMISSIONS, 'postgres', { statements: ['BEGIN'], session: { id: 'tab-d' } });
    state.log.length = 0;
    const sent = await postAs(['editor.run'], 'postgres', { statements: ['SELECT a FROM t'], session: { id: 'tab-d' } });
    expect(sent.status).toBe(400);
    expect(sent.body.error).toMatch(/read-only/i);
    expect(state.log).toEqual([]);
  });
});

describe('the read-only refusal only where a read-only session is used (review nit)', () => {
  it('a SQL Server tab with an open transaction still runs a Viewer’s read: SQL Server has no read-only session', async () => {
    await post('sqlserver', { statements: ['BEGIN TRAN'], session: { id: 'tab-s' } });
    const handler = routeHandler(routes('sqlserver'), 'POST', '/sql/execute');
    const { reply, sent } = fakeReply();
    await handler(
      { body: { connectionId: 'demo_a', statements: ['SELECT a FROM t'], session: { id: 'tab-s' } }, userId: 'u1', appRole: 'member', permissions: new Set(['editor.run']) } as never,
      reply as never,
    );
    expect(sent.status).toBeUndefined();
    expect(sent.body.results[0]).toMatchObject({ ok: true });
  });
});
