/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { scopeFoxSchemaBridgeToPipe, type FoxSchemaBridge } from '../../index.js';
import type { PipeContext, RecordBatch } from '../../registry/index.js';
import { FoxSchemaAskAiPipe } from './ask-ai.js';

const batch = (records: Record<string, unknown>[], id = 'b1'): RecordBatch => ({ id, partitionId: '0', records });
const setUp = (config: Record<string, unknown> = {}) => {
  const askAi = vi.fn<FoxSchemaBridge['askAi']>(async ({ records, total }) => ({ answer: 'Fine.', model: 'M', recordsSent: records.length, recordsTotal: total }));
  const bridge: FoxSchemaBridge = { compareSchemas: vi.fn(), captureSnapshot: vi.fn(), askAi };
  const pipe = { id: 'ai', role: 'transform' as const, type: 'transform.foxschema.ai', concurrency: 1, config: { connectionId: 'c1', instruction: 'Sum up {{vars.day}} of {{workflow.name}}', ...config } };
  const context = {
    workflowRunId: 'run-1',
    pipelineRunId: 'p-run',
    pipelineId: 'p',
    signal: new AbortController().signal,
    pipe,
    variables: { day: 'Monday', workflowName: 'nightly' },
    foxschema: scopeFoxSchemaBridgeToPipe(bridge, pipe),
  } as unknown as PipeContext;
  return { askAi, context, bridge, pipe };
};

describe('transform.foxschema.ai', () => {
  it('asks once for the whole input, with the first records and their total', async () => {
    const { askAi, context } = setUp({ maxRecords: 3, model: 'claude-sonnet-5-6' });
    const session = new FoxSchemaAskAiPipe().session(context);
    await session.push(batch([{ n: 1n }, { n: 2 }]));
    await session.push(batch([{ n: 3 }, { n: 4 }, { n: 5 }], 'b2'));
    const out = (await session.end()) as RecordBatch;
    expect(askAi).toHaveBeenCalledTimes(1);
    expect(askAi.mock.calls[0]![0]).toMatchObject({ instruction: 'Sum up Monday of nightly', records: [{ n: '1' }, { n: 2 }, { n: 3 }], total: 5, model: 'claude-sonnet-5-6' });
    expect(out.records).toEqual([{ answer: 'Fine.', model: 'M', recordsSent: 3, recordsTotal: 5 }]);
  });

  it('omits model when using workspace default and accepts legacy saved mode config', async () => {
    const { askAi, context } = setUp({ mode: 'save' });
    const session = new FoxSchemaAskAiPipe().session(context);
    await session.push(batch([{ n: 1 }]));
    await session.end();
    expect(askAi).toHaveBeenCalledTimes(1);
    expect(askAi.mock.calls[0]![0]).not.toHaveProperty('model');
  });

  it('asks nothing, and costs nothing, without records', async () => {
    const { askAi, context } = setUp();
    expect((await new FoxSchemaAskAiPipe().transform(batch([]), context)).records).toEqual([]);
    expect(askAi).not.toHaveBeenCalled();
  });

  it('takes no secret in its instruction, and is skipped by a dry run', () => {
    const pipe = new FoxSchemaAskAiPipe();
    expect(() => pipe.validateConfig({ connectionId: 'c', instruction: 'Use {{ secrets.KEY }}' })).toThrow(/secrets/);
    expect(() => pipe.validateConfig({ connectionId: 'c', instruction: 'x', maxRecords: 51 })).toThrow();
    expect(pipe.metadata().sideEffects).toBe(true);
  });

  it('may ask only about the connection it names', async () => {
    const { bridge, pipe, askAi } = setUp();
    const question = { instruction: 'x', records: [{}], total: 1 };
    await expect(scopeFoxSchemaBridgeToPipe(bridge, pipe).askAi({ connectionId: 'c2', ...question })).rejects.toThrow(/may not read/);
    expect(askAi).not.toHaveBeenCalled();
  });
});
