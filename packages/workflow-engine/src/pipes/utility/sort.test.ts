/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { PipeDef, PipelineDef } from '../../common/index.js';
import {
  PipeRegistry,
  type PipeContext,
  type RecordBatch,
  type SinkPipe,
  type SourcePipe,
} from '../../registry/index.js';
import { PipelineExecutor } from '../../runtime/executor.js';
import { SortPipe, sortConfigSchema, sortRecords } from './sort.js';

function contextFor(config: unknown): PipeContext {
  return {
    workflowRunId: 'run-1',
    pipelineId: 'main',
    pipe: { id: 'sort-step', type: 'transform.sort', role: 'transform', config },
  } as never;
}

function batch(records: Record<string, unknown>[], id = 'b1'): RecordBatch {
  return { id, partitionId: '0', records };
}

class BatchedSource implements SourcePipe {
  readonly type = 'test.rows';
  readonly role = 'source';
  constructor(
    private readonly rows: Record<string, unknown>[],
    private readonly size: number,
  ) {}
  async *read(context: PipeContext): AsyncIterable<RecordBatch> {
    for (let offset = 0; offset < this.rows.length; offset += this.size) {
      yield {
        id: `${context.pipe.id}:0:${offset}`,
        partitionId: '0',
        records: this.rows.slice(offset, offset + this.size),
      };
    }
  }
}

class CollectingSink implements SinkPipe {
  readonly type = 'test.sink';
  readonly role = 'sink';
  readonly records: Record<string, unknown>[] = [];
  async write(b: RecordBatch): Promise<void> {
    this.records.push(...b.records);
  }
}

describe('SortPipe (transform.sort)', () => {
  const pipe = new SortPipe();

  it('exposes expected metadata and configSchema', () => {
    const meta = pipe.metadata();
    expect(meta.type).toBe('transform.sort');
    expect(meta.name).toBe('Sort & Top-N');
    expect(meta.category).toBe('Transform');
    expect(meta.family).toBe('logic');
    expect(meta.role).toBe('transform');
    expect(meta.inputs).toEqual([{ name: 'in', type: 'records' }]);
    expect(meta.outputs).toEqual([{ name: 'out', type: 'records' }]);
    expect(meta.configSchema).toEqual(expect.objectContaining({ type: 'object' }));
  });

  it('sorts by multiple keys with direction, nulls placement, and stable tie-breaking', async () => {
    const records = [
      { id: 1, group: 'B', score: 10 },
      { id: 2, group: 'A', score: null },
      { id: 3, group: 'A', score: 20 },
      { id: 4, group: 'A', score: 20 },
      { id: 5, group: 'A', score: 5 },
      { id: 6, group: 'B', score: 30 },
    ];

    const out = await pipe.transform(
      batch(records),
      contextFor({
        keys: [
          { field: 'group', direction: 'asc' },
          { field: 'score', direction: 'desc', nulls: 'last' },
        ],
      }),
    );

    expect(out.records.map((r) => r.id)).toEqual([3, 4, 5, 2, 6, 1]);

    const nullsFirst = await pipe.transform(
      batch(records),
      contextFor({
        keys: [
          { field: 'group', direction: 'asc' },
          { field: 'score', direction: 'desc', nulls: 'first' },
        ],
      }),
    );
    expect(nullsFirst.records.map((r) => r.id)).toEqual([2, 3, 4, 5, 6, 1]);
  });

  it('handles numbers with NaN, booleans, Dates, and caseInsensitive strings deterministically', () => {
    const cfg = sortConfigSchema.parse({
      keys: [{ field: 'v', direction: 'asc' }],
    });

    expect(
      sortRecords([{ v: 10 }, { v: Number.NaN }, { v: -2 }, { v: 3 }], cfg).map((r) => r.v),
    ).toEqual([-2, 3, 10, Number.NaN]);

    expect(
      sortRecords([{ v: true }, { v: false }, { v: true }], cfg).map((r) => r.v),
    ).toEqual([false, true, true]);

    const d1 = new Date('2025-01-01T00:00:00Z');
    const d2 = new Date('2026-06-01T00:00:00Z');
    expect(sortRecords([{ v: d2 }, { v: d1 }], cfg).map((r) => r.v)).toEqual([d1, d2]);

    const ciCfg = sortConfigSchema.parse({
      keys: [{ field: 'name', direction: 'asc' }],
      caseInsensitive: true,
    });
    expect(
      sortRecords(
        [
          { id: 1, name: 'banana' },
          { id: 2, name: 'Apple' },
          { id: 3, name: 'apple' },
        ],
        ciCfg,
      ).map((r) => r.id),
    ).toEqual([2, 3, 1]);
  });

  it('maintains strict weak ordering across mixed types regardless of input permutation and handles circular objects safely', () => {
    const cfg = sortConfigSchema.parse({
      keys: [{ field: 'v', direction: 'asc' }],
    });

    // Previously `{ v: 10 }, { v: '2' }, { v: 3 }` formed a cycle (10 < '2' < 3 < 10).
    // With deterministic type ranks (number/bigint < string), all 6 permutations yield [3, 10, '2'].
    const permutations = [
      [{ v: 10 }, { v: '2' }, { v: 3 }],
      [{ v: 10 }, { v: 3 }, { v: '2' }],
      [{ v: '2' }, { v: 10 }, { v: 3 }],
      [{ v: '2' }, { v: 3 }, { v: 10 }],
      [{ v: 3 }, { v: 10 }, { v: '2' }],
      [{ v: 3 }, { v: '2' }, { v: 10 }],
    ];
    for (const input of permutations) {
      expect(sortRecords(input, cfg).map((r) => r.v)).toEqual([3, 10, '2']);
    }

    // Number vs BigInt mixed comparison (including fractional numbers and NaN)
    const numBig = [
      { v: Number.NaN },
      { v: 3n },
      { v: 2.5 },
      { v: 2n },
      { v: 9007199254740993n },
      { v: 9007199254740992 },
    ];
    expect(sortRecords(numBig, cfg).map((r) => r.v)).toEqual([
      2n,
      2.5,
      3n,
      9007199254740992,
      9007199254740993n,
      Number.NaN,
    ]);

    // Circular objects and objects containing BigInt do not throw
    const circularA: Record<string, unknown> = { name: 'a' };
    circularA.self = circularA;
    const circularB: Record<string, unknown> = { name: 'b', big: 42n };
    circularB.self = circularB;
    expect(() => sortRecords([{ v: circularA }, { v: circularB }], cfg)).not.toThrow();
  });

  it('supports nested paths and blocks prototype-chain traversal', async () => {
    const out = await pipe.transform(
      batch([
        { id: 1, meta: { rank: 3 } },
        { id: 2, meta: { rank: 1 } },
        { id: 3, meta: { rank: 2 } },
      ]),
      contextFor({ keys: [{ field: 'meta.rank', direction: 'asc' }] }),
    );
    expect(out.records.map((r) => r.id)).toEqual([2, 3, 1]);

    // Prototype keys resolve to undefined so original stable order is preserved
    const protoOut = await pipe.transform(
      batch([{ id: 1 }, { id: 2 }]),
      contextFor({ keys: [{ field: '__proto__.toString', direction: 'desc' }] }),
    );
    expect(protoOut.records.map((r) => r.id)).toEqual([1, 2]);
  });

  it('sorts globally across multiple batches via TransformSession and applies offset/limit', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      score: ((i * 7) % 25) + 1,
    }));
    const sink = new CollectingSink();
    const registry = new PipeRegistry([new BatchedSource(rows, 4), new SortPipe(), sink]);

    const definition = {
      id: 'p',
      pipes: [
        { id: 'src', type: 'test.rows', role: 'source', config: {} },
        {
          id: 'sort',
          type: 'transform.sort',
          role: 'transform',
          concurrency: 1,
          config: {
            keys: [{ field: 'score', direction: 'desc' }],
            offset: 2,
            limit: 5,
          },
        } as PipeDef,
        { id: 'out', type: 'test.sink', role: 'sink', config: {} },
      ],
      edges: [
        { from: 'src', to: 'sort' },
        { from: 'sort', to: 'out' },
      ],
    } as PipelineDef;

    await new PipelineExecutor({ registry }).execute(definition, { workflowRunId: 'r1' });
    expect(sink.records.map((r) => r.score)).toEqual([23, 22, 21, 20, 19]);
  });

  it('fails cleanly when input exceeds maxRecords across batches', async () => {
    const session = pipe.session(
      contextFor({ keys: [{ field: 'id' }], maxRecords: 3 }),
    );
    await session.push(batch([{ id: 1 }, { id: 2 }], 'b1'));
    await expect(
      session.push(batch([{ id: 3 }, { id: 4 }], 'b2')),
    ).rejects.toThrow(/exceeded maxRecords limit \(3\)/);
  });

  it('handles empty input and rejects invalid configs', async () => {
    const empty = await pipe.transform(
      batch([]),
      contextFor({ keys: [{ field: 'id' }] }),
    );
    expect(empty.records).toEqual([]);

    expect(() => pipe.validateConfig({ keys: [] })).toThrow();
    expect(() =>
      pipe.validateConfig({
        keys: Array.from({ length: 11 }, (_, i) => ({ field: `k${i}` })),
      }),
    ).toThrow();
    expect(() =>
      pipe.validateConfig({ keys: [{ field: 'id' }], limit: 0 }),
    ).toThrow();
  });
});
