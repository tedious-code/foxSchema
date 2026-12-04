/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Engine } from '../../engine.js';
import { ManualTriggerSourcePipe } from '../trigger/index.js';
import { getPath, parseWorkflow } from '../../common/index.js';
import { PipeRegistry, type PipeContext, type RecordBatch, type SinkPipe } from '../../registry/index.js';
import { credentialIdsFor } from '../../runtime/credential-scope.js';
import { DbPollSourcePipe, dbPollConfigSchema } from './db-poll.js';
import type { SqlConnection, SqlRunner } from './sql.js';
import { sqlTemporal } from './temporal-values.js';

function makeContext(
  config: Record<string, unknown>,
  overrides: Partial<PipeContext> = {},
): PipeContext {
  return {
    workflowRunId: 'run-1',
    pipelineId: 'pipe-line-1',
    pipe: {
      id: 'poll-1',
      role: 'source',
      type: 'source.trigger.db-poll',
      config,
      concurrency: 1,
    },
    ...overrides,
  };
}

async function collectBatches(iter: AsyncIterable<RecordBatch>): Promise<RecordBatch[]> {
  const out: RecordBatch[] = [];
  for await (const batch of iter) out.push(batch);
  return out;
}

describe('source.trigger.db-poll', () => {
  it('exposes valid metadata and rejects unsafe config', () => {
    const pipe = new DbPollSourcePipe();
    const meta = pipe.metadata();
    expect(meta.type).toBe('source.trigger.db-poll');
    expect(meta.name).toBe('DB watermark poll');
    expect(meta.category).toBe('Source/Database');
    expect(meta.role).toBe('source');
    expect(meta.sideEffects).toBe(false);

    expect(() =>
      pipe.validateConfig({
        sql: 'DELETE FROM orders WHERE id > :cursor',
        watermarkColumn: 'id',
        dialect: 'sqlite',
      }),
    ).toThrow(/read-only/i);

    expect(() =>
      pipe.validateConfig({
        sql: 'SELECT * FROM orders; DROP TABLE orders',
        watermarkColumn: 'id',
        dialect: 'sqlite',
      }),
    ).toThrow(/single/i);

    expect(() =>
      dbPollConfigSchema.parse({
        sql: 'SELECT * FROM orders WHERE id > :cursor',
        watermarkColumn: '__proto__',
      }),
    ).toThrow(/prototype/i);
  });

  it('recognizes connectionId in credentialIdsFor', () => {
    const ids = credentialIdsFor({
      id: 'poll-1',
      role: 'source',
      type: 'source.trigger.db-poll',
      concurrency: 1,
      config: {
        connectionId: 'foxschema-conn-42',
        sql: 'SELECT * FROM orders WHERE id > :cursor',
        watermarkColumn: 'id',
      },
    });
    expect(ids.has('foxschema-conn-42')).toBe(true);
  });

  it('polls incrementally using initialCursor then checkpoint watermark with parameterized SQL', async () => {
    const calls: Array<{ sql: string; params: readonly unknown[]; connection: SqlConnection }> = [];
    const allRows = [
      { id: 1, updated_at: '2026-01-01T00:00:00Z', name: 'a' },
      { id: 2, updated_at: '2026-01-02T00:00:00Z', name: 'b' },
      { id: 3, updated_at: '2026-01-03T00:00:00Z', name: 'c' },
    ];
    const runner: SqlRunner = async (connection) => ({
      query: async (sql, params) => {
        calls.push({ sql, params, connection });
        const cursor = String(params[0] ?? '');
        return allRows.filter((row) => row.updated_at > cursor);
      },
      transaction: async (work) => work(),
      close: async () => undefined,
    });

    const pipe = new DbPollSourcePipe(runner);
    const config = {
      dialect: 'postgres',
      sql: 'SELECT id, updated_at, name FROM orders WHERE updated_at > :cursor ORDER BY updated_at ASC',
      watermarkColumn: 'updated_at',
      initialCursor: '2026-01-01T00:00:00Z',
    };

    // First poll: uses initialCursor and binds it as a parameter ($1 for postgres)
    const run1 = await collectBatches(pipe.read(makeContext(config)));
    expect(run1).toHaveLength(1);
    expect(run1[0]!.records).toHaveLength(2);
    expect(run1[0]!.cursor).toEqual({ watermark: '2026-01-03T00:00:00Z' });
    expect(calls[0]!.sql).toContain('$1');
    expect(calls[0]!.sql).not.toContain('2026-01-01T00:00:00Z');
    expect(calls[0]!.params).toEqual(['2026-01-01T00:00:00Z']);

    // Second poll with checkpoint: returns 0 rows and preserves cursor (no batch emitted)
    const run2 = await collectBatches(
      pipe.read(
        makeContext(config, {
          checkpoint: {
            workflowRunId: 'run-1',
            pipelineId: 'pipe-line-1',
            pipeId: 'poll-1',
            partitionId: '0',
            cursor: run1[0]!.cursor!,
            updatedAt: '2026-01-03T00:00:01Z',
          },
        }),
      ),
    );
    expect(run2).toHaveLength(0);
    expect(calls[1]!.params).toEqual(['2026-01-03T00:00:00Z']);
  });

  it('caps emitted rows to maxRows and computes numeric watermark max', async () => {
    const runner: SqlRunner = async () => ({
      query: async () => [
        { id: 10, label: 'ten' },
        { id: 50, label: 'fifty' },
        { id: 25, label: 'twenty-five' },
        { id: 99, label: 'ninety-nine' },
      ],
      transaction: async (work) => work(),
      close: async () => undefined,
    });

    const pipe = new DbPollSourcePipe(runner);
    const batches = await collectBatches(
      pipe.read(
        makeContext({
          dialect: 'sqlite',
          sql: 'SELECT id, label FROM events WHERE id > {{cursor}}',
          watermarkColumn: 'id',
          initialCursor: 0,
          maxRows: 3,
        }),
      ),
    );

    expect(batches).toHaveLength(1);
    expect(batches[0]!.records).toHaveLength(3);
    expect(batches[0]!.cursor).toEqual({ watermark: 50 });
  });

  it('enforces timeoutMs cleanly without unhandled rejections', async () => {
    const runner: SqlRunner = async () => ({
      query: () =>
        new Promise((_resolve, reject) => {
          const t = setTimeout(() => reject(new Error('late driver error')), 500);
          t.unref?.();
        }),
      transaction: async (work) => work(),
      close: vi.fn(async () => undefined),
    });

    const pipe = new DbPollSourcePipe(runner);
    await expect(
      collectBatches(
        pipe.read(
          makeContext({
            dialect: 'sqlite',
            sql: 'SELECT * FROM slow_table WHERE id > :cursor',
            watermarkColumn: 'id',
            timeoutMs: 100,
          }),
        ),
      ),
    ).rejects.toThrow(/timed out/i);
  });

  it('compares BIGINT, integer-string, and microsecond SqlTemporal watermarks accurately and allows any dialect', async () => {
    expect(
      dbPollConfigSchema.parse({
        dialect: 'mysql',
        sql: 'SELECT id FROM events WHERE id > :cursor',
        watermarkColumn: 'id',
      }).dialect,
    ).toBe('mysql');

    // Integer strings: "10" must beat "9" (lexicographic comparison would pick "9").
    const intStrPipe = new DbPollSourcePipe(async () => ({
      query: async () => [{ id: '9' }, { id: '10' }, { id: '2' }],
      transaction: async (work) => work(),
      close: async () => undefined,
    }));
    const intStrBatches = await collectBatches(
      intStrPipe.read(
        makeContext({
          dialect: 'sqlite',
          sql: 'SELECT id FROM t WHERE id > :cursor',
          watermarkColumn: 'id',
        }),
      ),
    );
    expect(intStrBatches[0]!.cursor).toEqual({ watermark: '10' });

    // BigInt values: 10n must beat 9n and serialize as string.
    const bigIntPipe = new DbPollSourcePipe(async () => ({
      query: async () => [{ id: 9n }, { id: 10n }],
      transaction: async (work) => work(),
      close: async () => undefined,
    }));
    const bigIntBatches = await collectBatches(
      bigIntPipe.read(
        makeContext({
          dialect: 'sqlite',
          sql: 'SELECT id FROM t WHERE id > :cursor',
          watermarkColumn: 'id',
        }),
      ),
    );
    expect(bigIntBatches[0]!.cursor).toEqual({ watermark: '10' });

    // SqlTemporal: preserves microseconds instead of truncating to milliseconds.
    const t1 = sqlTemporal('2026-01-02 03:04:06.123456+00', 'timestamptz');
    const t2 = sqlTemporal('2026-01-02 03:04:06.123789+00', 'timestamptz');
    const temporalPipe = new DbPollSourcePipe(async () => ({
      query: async () => [{ ts: t1 }, { ts: t2 }],
      transaction: async (work) => work(),
      close: async () => undefined,
    }));
    const temporalBatches = await collectBatches(
      temporalPipe.read(
        makeContext({
          dialect: 'postgres',
          sql: 'SELECT ts FROM t WHERE ts > :cursor',
          watermarkColumn: 'ts',
        }),
      ),
    );
    expect(temporalBatches[0]!.cursor).toEqual({
      watermark: '2026-01-02 03:04:06.123789+00',
    });

    // Defense-in-depth: getPath blocks prototype traversal.
    expect(getPath({ a: 1 }, '__proto__')).toBeUndefined();
    expect(getPath({ a: 1 }, 'constructor.prototype')).toBeUndefined();
  });

  it('persists watermark checkpoints across runs in Engine (both standalone root and chained after manual trigger)', async () => {
    const seenCursors: unknown[] = [];
    const emitted: Record<string, unknown>[][] = [];
    const dataset = [
      { id: 1, name: 'first' },
      { id: 2, name: 'second' },
      { id: 3, name: 'third' },
    ];
    let currentDataset = dataset.slice(0, 2);

    const testRunner: SqlRunner = async () => ({
      query: async (_sql, params) => {
        const cursor = Number(params[0] ?? 0);
        seenCursors.push(cursor);
        return currentDataset.filter((row) => row.id > cursor);
      },
      transaction: async (work) => work(),
      close: async () => undefined,
    });

    const captureSink: SinkPipe = {
      type: 'sink.test.capture',
      role: 'sink',
      metadata: () => ({
        type: 'sink.test.capture',
        name: 'Capture',
        category: 'Output/Test',
        family: 'database',
        version: '0.1.0',
        role: 'sink',
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [],
        configSchema: { type: 'object' },
      }),
      async write(batch) {
        emitted.push(batch.records);
      },
    };

    const engineRegistry = new PipeRegistry([
      new ManualTriggerSourcePipe(),
      new DbPollSourcePipe(testRunner),
      captureSink,
    ]);

    const engine = new Engine({
      databasePath: ':memory:',
      encryptionKey: randomBytes(32),
      registry: engineRegistry,
    });

    try {
      const wf = parseWorkflow({
        id: 'wf-poll-chain',
        name: 'Chained Poll Workflow',
        version: 1,
        triggers: [{ id: 'trig-1', kind: 'manual', enabled: true }],
        pipelines: [
          {
            id: 'p1',
            name: 'poll pipeline',
            pipes: [
              { id: 't', role: 'source', type: 'source.trigger.manual', config: {} },
              {
                id: 'poll',
                role: 'source',
                type: 'source.trigger.db-poll',
                config: {
                  dialect: 'sqlite',
                  sql: 'SELECT id, name FROM orders WHERE id > :cursor ORDER BY id ASC',
                  watermarkColumn: 'id',
                  initialCursor: 0,
                },
              },
              { id: 'out', role: 'sink', type: 'sink.test.capture', config: {} },
            ],
            edges: [
              { from: 't', to: 'poll' },
              { from: 'poll', to: 'out' },
            ],
          },
        ],
        dependencies: [],
      });
      await engine.stores.workflows.put(wf);

      // Run 1: polls with initialCursor=0 -> gets rows 1, 2 -> saves watermark=2
      await engine.scheduler.enqueue(wf, {
        id: 'inv-1',
        workflowId: wf.id,
        triggerId: 'trig-1',
        kind: 'manual',
        acceptedAt: new Date().toISOString(),
        metadata: {},
      });
      await engine.idle();

      expect(seenCursors).toEqual([0]);
      expect(emitted).toEqual([[{ id: 1, name: 'first' }, { id: 2, name: 'second' }]]);

      // Run 2: add row 3, run again -> must resume from watermark=2 and emit ONLY row 3!
      currentDataset = dataset;
      await engine.scheduler.enqueue(wf, {
        id: 'inv-2',
        workflowId: wf.id,
        triggerId: 'trig-1',
        kind: 'manual',
        acceptedAt: new Date().toISOString(),
        metadata: {},
      });
      await engine.idle();

      expect(seenCursors).toEqual([0, 2]);
      expect(emitted).toEqual([
        [{ id: 1, name: 'first' }, { id: 2, name: 'second' }],
        [{ id: 3, name: 'third' }],
      ]);
    } finally {
      engine.close();
    }
  });
});
