/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { CredentialStore } from '../../common/index.js';
import type { PipeContext, RecordBatch } from '../../registry/index.js';
import { REJECTS_PORT } from '../../sdk/index.js';
import {
  SqlLookupTransformPipe,
  assertReadOnlyLookupSql,
  parseLookupSqlTemplate,
} from './lookup.js';
import { SqlSourcePipe, type SqlConnection, type SqlRunner, type SqlSession } from './sql.js';

class RecordingSession implements SqlSession {
  readonly queries: Array<{ sql: string; params: unknown[] }> = [];
  closed = false;

  constructor(
    private readonly answer: (
      sql: string,
      params: readonly unknown[],
    ) => Record<string, unknown>[] | Promise<Record<string, unknown>[]> = () => [],
  ) {}

  async query(sql: string, params: readonly unknown[]): Promise<Record<string, unknown>[]> {
    this.queries.push({ sql, params: [...params] });
    return await this.answer(sql, params);
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function makeRunner(session: RecordingSession) {
  const opened: Array<{ connection: SqlConnection; dedicated: boolean }> = [];
  const open: SqlRunner = async (connection, { dedicated }) => {
    opened.push({ connection, dedicated });
    return session;
  };
  return { open, opened };
}

const savedConnection = (dialect: string) => ({
  dialect,
  schema: 'app',
  option: { host: 'db.example.internal', password: 'pw' },
});

function makeContext(
  config: Record<string, unknown>,
  secrets: Record<string, Record<string, unknown>> = { 'conn-1': savedConnection('postgres') },
  extra: Partial<PipeContext> = {},
  pipeOverrides: Partial<PipeContext['pipe']> = {},
): PipeContext {
  const credentials = {
    revealSecret: async (id: string) => secrets[id],
  } as unknown as CredentialStore;
  return {
    workflowRunId: 'run-1',
    pipelineId: 'pipeline-1',
    pipe: {
      id: 'lookup',
      type: 'transform.db.lookup',
      role: 'transform',
      config,
      concurrency: 1,
      ...pipeOverrides,
    },
    credentials,
    ...extra,
  };
}

const batchOf = (records: Record<string, unknown>[]): RecordBatch => ({
  id: 'batch-1',
  partitionId: '0',
  records,
  cursor: { offset: 10 },
});

describe('parseLookupSqlTemplate', () => {
  it('parses :param and {{path}} while ignoring casts, quotes, and comments', () => {
    const sql = [
      "SELECT name, created_at::text, 'literal:ignored' AS tag, \"col:id\"",
      'FROM users -- :commented_param',
      '/* :block_comment */',
      'WHERE id = :user_id AND tenant = {{vars.tenant}} AND note = $$:dollar_ignored$$',
    ].join('\n');

    const parsed = parseLookupSqlTemplate(sql);
    expect(parsed.tokens).toEqual([
      { kind: 'named', name: 'user_id' },
      { kind: 'mustache', name: 'vars.tenant' },
    ]);
    expect(parsed.strings).toHaveLength(3);
    expect(parsed.strings[0]).toContain('created_at::text');
    expect(parsed.strings[0]).toContain("'literal:ignored'");
    expect(parsed.strings[0]).toContain('-- :commented_param');
    expect(parsed.strings[0]).toContain('/* :block_comment */');
    expect(parsed.strings[2]).toContain('$$:dollar_ignored$$');
  });
});

describe('assertReadOnlyLookupSql', () => {
  it('accepts single read-only SELECT and WITH CTE queries', () => {
    expect(assertReadOnlyLookupSql('SELECT id, name FROM users WHERE id = :id;')).toBe(
      'SELECT id, name FROM users WHERE id = :id',
    );
    expect(
      assertReadOnlyLookupSql(
        'WITH active AS (SELECT id, name FROM users WHERE active = true) SELECT * FROM active WHERE id = :id',
      ),
    ).toContain('WITH active');
  });

  it.each([
    ['DELETE FROM users WHERE id = :id', 'delete'],
    ['UPDATE users SET name = :name WHERE id = :id', 'update'],
    ['INSERT INTO users (name) VALUES (:name)', 'insert'],
    ['DROP TABLE users', 'drop'],
    ['SELECT * INTO backup_users FROM users', 'select into'],
    ['WITH d AS (DELETE FROM users RETURNING id) SELECT id FROM d', 'modifying CTE'],
    ['SELECT 1; DROP TABLE users', 'multi-statement'],
    ['   ', 'empty'],
  ])('rejects non-read-only or multi-statement SQL (%s — %s)', (sql) => {
    expect(() => assertReadOnlyLookupSql(sql, 'postgres')).toThrow(/SQL lookup/);
  });
});

describe('transform.db.lookup', () => {
  it('merges first matched row onto a shallow copy in single mode by default', async () => {
    const session = new RecordingSession((_sql, params) => {
      if (params[0] === 1) return [{ full_name: 'Ada Lovelace', tier: 'gold' }, { full_name: 'Extra' }];
      return [{ full_name: 'Grace Hopper', tier: 'platinum' }];
    });
    const { open, opened } = makeRunner(session);
    const pipe = new SqlLookupTransformPipe(open);

    const inputRecords = [{ user_id: 1, order: 'A' }, { user_id: 2, order: 'B' }];
    const ports = await pipe.transform(
      batchOf(inputRecords),
      makeContext({
        connectionId: 'conn-1',
        sql: 'SELECT full_name, tier FROM users WHERE id = :user_id',
      }),
    );

    expect(ports.get('out')?.records).toEqual([
      { user_id: 1, order: 'A', full_name: 'Ada Lovelace', tier: 'gold' },
      { user_id: 2, order: 'B', full_name: 'Grace Hopper', tier: 'platinum' },
    ]);
    expect(ports.has(REJECTS_PORT)).toBe(false);
    // Input objects are never mutated.
    expect(inputRecords[0]).toEqual({ user_id: 1, order: 'A' });
    expect(opened[0]!.dedicated).toBe(false);
    expect(session.closed).toBe(true);
    expect(session.queries[0]).toEqual({
      sql: 'SELECT full_name, tier FROM users WHERE id = $1',
      params: [1],
    });
  });

  it('assigns matched row under targetField in single mode', async () => {
    const session = new RecordingSession(() => [{ email: 'ada@example.com', tier: 'gold' }]);
    const { open } = makeRunner(session);
    const pipe = new SqlLookupTransformPipe(open);

    const ports = await pipe.transform(
      batchOf([{ customer: { id: 42 } }]),
      makeContext({
        connectionId: 'conn-1',
        sql: 'SELECT email, tier FROM customers WHERE id = :cid',
        params: { cid: 'customer.id' },
        targetField: 'customerInfo',
      }),
    );

    expect(ports.get('out')?.records).toEqual([
      {
        customer: { id: 42 },
        customerInfo: { email: 'ada@example.com', tier: 'gold' },
      },
    ]);
    expect(session.queries[0]?.params).toEqual([42]);
  });

  it('attaches an array capped by maxMatches in multi mode', async () => {
    const manyRows = Array.from({ length: 10 }, (_, idx) => ({ tag: `t${idx}` }));
    const session = new RecordingSession(() => manyRows);
    const { open } = makeRunner(session);
    const pipe = new SqlLookupTransformPipe(open);

    const ports = await pipe.transform(
      batchOf([{ id: 7 }]),
      makeContext({
        connectionId: 'conn-1',
        sql: 'SELECT tag FROM tags WHERE item_id = :id',
        mode: 'multi',
        maxMatches: 3,
        targetField: 'tags',
      }),
    );

    expect(ports.get('out')?.records).toEqual([
      { id: 7, tags: [{ tag: 't0' }, { tag: 't1' }, { tag: 't2' }] },
    ]);
  });

  it('supports onMiss policies: pass, drop, and reject', async () => {
    const answer = (_sql: string, params: readonly unknown[]) =>
      params[0] === 1 ? [{ name: 'Found' }] : [];

    // pass (default)
    {
      const session = new RecordingSession(answer);
      const pipe = new SqlLookupTransformPipe(makeRunner(session).open);
      const ports = await pipe.transform(
        batchOf([{ id: 1 }, { id: 99 }]),
        makeContext({ connectionId: 'conn-1', sql: 'SELECT name FROM users WHERE id = :id', onMiss: 'pass' }),
      );
      expect(ports.get('out')?.records).toEqual([{ id: 1, name: 'Found' }, { id: 99 }]);
      expect(ports.has(REJECTS_PORT)).toBe(false);
    }

    // drop
    {
      const session = new RecordingSession(answer);
      const pipe = new SqlLookupTransformPipe(makeRunner(session).open);
      const ports = await pipe.transform(
        batchOf([{ id: 1 }, { id: 99 }]),
        makeContext({ connectionId: 'conn-1', sql: 'SELECT name FROM users WHERE id = :id', onMiss: 'drop' }),
      );
      expect(ports.get('out')?.records).toEqual([{ id: 1, name: 'Found' }]);
      expect(ports.has(REJECTS_PORT)).toBe(false);
    }

    // reject
    {
      const session = new RecordingSession(answer);
      const pipe = new SqlLookupTransformPipe(makeRunner(session).open);
      const ports = await pipe.transform(
        batchOf([{ id: 1 }, { id: 99 }]),
        makeContext({ connectionId: 'conn-1', sql: 'SELECT name FROM users WHERE id = :id', onMiss: 'reject' }),
      );
      expect(ports.get('out')?.records).toEqual([{ id: 1, name: 'Found' }]);
      const rejects = ports.get(REJECTS_PORT);
      expect(rejects?.id).toBe('batch-1:rejects');
      expect(rejects?.cursor).toBeUndefined();
      expect(rejects?.records).toEqual([
        { id: 99, _error: 'SQL lookup returned no matching rows' },
      ]);
    }
  });

  it('caches repeated parameter lookups within a run and enforces bounded LRU eviction', async () => {
    const session = new RecordingSession((_sql, params) => [{ label: `row-${String(params[0])}` }]);
    const { open } = makeRunner(session);
    const pipe = new SqlLookupTransformPipe(open);

    const ctx = makeContext({
      connectionId: 'conn-1',
      sql: 'SELECT label FROM items WHERE id = :id',
      cache: true,
      cacheMaxEntries: 2,
    });

    // Access sequence: 1 (miss), 2 (miss), 1 (hit -> refreshes 1), 3 (miss -> evicts 2),
    // 1 (hit), 2 (miss because evicted), '1' (miss because string !== number).
    const ports = await pipe.transform(
      batchOf([{ id: 1 }, { id: 2 }, { id: 1 }, { id: 3 }, { id: 1 }, { id: 2 }, { id: '1' }]),
      ctx,
    );

    expect(ports.get('out')?.records.map((r) => r.label)).toEqual([
      'row-1',
      'row-2',
      'row-1',
      'row-3',
      'row-1',
      'row-2',
      'row-1',
    ]);
    expect(session.queries.map((q) => q.params[0])).toEqual([1, 2, 3, 2, '1']);

    // finishRun clears the cache so the next run hits the DB again.
    await pipe.finishRun('run-1');
    await pipe.transform(batchOf([{ id: 2 }]), ctx);
    expect(session.queries.map((q) => q.params[0])).toEqual([1, 2, 3, 2, '1', 2]);
  });

  it('bypasses cache when cache is false', async () => {
    const session = new RecordingSession(() => [{ name: 'A' }]);
    const pipe = new SqlLookupTransformPipe(makeRunner(session).open);

    await pipe.transform(
      batchOf([{ id: 1 }, { id: 1 }]),
      makeContext({
        connectionId: 'conn-1',
        sql: 'SELECT name FROM users WHERE id = :id',
        cache: false,
      }),
    );

    expect(session.queries).toHaveLength(2);
  });

  it('binds injection payloads strictly as SQL parameters across dialects', async () => {
    const session = new RecordingSession(() => [{ name: 'Safe' }]);
    const pipe = new SqlLookupTransformPipe(makeRunner(session).open);
    const malicious = "1' OR '1'='1'; DROP TABLE users; --";

    await pipe.transform(
      batchOf([{ id: malicious }]),
      makeContext(
        {
          connectionId: 'conn-mssql',
          sql: 'SELECT name FROM users WHERE id = {{record.id}} AND tenant = {{vars.tenant}}',
        },
        { 'conn-mssql': savedConnection('sqlserver') },
        { variables: { tenant: 'acme' } },
      ),
    );

    expect(session.queries).toEqual([
      {
        sql: 'SELECT name FROM users WHERE id = @p0 AND tenant = @p1',
        params: [malicious, 'acme'],
      },
    ]);
  });

  it('blocks prototype pollution from returned columns and unsafe targetField names', async () => {
    const maliciousRow = JSON.parse(
      '{"safe":"ok","__proto__":{"polluted":true},"constructor":"bad","prototype":"bad"}',
    ) as Record<string, unknown>;
    const session = new RecordingSession(() => [maliciousRow]);
    const pipe = new SqlLookupTransformPipe(makeRunner(session).open);

    const ports = await pipe.transform(
      batchOf([{ id: 1 }]),
      makeContext({
        connectionId: 'conn-1',
        sql: 'SELECT * FROM untrusted WHERE id = :id',
      }),
    );

    const out = ports.get('out')?.records[0]!;
    expect(out.safe).toBe('ok');
    expect(Object.hasOwn(out, '__proto__')).toBe(false);
    expect(Object.hasOwn(out, 'constructor')).toBe(false);
    expect(Object.hasOwn(out, 'prototype')).toBe(false);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

    // Unsafe targetField rejected at config validation time.
    expect(() =>
      pipe.validateConfig({
        connectionId: 'conn-1',
        sql: 'SELECT 1',
        targetField: '__proto__',
      }),
    ).toThrow(/prototype-polluting/);
    expect(() =>
      pipe.validateConfig({
        connectionId: 'conn-1',
        sql: 'SELECT 1',
        targetField: 'constructor',
      }),
    ).toThrow(/prototype-polluting/);
  });

  it('propagates DB errors and closes the session cleanly', async () => {
    const session = new RecordingSession(() => {
      throw new Error('connection reset by peer');
    });
    const pipe = new SqlLookupTransformPipe(makeRunner(session).open);

    await expect(
      pipe.transform(
        batchOf([{ id: 1 }]),
        makeContext({
          connectionId: 'conn-1',
          sql: 'SELECT name FROM users WHERE id = :id',
        }),
      ),
    ).rejects.toThrow('connection reset by peer');

    expect(session.closed).toBe(true);
  });

  it('enforces timeoutMs when a database query hangs', async () => {
    const session = new RecordingSession(
      () => new Promise(() => {
        // intentionally hangs
      }),
    );
    const pipe = new SqlLookupTransformPipe(makeRunner(session).open);

    await expect(
      pipe.transform(
        batchOf([{ id: 1 }]),
        makeContext({
          connectionId: 'conn-1',
          sql: 'SELECT name FROM users WHERE id = :id',
          timeoutMs: 100,
        }),
      ),
    ).rejects.toThrow(/timed out after 100ms/);

    expect(session.closed).toBe(true);
  });

  it('does not emit unhandledRejection when a timed-out query rejects asynchronously later', async () => {
    let rejectLate!: (error: Error) => void;
    const session = new RecordingSession(
      () =>
        new Promise((_resolve, reject) => {
          rejectLate = reject;
        }),
    );
    const pipe = new SqlLookupTransformPipe(makeRunner(session).open);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      await expect(
        pipe.transform(
          batchOf([{ id: 1 }]),
          makeContext({
            connectionId: 'conn-1',
            sql: 'SELECT name FROM users WHERE id = :id',
            timeoutMs: 100,
          }),
        ),
      ).rejects.toThrow(/timed out after 100ms/);

      expect(session.closed).toBe(true);

      // Simulate driver rejecting the in-flight query during session.close() teardown.
      rejectLate(new Error('driver closed after timeout'));
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('handles cyclic parameter values safely when building cache keys', async () => {
    const session = new RecordingSession(() => [{ matched: true }]);
    const pipe = new SqlLookupTransformPipe(makeRunner(session).open);

    const cyclicObj: Record<string, unknown> = { a: 1 };
    cyclicObj.self = cyclicObj;
    const cyclicArr: unknown[] = [1];
    cyclicArr.push(cyclicArr);

    const ports = await pipe.transform(
      batchOf([{ meta: cyclicObj }, { meta: cyclicArr }]),
      makeContext({
        connectionId: 'conn-1',
        sql: 'SELECT matched FROM items WHERE meta = :meta',
        cache: true,
      }),
    );

    expect(ports.get('out')?.records).toHaveLength(2);
    expect(ports.get('out')?.records[0]?.matched).toBe(true);
    expect(ports.get('out')?.records[1]?.matched).toBe(true);
    expect(session.queries).toHaveLength(2);
  });

  it('does not open a DB session for an empty batch', async () => {
    const session = new RecordingSession();
    const { open, opened } = makeRunner(session);
    const pipe = new SqlLookupTransformPipe(open);

    const ports = await pipe.transform(
      batchOf([]),
      makeContext({
        connectionId: 'conn-1',
        sql: 'SELECT name FROM users WHERE id = :id',
      }),
    );

    expect(ports.size).toBe(0);
    expect(opened).toHaveLength(0);
  });

  it('enriches records end-to-end against an in-memory SQLite run database', async () => {
    const runId = 'sqlite-lookup-e2e';
    const source = new SqlSourcePipe();
    const lookup = new SqlLookupTransformPipe();

    try {
      // Seed lookup table in the run's shared in-memory SQLite database.
      const seedCtx: PipeContext = {
        workflowRunId: runId,
        pipelineId: 'p',
        pipe: {
          id: 'seed',
          type: 'source.db.sql',
          role: 'source',
          config: {
            dialect: 'sqlite',
            sql: `
              CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, tier TEXT);
              INSERT INTO customers (id, name, tier) VALUES (1, 'Ada', 'gold'), (2, 'Grace', 'platinum');
              SELECT 1 AS ok;
            `,
          },
          concurrency: 1,
        },
      };
      for await (const _batch of source.read(seedCtx)) {
        // consume seed query
      }

      const lookupCtx = makeContext(
        {
          dialect: 'sqlite',
          sql: 'SELECT name, tier FROM customers WHERE id = :customer_id',
          onMiss: 'reject',
        },
        {},
        { workflowRunId: runId },
      );

      const ports = await lookup.transform(
        batchOf([{ order_id: 'o1', customer_id: 1 }, { order_id: 'o2', customer_id: 999 }]),
        lookupCtx,
      );

      expect(ports.get('out')?.records).toEqual([
        { order_id: 'o1', customer_id: 1, name: 'Ada', tier: 'gold' },
      ]);
      expect(ports.get(REJECTS_PORT)?.records).toEqual([
        { order_id: 'o2', customer_id: 999, _error: 'SQL lookup returned no matching rows' },
      ]);
    } finally {
      await lookup.finishRun(runId);
    }
  });
});
