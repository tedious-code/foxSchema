/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { FoxSchemaBridge } from '../../common/index.js';
import type { PipeContext, RecordBatch } from '../../registry/index.js';
import { FoxSchemaSnapshotSinkPipe, foxSchemaSnapshotConfigSchema } from './snapshot.js';

function makeContext(
  config: Record<string, unknown>,
  foxschema?: FoxSchemaBridge,
  overrides: Partial<PipeContext> = {},
): PipeContext {
  return {
    workflowRunId: 'run-snap-1',
    pipelineId: 'pipeline-1',
    pipe: {
      id: 'snap-1',
      role: 'sink',
      type: 'sink.foxschema.snapshot',
      config,
      concurrency: 1,
    },
    variables: { env: 'prod', workflowName: 'nightly-drift' },
    foxschema,
    ...overrides,
  };
}

function makeBatch(records: Record<string, unknown>[], id = 'b1'): RecordBatch {
  return { id, partitionId: '0', records };
}

describe('sink.foxschema.snapshot', () => {
  it('exposes metadata and rejects {{secrets.*}} in label or note', () => {
    const pipe = new FoxSchemaSnapshotSinkPipe();
    const meta = pipe.metadata();
    expect(meta.type).toBe('sink.foxschema.snapshot');
    expect(meta.name).toBe('Capture snapshot');
    expect(meta.category).toBe('Output/FoxSchema');
    expect(meta.role).toBe('sink');
    expect(meta.sideEffects).toBe(true);

    expect(() =>
      foxSchemaSnapshotConfigSchema.parse({
        connectionId: 'conn-1',
        label: 'snap-{{secrets.apiKey}}',
      }),
    ).toThrow(/secrets/i);

    expect(() =>
      foxSchemaSnapshotConfigSchema.parse({
        connectionId: 'conn-1',
        note: 'token={{ secrets.token }}',
      }),
    ).toThrow(/secrets/i);

    expect(() =>
      foxSchemaSnapshotConfigSchema.parse({
        connectionId: 'conn-1',
        label: 'snap-{{SECRETS.apiKey}}',
      }),
    ).toThrow(/secrets/i);
  });

  it('throws a clear error when FoxSchema host bridge is not configured', async () => {
    const pipe = new FoxSchemaSnapshotSinkPipe();
    await expect(
      pipe.write(makeBatch([{ hasDrift: true }]), makeContext({ connectionId: 'conn-1' })),
    ).rejects.toThrow(/host bridge/i);
  });

  it('interpolates safe templates and deduplicates to at most 1 snapshot per workflow run', async () => {
    const captureSnapshot = vi.fn<FoxSchemaBridge['captureSnapshot']>(async (input) => ({
      snapshotId: 'ver-101',
      label: input.label,
      connectionId: input.connectionId,
      capturedAt: '2026-06-01T12:00:00.000Z',
    }));
    const bridge: FoxSchemaBridge = {
      compareSchemas: vi.fn(),
      askAi: vi.fn(),
      captureSnapshot,
    };

    const pipe = new FoxSchemaSnapshotSinkPipe();
    const config = {
      connectionId: 'conn-1',
      label: '{{vars.env}}-{{workflow.name}}-{{run.id}}',
      note: 'Captured by {{workflow.name}}',
    };

    const first = await pipe.write(makeBatch([{ id: 1 }], 'b1'), makeContext(config, bridge));
    const second = await pipe.write(makeBatch([{ id: 2 }], 'b2'), makeContext(config, bridge));

    expect(captureSnapshot).toHaveBeenCalledTimes(1);
    expect(captureSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'conn-1',
        label: 'prod-nightly-drift-run-snap-1',
        note: 'Captured by nightly-drift',
      }),
    );

    expect(first.records).toEqual([
      {
        snapshotId: 'ver-101',
        label: 'prod-nightly-drift-run-snap-1',
        connectionId: 'conn-1',
        capturedAt: '2026-06-01T12:00:00.000Z',
        skipped: false,
      },
    ]);
    expect(second.records).toEqual([
      {
        snapshotId: 'ver-101',
        label: 'prod-nightly-drift-run-snap-1',
        connectionId: 'conn-1',
        capturedAt: '2026-06-01T12:00:00.000Z',
        skipped: true,
      },
    ]);

    // After finishRun, a subsequent run can capture again.
    pipe.finishRun('run-snap-1');
    const afterCleanup = await pipe.write(makeBatch([{ id: 3 }], 'b3'), makeContext(config, bridge));
    expect(captureSnapshot).toHaveBeenCalledTimes(2);
    expect(afterCleanup.records[0]!.skipped).toBe(false);
  });

  it('skips capture when onlyWhenInputNonEmpty is true and 0 records arrive', async () => {
    const captureSnapshot = vi.fn<FoxSchemaBridge['captureSnapshot']>();
    const bridge: FoxSchemaBridge = {
      compareSchemas: vi.fn(),
      askAi: vi.fn(),
      captureSnapshot,
    };

    const pipe = new FoxSchemaSnapshotSinkPipe();
    const out = await pipe.write(
      makeBatch([]),
      makeContext({ connectionId: 'conn-1', onlyWhenInputNonEmpty: true }, bridge),
    );
    expect(captureSnapshot).not.toHaveBeenCalled();
    expect(out.records).toEqual([
      {
        snapshotId: null,
        label: null,
        connectionId: 'conn-1',
        capturedAt: null,
        skipped: true,
      },
    ]);
  });
});
