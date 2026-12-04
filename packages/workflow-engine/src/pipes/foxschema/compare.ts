/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `source.foxschema.compare` — compare two saved FoxSchema database connections
 * and emit either a structured drift summary record or individual change items.
 */
import * as z from 'zod';
import type {
  PipeContext,
  RecordBatch,
  SourcePipe,
} from '../../registry/index.js';
import {
  definePipeMetadata,
  type PipeMetadata,
} from '../../sdk/index.js';

export const foxSchemaCompareConfigSchema = z.object({
  /** Saved FoxSchema source connection id. */
  sourceConnectionId: z.string().min(1),
  /** Saved FoxSchema target connection id. */
  targetConnectionId: z.string().min(1),
  /** Optional source schema override. */
  sourceSchema: z.string().min(1).optional(),
  /** Optional target schema override. */
  targetSchema: z.string().min(1).optional(),
  /**
   * `summary`: emit 1 drift summary record.
   * `changes`: emit 1 record per schema diff item.
   */
  mode: z.enum(['summary', 'changes']).default('summary'),
  /** In `summary` mode, emit 0 records when schemas match (`hasDrift === false`). */
  onlyOnDrift: z.boolean().default(true),
  /** Include generated migration SQL statements in output. */
  includeStatements: z.boolean().default(false),
});

export type FoxSchemaCompareConfig = z.infer<typeof foxSchemaCompareConfigSchema>;

export class FoxSchemaCompareSourcePipe implements SourcePipe {
  readonly type = 'source.foxschema.compare';
  readonly role = 'source';

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Schema compare',
      category: 'Source/FoxSchema',
      family: 'database',
      tags: ['foxschema', 'schema', 'compare', 'drift', 'diff', 'database'],
      version: '0.1.0',
      role: 'source',
      sideEffects: false,
      inputs: [],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: foxSchemaCompareConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    foxSchemaCompareConfigSchema.parse(config);
  }

  async *read(context: PipeContext): AsyncIterable<RecordBatch> {
    const config = foxSchemaCompareConfigSchema.parse(context.pipe.config);
    const bridge = context.foxschema;
    if (!bridge) {
      throw new Error(
        'source.foxschema.compare requires the FoxSchema host bridge (not configured in this runtime)',
      );
    }

    const result = await bridge.compareSchemas({
      sourceConnectionId: config.sourceConnectionId,
      targetConnectionId: config.targetConnectionId,
      ...(config.sourceSchema ? { sourceSchema: config.sourceSchema } : {}),
      ...(config.targetSchema ? { targetSchema: config.targetSchema } : {}),
      includeStatements: config.includeStatements,
      signal: context.signal,
    });

    if (config.mode === 'changes') {
      if (result.changes.length === 0) return;
      const records: Record<string, unknown>[] = result.changes.map((change) => ({
        kind: change.kind,
        objectType: change.objectType,
        objectName: change.objectName,
        destructive: change.destructive,
        ...(config.includeStatements && change.statement !== undefined
          ? { statement: change.statement }
          : {}),
      }));
      yield {
        id: `${context.pipe.id}:0:changes`,
        partitionId: '0',
        records,
      };
      return;
    }

    if (config.onlyOnDrift && !result.hasDrift) {
      return;
    }

    const summaryRecord: Record<string, unknown> = {
      hasDrift: result.hasDrift,
      totalChanges: result.totalChanges,
      addedCount: result.addedCount,
      modifiedCount: result.modifiedCount,
      removedCount: result.removedCount,
      destructiveCount: result.destructiveCount,
      summary: result.summary,
      ...(config.includeStatements && result.statements !== undefined
        ? { statements: result.statements }
        : {}),
      ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    };

    yield {
      id: `${context.pipe.id}:0:summary`,
      partitionId: '0',
      records: [summaryRecord],
    };
  }
}
