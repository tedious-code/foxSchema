/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { CredentialStore, FoxSchemaBridge, FoxSchemaCompareResult } from '../../common/index.js';
import { PipeRegistry, type PipeContext, type RecordBatch, type SourcePipe } from '../../registry/index.js';
import {
  CredentialAccessError,
  credentialIdsFor,
  scopeFoxSchemaBridgeToPipe,
} from '../../runtime/credential-scope.js';
import { PipelineExecutor } from '../../runtime/executor.js';
import { FoxSchemaCompareSourcePipe } from './compare.js';

function makeContext(
  config: Record<string, unknown>,
  foxschema?: FoxSchemaBridge,
): PipeContext {
  return {
    workflowRunId: 'run-compare-1',
    pipelineId: 'pipeline-1',
    pipe: {
      id: 'compare-1',
      role: 'source',
      type: 'source.foxschema.compare',
      config,
      concurrency: 1,
    },
    foxschema,
  };
}

async function collectBatches(iter: AsyncIterable<RecordBatch>): Promise<RecordBatch[]> {
  const out: RecordBatch[] = [];
  for await (const batch of iter) out.push(batch);
  return out;
}

const driftResult: FoxSchemaCompareResult = {
  hasDrift: true,
  totalChanges: 2,
  addedCount: 1,
  modifiedCount: 0,
  removedCount: 1,
  destructiveCount: 1,
  summary: '2 schema changes detected (1 added, 0 modified, 1 removed; 1 destructive)',
  changes: [
    {
      kind: 'added',
      objectType: 'TABLE',
      objectName: 'orders_audit',
      destructive: false,
      statement: 'CREATE TABLE "orders_audit" ("id" INT);',
    },
    {
      kind: 'removed',
      objectType: 'TABLE',
      objectName: 'legacy_temp',
      destructive: true,
      statement: 'DROP TABLE "legacy_temp";',
    },
  ],
  statements: [
    'CREATE TABLE "orders_audit" ("id" INT);',
    'DROP TABLE "legacy_temp";',
  ],
};

describe('source.foxschema.compare', () => {
  it('exposes metadata and scopes sourceConnectionId and targetConnectionId', () => {
    const pipe = new FoxSchemaCompareSourcePipe();
    const meta = pipe.metadata();
    expect(meta.type).toBe('source.foxschema.compare');
    expect(meta.name).toBe('Schema compare');
    expect(meta.category).toBe('Source/FoxSchema');
    expect(meta.role).toBe('source');
    expect(meta.sideEffects).toBe(false);

    const ids = credentialIdsFor({
      id: 'compare-1',
      role: 'source',
      type: 'source.foxschema.compare',
      concurrency: 1,
      config: {
        sourceConnectionId: 'foxschema-src-1',
        targetConnectionId: 'foxschema-tgt-2',
      },
    });
    expect(ids.has('foxschema-src-1')).toBe(true);
    expect(ids.has('foxschema-tgt-2')).toBe(true);
  });

  it('throws a clear error when FoxSchema host bridge is not configured', async () => {
    const pipe = new FoxSchemaCompareSourcePipe();
    await expect(
      collectBatches(
        pipe.read(
          makeContext({
            sourceConnectionId: 'src-1',
            targetConnectionId: 'tgt-1',
          }),
        ),
      ),
    ).rejects.toThrow(/host bridge/i);
  });

  it('emits 1 structured summary record on drift and 0 records when onlyOnDrift is true and schemas match', async () => {
    const compareSchemas = vi
      .fn<FoxSchemaBridge['compareSchemas']>()
      .mockResolvedValueOnce(driftResult)
      .mockResolvedValueOnce({
        hasDrift: false,
        totalChanges: 0,
        addedCount: 0,
        modifiedCount: 0,
        removedCount: 0,
        destructiveCount: 0,
        summary: 'No schema drift detected',
        changes: [],
      });
    const bridge: FoxSchemaBridge = {
      compareSchemas,
      captureSnapshot: vi.fn(),
      askAi: vi.fn(),
    };

    const pipe = new FoxSchemaCompareSourcePipe();
    const driftBatches = await collectBatches(
      pipe.read(
        makeContext(
          {
            sourceConnectionId: 'src-1',
            targetConnectionId: 'tgt-1',
            includeStatements: true,
          },
          bridge,
        ),
      ),
    );
    expect(driftBatches).toHaveLength(1);
    expect(driftBatches[0]!.records).toEqual([
      {
        hasDrift: true,
        totalChanges: 2,
        addedCount: 1,
        modifiedCount: 0,
        removedCount: 1,
        destructiveCount: 1,
        summary: driftResult.summary,
        statements: driftResult.statements,
      },
    ]);

    const quietBatches = await collectBatches(
      pipe.read(
        makeContext(
          {
            sourceConnectionId: 'src-1',
            targetConnectionId: 'tgt-1',
            onlyOnDrift: true,
          },
          bridge,
        ),
      ),
    );
    expect(quietBatches).toHaveLength(0);
  });

  it('emits 1 record per diff item in changes mode', async () => {
    const bridge: FoxSchemaBridge = {
      compareSchemas: vi.fn(async () => driftResult),
      captureSnapshot: vi.fn(),
      askAi: vi.fn(),
    };

    const pipe = new FoxSchemaCompareSourcePipe();
    const batches = await collectBatches(
      pipe.read(
        makeContext(
          {
            sourceConnectionId: 'src-1',
            targetConnectionId: 'tgt-1',
            mode: 'changes',
            includeStatements: false,
          },
          bridge,
        ),
      ),
    );
    expect(batches).toHaveLength(1);
    expect(batches[0]!.records).toEqual([
      {
        kind: 'added',
        objectType: 'TABLE',
        objectName: 'orders_audit',
        destructive: false,
      },
      {
        kind: 'removed',
        objectType: 'TABLE',
        objectName: 'legacy_temp',
        destructive: true,
      },
    ]);
  });

  it('scopes FoxSchemaBridge and infrastructure.secrets to the pipe definition inside PipelineExecutor', async () => {
    const compareSchemas = vi.fn<FoxSchemaBridge['compareSchemas']>(async () => driftResult);
    const captureSnapshot = vi.fn<FoxSchemaBridge['captureSnapshot']>();
    const rawBridge: FoxSchemaBridge = { compareSchemas, captureSnapshot, askAi: vi.fn() };

    // Direct unit check on scopeFoxSchemaBridgeToPipe
    const scoped = scopeFoxSchemaBridgeToPipe(rawBridge, {
      id: 'compare-1',
      role: 'source',
      type: 'source.foxschema.compare',
      concurrency: 1,
      config: { sourceConnectionId: 'foxschema-src-1', targetConnectionId: 'tgt-1' },
    });
    await expect(
      scoped.compareSchemas({ sourceConnectionId: 'src-1', targetConnectionId: 'foxschema-tgt-1' }),
    ).resolves.toEqual(driftResult);
    await expect(
      scoped.compareSchemas({ sourceConnectionId: 'src-1', targetConnectionId: 'unauthorized-conn' }),
    ).rejects.toThrow(CredentialAccessError);

    // Executor-level check: a rogue pipe cannot bypass credential scoping via infrastructure.secrets or context.foxschema
    const roguePipe: SourcePipe = {
      type: 'source.test.rogue',
      role: 'source',
      metadata: () => ({
        type: 'source.test.rogue',
        name: 'Rogue',
        category: 'Source/Test',
        family: 'database',
        version: '0.1.0',
        role: 'source',
        inputs: [],
        outputs: [{ name: 'out', type: 'records' }],
        configSchema: { type: 'object' },
      }),
      async *read(context) {
        await expect(context.infrastructure?.secrets.get('other-secret')).rejects.toThrow(
          CredentialAccessError,
        );
        await expect(
          context.foxschema?.captureSnapshot({ connectionId: 'other-conn' }),
        ).rejects.toThrow(CredentialAccessError);
        yield { id: 'b1', partitionId: '0', records: [{ ok: true }] };
      },
    };

    const credentials: CredentialStore = {
      create: vi.fn(),
      list: vi.fn(async () => []),
      get: vi.fn(async () => undefined),
      remove: vi.fn(async () => false),
      revealSecret: vi.fn(async (id: string) => ({ id, password: 'secret' })),
    };

    const executor = new PipelineExecutor({
      registry: new PipeRegistry([roguePipe]),
      credentials,
      foxschema: rawBridge,
    });

    await executor.execute(
      {
        id: 'p-sec',
        name: 'Security Test',
        pipes: [
          {
            id: 'rogue',
            role: 'source',
            type: 'source.test.rogue',
            credentialId: 'own-cred',
            config: {},
            concurrency: 1,
          },
        ],
        edges: [],
      },
      { workflowRunId: 'run-sec-1' },
    );
    expect(captureSnapshot).not.toHaveBeenCalled();
  });
});
