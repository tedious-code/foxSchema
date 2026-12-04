/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `sink.foxschema.snapshot` — capture a Lokee schema snapshot for a saved
 * FoxSchema connection, deduplicated to at most one capture per workflow run.
 */
import * as z from 'zod';
import type { FoxSchemaSnapshotResult } from '../../common/index.js';
import type {
  PipeContext,
  RecordBatch,
  SinkPipe,
} from '../../registry/index.js';
import {
  definePipeMetadata,
  interpolate,
  splitTemplate,
  type PipeMetadata,
} from '../../sdk/index.js';
import { templateScope } from '../pipe-context.js';

const MAX_TRACKED_RUNS = 256;

function hasForbiddenSecretTemplate(template: string | undefined): boolean {
  if (!template) return false;
  const { paths } = splitTemplate(template);
  return paths.some((path) => {
    const lower = path.toLowerCase();
    return lower === 'secrets' || lower.startsWith('secrets.');
  });
}

export const foxSchemaSnapshotConfigSchema = z
  .object({
    /** Saved FoxSchema connection id to snapshot. */
    connectionId: z.string().min(1),
    /** Optional schema override. */
    schema: z.string().min(1).optional(),
    /** Optional snapshot label; supports `{{vars.*}}`, `{{workflow.*}}`, `{{run.id}}` (never `{{secrets.*}}`). */
    label: z.string().max(120).optional(),
    /** Optional snapshot description/note; supports safe template interpolation (never `{{secrets.*}}`). */
    note: z.string().max(4000).optional(),
    /** When true, skip capturing if 0 records arrive in the batch. */
    onlyWhenInputNonEmpty: z.boolean().default(false),
  })
  .superRefine((config, ctx) => {
    if (hasForbiddenSecretTemplate(config.label)) {
      ctx.addIssue({
        code: 'custom',
        message: 'label must not reference {{secrets.*}}',
        path: ['label'],
      });
    }
    if (hasForbiddenSecretTemplate(config.note)) {
      ctx.addIssue({
        code: 'custom',
        message: 'note must not reference {{secrets.*}}',
        path: ['note'],
      });
    }
  });

export type FoxSchemaSnapshotConfig = z.infer<typeof foxSchemaSnapshotConfigSchema>;

function snapshotTemplateScope(context: PipeContext): Record<string, unknown> {
  const base = templateScope(context);
  return {
    ...base,
    run: { id: context.workflowRunId },
    workflow: {
      id: context.invocation?.workflowId ?? '',
      name:
        typeof context.variables?.workflowName === 'string'
          ? context.variables.workflowName
          : (context.invocation?.workflowId ?? ''),
    },
  };
}

export class FoxSchemaSnapshotSinkPipe implements SinkPipe {
  readonly type = 'sink.foxschema.snapshot';
  readonly role = 'sink';

  private readonly capturedRuns = new Map<string, Promise<FoxSchemaSnapshotResult>>();

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Capture snapshot',
      category: 'Output/FoxSchema',
      family: 'database',
      tags: ['foxschema', 'snapshot', 'lokee', 'history', 'schema', 'database'],
      version: '0.1.0',
      role: 'sink',
      sideEffects: true,
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: foxSchemaSnapshotConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    foxSchemaSnapshotConfigSchema.parse(config);
  }

  finishRun(workflowRunId: string): void {
    const prefix = `${workflowRunId}:`;
    for (const key of this.capturedRuns.keys()) {
      if (key.startsWith(prefix)) {
        this.capturedRuns.delete(key);
      }
    }
  }

  async write(batch: RecordBatch, context: PipeContext): Promise<RecordBatch> {
    const config = foxSchemaSnapshotConfigSchema.parse(context.pipe.config);
    const bridge = context.foxschema;
    if (!bridge) {
      throw new Error(
        'sink.foxschema.snapshot requires the FoxSchema host bridge (not configured in this runtime)',
      );
    }

    const scope = snapshotTemplateScope(context);
    const resolvedLabel = config.label !== undefined ? interpolate(config.label, scope).trim() : undefined;
    const resolvedNote = config.note !== undefined ? interpolate(config.note, scope).trim() : undefined;

    if (config.onlyWhenInputNonEmpty && batch.records.length === 0) {
      return {
        ...batch,
        records: [
          {
            snapshotId: null,
            label: resolvedLabel || null,
            connectionId: config.connectionId,
            capturedAt: null,
            skipped: true,
          },
        ],
      };
    }

    const runKey = `${context.workflowRunId}:${context.pipelineId}:${context.pipe.id}`;
    const existing = this.capturedRuns.get(runKey);
    if (existing) {
      const prior = await existing;
      return {
        ...batch,
        records: [
          {
            snapshotId: prior.snapshotId,
            label: prior.label ?? (resolvedLabel || null),
            connectionId: prior.connectionId,
            capturedAt: prior.capturedAt,
            skipped: true,
          },
        ],
      };
    }

    if (this.capturedRuns.size >= MAX_TRACKED_RUNS) {
      const oldest = this.capturedRuns.keys().next().value;
      if (oldest !== undefined) this.capturedRuns.delete(oldest);
    }

    const capturePromise = bridge.captureSnapshot({
      connectionId: config.connectionId,
      ...(config.schema ? { schema: config.schema } : {}),
      ...(resolvedLabel ? { label: resolvedLabel } : {}),
      ...(resolvedNote ? { note: resolvedNote } : {}),
      signal: context.signal,
    });
    this.capturedRuns.set(runKey, capturePromise);

    let captured: FoxSchemaSnapshotResult;
    try {
      captured = await capturePromise;
    } catch (error) {
      if (this.capturedRuns.get(runKey) === capturePromise) {
        this.capturedRuns.delete(runKey);
      }
      throw error;
    }

    return {
      ...batch,
      records: [
        {
          snapshotId: captured.snapshotId,
          label: captured.label ?? (resolvedLabel || null),
          connectionId: captured.connectionId,
          capturedAt: captured.capturedAt,
          skipped: false,
        },
      ],
    };
  }
}
