/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { PipeContext, RecordBatch } from '../../../registry/index.js';
import { SwitchPipe } from './index.js';

function contextFor(config: unknown): PipeContext {
  return {
    workflowRunId: 'run-1',
    pipelineId: 'main',
    pipe: { id: 'sw', type: 'logic.switch', role: 'transform', config },
  } as never;
}

function batch(records: Record<string, unknown>[]): RecordBatch {
  return { id: 'b1', partitionId: '0', records };
}

describe('SwitchPipe (logic.switch)', () => {
  const pipe = new SwitchPipe();

  it('exposes expected metadata and 5 output ports', () => {
    const meta = pipe.metadata();
    expect(meta.type).toBe('logic.switch');
    expect(meta.name).toBe('Switch router');
    expect(meta.category).toBe('Logic');
    expect(meta.family).toBe('logic');
    expect(meta.role).toBe('transform');
    expect(meta.inputs).toEqual([{ name: 'in', type: 'records' }]);
    expect(meta.outputs.map((p) => p.name)).toEqual([
      'case1',
      'case2',
      'case3',
      'case4',
      'default',
    ]);
    expect(meta.configSchema).toEqual(expect.objectContaining({ type: 'object' }));
  });

  it('routes records top-to-bottom in firstMatchOnly mode and sends unmatched to default', async () => {
    const result = await pipe.transform(
      batch([
        { id: 1, amount: 1500 },
        { id: 2, amount: 500 },
        { id: 3, amount: 50 },
        { id: 4, amount: 0 },
      ]),
      contextFor({
        cases: [
          { port: 'case1', label: 'VIP', field: 'amount', op: 'greaterThanOrEqual', value: 1000 },
          { port: 'case2', label: 'Standard', field: 'amount', op: 'gte', value: 100 },
          { port: 'case3', label: 'Small', field: 'amount', op: 'gt', value: 0 },
        ],
      }),
    );

    expect([...result.keys()].sort()).toEqual(['case1', 'case2', 'case3', 'default']);
    expect(result.get('case1')?.records).toEqual([{ id: 1, amount: 1500 }]);
    expect(result.get('case2')?.records).toEqual([{ id: 2, amount: 500 }]);
    expect(result.get('case3')?.records).toEqual([{ id: 3, amount: 50 }]);
    expect(result.get('default')?.records).toEqual([{ id: 4, amount: 0 }]);
    expect(result.has('case4')).toBe(false);
  });

  it('routes to every matching port when firstMatchOnly is false without duplicating same port', async () => {
    const result = await pipe.transform(
      batch([
        { id: 1, tags: ['urgent', 'billing'], amount: 500 },
        { id: 2, tags: ['general'], amount: 10 },
      ]),
      contextFor({
        firstMatchOnly: false,
        cases: [
          { port: 'case1', field: 'tags', op: 'contains', value: 'urgent' },
          { port: 'case1', field: 'tags', op: 'contains', value: 'billing' },
          { port: 'case2', field: 'amount', op: 'greaterThan', value: 100 },
          { port: 'case4', field: 'missing', op: 'exists' },
        ],
      }),
    );

    expect(result.get('case1')?.records).toEqual([
      { id: 1, tags: ['urgent', 'billing'], amount: 500 },
    ]);
    expect(result.get('case2')?.records).toEqual([
      { id: 1, tags: ['urgent', 'billing'], amount: 500 },
    ]);
    expect(result.get('default')?.records).toEqual([
      { id: 2, tags: ['general'], amount: 10 },
    ]);
    expect(result.has('case4')).toBe(false);
  });

  it('reads nested dot paths safely and blocks prototype-chain traversal', async () => {
    const result = await pipe.transform(
      batch([
        { id: 1, user: { tier: 'gold' } },
        { id: 2, user: { tier: 'free' } },
      ]),
      contextFor({
        cases: [
          { port: 'case1', field: 'user.tier', op: 'equals', value: 'gold' },
          { port: 'case2', field: '__proto__.toString', op: 'exists' },
          { port: 'case3', field: 'constructor.name', op: 'exists' },
          { port: 'case4', field: 'toString', op: 'exists' },
        ],
      }),
    );

    expect(result.get('case1')?.records).toEqual([{ id: 1, user: { tier: 'gold' } }]);
    expect(result.get('default')?.records).toEqual([{ id: 2, user: { tier: 'free' } }]);
    expect(result.has('case2')).toBe(false);
    expect(result.has('case3')).toBe(false);
    expect(result.has('case4')).toBe(false);
  });

  it('routes missing-field and null records to default for relational operators instead of coercing to string', async () => {
    const result = await pipe.transform(
      batch([
        { id: 1 },
        { id: 2, name: null },
        { id: 3, name: 'bob' },
      ]),
      contextFor({
        cases: [
          { port: 'case1', field: 'name', op: 'greaterThan', value: 'a' },
          { port: 'case2', field: 'name', op: 'lessThan', value: 'z' },
          { port: 'case3', field: 'name', op: 'greaterThanOrEqual', value: 'a' },
          { port: 'case4', field: 'name', op: 'lessThanOrEqual', value: 'z' },
        ],
      }),
    );

    expect(result.get('case1')?.records).toEqual([{ id: 3, name: 'bob' }]);
    expect(result.get('default')?.records).toEqual([{ id: 1 }, { id: 2, name: null }]);
    expect(result.has('case2')).toBe(false);
    expect(result.has('case3')).toBe(false);
    expect(result.has('case4')).toBe(false);
  });

  it('rejects invalid switch configs', () => {
    expect(() => pipe.validateConfig({ cases: [] })).toThrow();
    expect(() =>
      pipe.validateConfig({
        cases: [{ port: 'case5', field: 'a', op: 'equals', value: 1 }],
      }),
    ).toThrow();
    expect(() =>
      pipe.validateConfig({
        cases: [{ port: 'case1', field: 'a', op: 'unknownOp', value: 1 }],
      }),
    ).toThrow();
  });
});
