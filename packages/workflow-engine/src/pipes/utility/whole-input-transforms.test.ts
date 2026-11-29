/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Aggregate, Deduplicate and Redact run the way a workflow runs them: behind a
 * source that reads in batches. Each of these produced wrong output once the
 * input spanned more than one batch (found running a 2,500-row migration with
 * the default batch size of 1,000), while every single-batch unit test passed.
 */
import { describe, expect, it } from 'vitest';
import { PipelineExecutor } from '../../runtime/executor.js';
import {
  PipeRegistry,
  type PipeContext,
  type RecordBatch,
  type SinkPipe,
  type SourcePipe,
} from '../../registry/index.js';
import type { PipeDef, PipelineDef } from '../../common/index.js';
import { AggregatePipe, DedupePipe, RedactPipe } from './transforms.js';
import { compareValues, decimalValue, toDecimal, addDecimal } from './exact-number.js';

/** Hands its rows on in batches of `size`, as the SQL query pipe does. */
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
  readonly role = 'sink';
  readonly records: Record<string, unknown>[] = [];
  constructor(readonly type: string) {}
  async write(batch: RecordBatch): Promise<void> {
    this.records.push(...batch.records);
  }
}

async function run(
  rows: Record<string, unknown>[],
  size: number,
  transform: Pick<PipeDef, 'type' | 'config'>,
  ports: string[] = ['out'],
) {
  const sinks = ports.map((port) => new CollectingSink(`test.sink.${port}`));
  const registry = new PipeRegistry([
    new BatchedSource(rows, size),
    new AggregatePipe(),
    new DedupePipe(),
    new RedactPipe(),
    ...sinks,
  ]);
  const definition = {
    id: 'p',
    pipes: [
      { id: 'src', type: 'test.rows', role: 'source', config: {} },
      { id: 'step', role: 'transform', ...transform },
      ...ports.map((port) => ({ id: `to-${port}`, type: `test.sink.${port}`, role: 'sink', config: {} })),
    ],
    edges: [
      { from: 'src', to: 'step' },
      ...ports.map((port) => ({ from: 'step', to: `to-${port}`, fromPort: port })),
    ],
  } as PipelineDef;
  await new PipelineExecutor({ registry }).execute(definition, { workflowRunId: 'r' });
  return Object.fromEntries(ports.map((port, idx) => [port, sinks[idx]!.records]));
}

const REGIONS = ['EU', 'US', 'APAC'];
const rows = Array.from({ length: 2500 }, (_, i) => ({
  id: i + 1,
  region: REGIONS[(i + 1) % 3],
  // A Postgres numeric arrives as text.
  amount: i === 0 ? '12345678901235.8023' : ((i + 1) * 1.2345).toFixed(4),
}));

describe('Aggregate over a batched input', () => {
  it('answers once per group across every batch, with exact sums and numeric max', async () => {
    const { out } = await run(rows, 1000, {
      type: 'transform.aggregate',
      config: {
        groupBy: ['region'],
        metrics: [
          { fn: 'count', as: 'n' },
          { fn: 'sum', field: 'amount', as: 'total' },
          { fn: 'max', field: 'amount', as: 'max_amount' },
          { fn: 'min', field: 'amount', as: 'min_amount' },
        ],
      },
    });
    // These are what PostgreSQL's GROUP BY returns for the same rows, in the
    // order each group was first seen.
    expect(out).toEqual([
      { region: 'US', n: 834, total: '12345680188715.6043', max_amount: '12345678901235.8023', min_amount: '4.9380' },
      { region: 'APAC', n: 833, total: 1285423.125, max_amount: '3083.7810', min_amount: '2.4690' },
      { region: 'EU', n: 833, total: 1286451.4635, max_amount: '3085.0155', min_amount: '3.7035' },
    ]);
  });

  it('gives one row for an ungrouped total, and the same answer whatever the batch size', async () => {
    const config = { metrics: [{ fn: 'count', as: 'n' }, { fn: 'avg', field: 'id', as: 'mean' }] };
    const small = await run(rows, 7, { type: 'transform.aggregate', config });
    const whole = await run(rows, 10_000, { type: 'transform.aggregate', config });
    expect(small.out).toEqual([{ n: 2500, mean: 1250.5 }]);
    expect(whole.out).toEqual(small.out);
  });

  it('still answers a lone batch passed to transform (designer preview)', async () => {
    const pipe = new AggregatePipe();
    const result = await pipe.transform(
      { id: 'b', partitionId: '0', records: [{ v: '9' }, { v: '10' }] },
      { pipe: { id: 'a', type: pipe.type, role: 'transform', config: { metrics: [{ fn: 'max', field: 'v', as: 'm' }] } } } as never,
    );
    expect(result.records).toEqual([{ m: '10' }]);
  });
});

describe('Deduplicate over a batched input', () => {
  const regions = rows.map(({ id, region }) => ({ id, region }));

  it('keeps the first of each key across batches and rejects the rest', async () => {
    const { out, rejects } = await run(regions, 1000, { type: 'transform.dedupe', config: { keys: ['region'], keep: 'first' } }, ['out', 'rejects']);
    expect(out).toEqual([{ id: 1, region: 'US' }, { id: 2, region: 'APAC' }, { id: 3, region: 'EU' }]);
    expect(rejects).toHaveLength(2497);
  });

  it('keeps the last of each key across batches, in the order keys were last seen', async () => {
    const { out, rejects } = await run(regions, 1000, { type: 'transform.dedupe', config: { keys: ['region'], keep: 'last' } }, ['out', 'rejects']);
    expect(out).toEqual([{ id: 2498, region: 'APAC' }, { id: 2499, region: 'EU' }, { id: 2500, region: 'US' }]);
    expect(rejects).toHaveLength(2497);
    expect(rejects.map((r) => r.id)).not.toContain(2500);
  });
});

describe('Redact', () => {
  const pipe = new RedactPipe();
  const redact = (record: Record<string, unknown>, fields: string[], strategy = 'mask') =>
    pipe
      .transform({ id: 'b', partitionId: '0', records: [record] }, { pipe: { id: 'r', type: pipe.type, role: 'transform', config: { fields, strategy } } } as never)
      .then((batch) => batch.records[0]);

  it('reaches nested fields by dot path, and leaves the input untouched', async () => {
    const record = { id: 1, contact: { email: 'bob@x.io', phone: '4155550100' } };
    expect(await redact(record, ['contact.email', 'contact.phone'])).toEqual({ id: 1, contact: { email: 'b***@x.io', phone: '***0100' } });
    expect(record.contact.email).toBe('bob@x.io');
    expect(await redact(record, ['contact.email'], 'drop')).toEqual({ id: 1, contact: { phone: '4155550100' } });
  });

  it('prefers a key that itself contains a dot, and skips what is missing', async () => {
    expect(await redact({ 'contact.email': 'bob@x.io', contact: { email: 'kept@x.io' } }, ['contact.email'], 'null')).toEqual({
      'contact.email': null,
      contact: { email: 'kept@x.io' },
    });
    expect(await redact({ id: 1 }, ['contact.email', 'missing'])).toEqual({ id: 1 });
  });

  it('hashes an object by its content, not as "[object Object]"', async () => {
    const a = await redact({ v: { k: 1 } }, ['v'], 'hash');
    const b = await redact({ v: { k: 2 } }, ['v'], 'hash');
    expect(a!.v).not.toEqual(b!.v);
  });
});

describe('exact numbers', () => {
  it('sums decimals exactly and hands back a number only when it is exact', () => {
    const sum = ['0.1', '0.2', 0.3].map((v) => toDecimal(v)!).reduce(addDecimal);
    expect(decimalValue(sum)).toBe(0.6);
    expect(decimalValue(toDecimal('9007199254740995')!)).toBe('9007199254740995');
    expect(decimalValue(toDecimal('-0.50')!)).toBe(-0.5);
    expect(toDecimal('1e5')).toBeUndefined();
    expect(toDecimal('abc')).toBeUndefined();
  });

  it('orders numbers numerically in any form, dates by instant, the rest as text', () => {
    expect(compareValues('997.4760', '12345678901235.8023')).toBeLessThan(0);
    expect(compareValues(10, '9')).toBeGreaterThan(0);
    expect(compareValues(new Date('2026-01-02'), new Date('2025-12-31'))).toBeGreaterThan(0);
    expect(compareValues('b', 'a')).toBeGreaterThan(0);
  });
});
