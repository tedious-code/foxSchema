/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import * as z from 'zod';
import { isForbiddenKey, safeGetPath } from '../../common/index.js';
import type { PipeContext, RecordBatch, SinkPipe } from '../../registry/index.js';
import { definePipeMetadata, type PipeMetadata } from '../../sdk/index.js';
import { openWorkflowFile } from './workflow-files.js';

export const DEFAULT_JSON_SINK_MAX_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_JSON_SINK_MAX_BYTES = 200 * 1024 * 1024; // 200 MB

const fieldNameSchema = z
  .string()
  .min(1)
  .refine(
    (field) => !field.split('.').some(isForbiddenKey),
    'field name contains a forbidden prototype property',
  );

export const jsonSinkConfigSchema = z
  .object({
    path: z.string().min(1),
    format: z.enum(['ndjson', 'array']).default('ndjson'),
    mode: z.enum(['overwrite', 'append']).default('overwrite'),
    pretty: z.boolean().default(false),
    fields: z.array(fieldNameSchema).min(1).optional(),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(MAX_JSON_SINK_MAX_BYTES)
      .default(DEFAULT_JSON_SINK_MAX_BYTES),
  })
  .refine((cfg) => !(cfg.format === 'array' && cfg.mode === 'append'), {
    message:
      'mode "append" is not supported with format "array"; use "ndjson" for append mode or "overwrite" for array format',
    path: ['mode'],
  });

export type JsonSinkConfig = z.infer<typeof jsonSinkConfigSchema>;

/** JSON has no BigInt type; preserve its exact decimal value as a string. */
function stringifyJson(value: unknown, pretty = false): string {
  return JSON.stringify(
    value,
    (_key, nested) => typeof nested === 'bigint' ? nested.toString() : nested,
    pretty ? 2 : undefined,
  );
}

/**
 * Pick an explicit allowlist of fields in declared order without touching the
 * prototype chain.
 */
export function projectJsonRecord(
  record: Record<string, unknown>,
  fields?: string[],
): Record<string, unknown> {
  if (!fields) return record;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.split('.').some(isForbiddenKey)) continue;
    const value = Object.hasOwn(record, field)
      ? record[field]
      : safeGetPath(record, field);
    if (value !== undefined) {
      out[field] = value;
    }
  }
  return out;
}

/**
 * Write records to a JSON array or NDJSON file confined inside the workflow
 * files root (`openWorkflowFile`).
 *
 * Enforces a bounded output byte cap (`maxBytes`) before mutating disk so a
 * runaway workflow cannot fill the host filesystem, and serializes concurrent
 * batch writes to the same path within a run.
 */
export class JsonSinkPipe implements SinkPipe {
  readonly type = 'sink.file.json';
  readonly role = 'sink' as const;

  private readonly started = new Set<string>();
  private readonly arrayBuffers = new Map<string, Record<string, unknown>[]>();
  private readonly writeLocks = new Map<string, Promise<void>>();
  /** Active writers by target, held until run finish to prevent overwrite races. */
  private readonly activeWriters = new Map<string, Map<string, 'append' | 'overwrite'>>();

  private async withWriteLock(key: string, work: () => Promise<void>): Promise<void> {
    const prev = this.writeLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = prev.then(() => gate);
    this.writeLocks.set(key, next);
    await prev;
    try {
      await work();
    } finally {
      release();
      if (this.writeLocks.get(key) === next) {
        this.writeLocks.delete(key);
      }
    }
  }

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Write JSON file',
      category: 'Output/File',
      family: 'file',
      tags: ['json', 'ndjson', 'export', 'file'],
      version: '0.1.0',
      role: 'sink',
      sideEffects: true,
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: jsonSinkConfigSchema,
    });
  }

  validateConfig(config: unknown): void {
    jsonSinkConfigSchema.parse(config);
  }

  finishRun(workflowRunId: string): void {
    const prefix = `${workflowRunId}:`;
    for (const key of this.started) {
      if (key.startsWith(prefix)) this.started.delete(key);
    }
    for (const key of this.arrayBuffers.keys()) {
      if (key.startsWith(prefix)) this.arrayBuffers.delete(key);
    }
    for (const [path, writers] of this.activeWriters) {
      writers.delete(workflowRunId);
      if (writers.size === 0) this.activeWriters.delete(path);
    }
  }

  async write(batch: RecordBatch, context: PipeContext): Promise<void> {
    const config = jsonSinkConfigSchema.parse(context.pipe.config);
    const file = await openWorkflowFile(config.path);
    const key = `${context.workflowRunId}:${file.path}`;
    const projected = batch.records.map((record) =>
      projectJsonRecord(record, config.fields),
    );

    await this.withWriteLock(file.path, async () => {
      const writers = this.activeWriters.get(file.path) ?? new Map();
      const otherWriters = [...writers.entries()].filter(
        ([runId]) => runId !== context.workflowRunId,
      );
      if (
        otherWriters.some(([, mode]) => mode === 'overwrite') ||
        (config.mode === 'overwrite' && otherWriters.length > 0)
      ) {
        throw new Error(
          `JSON sink cannot write ${config.path} because it conflicts with another active workflow run`,
        );
      }
      writers.set(context.workflowRunId, config.mode);
      this.activeWriters.set(file.path, writers);

      const first = !this.started.has(key);

      if (config.format === 'array') {
        const existing = first ? [] : (this.arrayBuffers.get(key) ?? []);
        const combined = [...existing, ...projected];
        const serialized =
          stringifyJson(combined, config.pretty) + '\n';
        const totalBytes = Buffer.byteLength(serialized, 'utf8');
        if (totalBytes > config.maxBytes) {
          throw new Error(
            `JSON sink output for ${config.path} exceeds maxBytes limit (${config.maxBytes} bytes)`,
          );
        }
        await file.write(serialized);
        this.started.add(key);
        this.arrayBuffers.set(key, combined);
        return;
      }

      // NDJSON format
      const payload =
        projected.length > 0
          ? projected.map((record) => stringifyJson(record)).join('\n') + '\n'
          : '';
      const chunkBytes = Buffer.byteLength(payload, 'utf8');

      if (first && config.mode === 'overwrite') {
        if (chunkBytes > config.maxBytes) {
          throw new Error(
            `JSON sink output for ${config.path} exceeds maxBytes limit (${config.maxBytes} bytes)`,
          );
        }
        await file.write(payload);
        this.started.add(key);
        return;
      }

      // Re-read under the path lock: another append-mode run may have grown
      // the shared file since this run's previous batch.
      const prevBytes = await file.size();
      const totalBytes = prevBytes + chunkBytes;
      if (totalBytes > config.maxBytes) {
        throw new Error(
          `JSON sink output for ${config.path} exceeds maxBytes limit (${config.maxBytes} bytes)`,
        );
      }

      if (payload.length > 0 || (first && prevBytes === 0)) {
        await file.append(payload);
      }
      this.started.add(key);
    });
  }
}
