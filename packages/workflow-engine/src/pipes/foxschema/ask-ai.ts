/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `transform.foxschema.ai` — ask FoxSchema's AI assistant about the records
 * that arrive, once per run, and hand on its answer as one record.
 *
 * The step only asks. FoxSchema decides whether it may, holds the key, and
 * counts it against the assistant's limits.
 */
import * as z from 'zod';
import type { PipeContext, RecordBatch, TransformPipe, TransformSession } from '../../registry/index.js';
import { definePipeMetadata, interpolate, type PipeMetadata } from '../../sdk/index.js';
import { hasForbiddenSecretTemplate, workflowTemplateScope } from './template.js';

export const ASK_AI_MAX_RECORDS = 50;
export const ASK_AI_MAX_INSTRUCTION = 4_000;

export const foxSchemaAskAiConfigSchema = z.object({
  /** Saved FoxSchema connection the question is about. An admin has to allow it for the AI. */
  connectionId: z.string().min(1),
  /** What to do with the records; supports `{{vars.*}}`, `{{workflow.*}}`, `{{run.id}}` (never `{{secrets.*}}`). */
  instruction: z
    .string()
    .min(1)
    .max(ASK_AI_MAX_INSTRUCTION)
    .refine((text) => !hasForbiddenSecretTemplate(text), { message: 'must not reference {{secrets.*}}' }),
  /** How many records are sent, from the first. The answer also gets their total. */
  maxRecords: z.number().int().min(1).max(ASK_AI_MAX_RECORDS).default(20),
  /** Specific model id; omitted uses the workspace default model. */
  model: z.string().max(300).optional(),
  /** @deprecated Legacy field from older saved workflows; ignored in favour of `model` / workspace default. */
  mode: z.string().max(50).optional(),
});

/** As it crosses to the FoxSchema process: a bigint and a date become text. */
const jsonSafe = (records: Record<string, unknown>[]): Record<string, unknown>[] =>
  JSON.parse(JSON.stringify(records, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))) as Record<string, unknown>[];

export type FoxSchemaAskAiConfig = z.infer<typeof foxSchemaAskAiConfigSchema>;

export class FoxSchemaAskAiPipe implements TransformPipe {
  readonly type = 'transform.foxschema.ai';
  readonly role = 'transform' as const;

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Ask AI',
      category: 'Transform',
      family: 'logic',
      tags: ['foxschema', 'ai', 'summary', 'explain', 'report'],
      version: '0.1.0',
      role: 'transform',
      // It costs money and sends records out: a dry run passes it by.
      sideEffects: true,
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: foxSchemaAskAiConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    foxSchemaAskAiConfigSchema.parse(config);
  }

  async transform(batch: RecordBatch, context: PipeContext): Promise<RecordBatch> {
    const session = this.session(context);
    await session.push(batch);
    return ((await session.end()) as RecordBatch | undefined) ?? { ...batch, records: [] };
  }

  /** One question for the whole input, however many batches it comes in. */
  session(context: PipeContext): TransformSession {
    const config = foxSchemaAskAiConfigSchema.parse(context.pipe.config);
    const bridge = context.foxschema;
    if (!bridge) {
      throw new Error('transform.foxschema.ai requires the FoxSchema host bridge (not configured in this runtime)');
    }
    const records: Record<string, unknown>[] = [];
    let total = 0;
    let template: RecordBatch | undefined;
    return {
      async push(batch) {
        template ??= batch;
        total += batch.records.length;
        records.push(...batch.records.slice(0, config.maxRecords - records.length));
        return undefined;
      },
      async end() {
        if (!template) return undefined;
        const done = { ...template, id: `${context.pipe.id}:end` };
        // Nothing to ask about: no question, no cost.
        if (total === 0) return { ...done, records: [] };
        const answer = await bridge.askAi({
          connectionId: config.connectionId,
          instruction: interpolate(config.instruction, workflowTemplateScope(context)).slice(0, ASK_AI_MAX_INSTRUCTION),
          records: jsonSafe(records),
          total,
          ...(config.model ? { model: config.model } : {}),
          signal: context.signal,
        });
        return { ...done, records: [{ ...answer }] };
      },
    };
  }
}
