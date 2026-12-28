/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `source.trigger.db-poll` — incremental database watermark poll.
 *
 * Runs a single parameterized read-only SQL query using `:cursor` or
 * `{{cursor}}`, emits up to `maxRows` sanitized rows, and advances the
 * checkpoint watermark only when rows are returned.
 */
import * as z from 'zod';
import { makeSqlQuery, renderSqlQuery } from '@foxschema/sql';
import { getPath } from '../../common/index.js';
import type {
  PipeContext,
  RecordBatch,
  SourcePipe,
} from '../../registry/index.js';
import {
  definePipeMetadata,
  type PipeMetadata,
} from '../../sdk/index.js';
import { templateScope } from '../pipe-context.js';
import {
  UNSAFE_OBJECT_KEYS,
  assertReadOnlyLookupSql,
  parseLookupSqlTemplate,
  runQueryWithLimits,
  sanitizeRow,
} from './lookup.js';
import {
  connectionFields,
  connectionFor,
  foxSchemaDrivers,
  readFirstRows,
  releaseRunMemoryDatabase,
  withSession,
  type SqlRunner,
} from './sql.js';

export const dbPollConfigSchema = z
  .object({
    /** Saved database connection / credential id. Falls back to the pipe credential or dialect. */
    connectionId: z.string().min(1).optional(),
    ...connectionFields,
    /** Parameterized read-only SQL query referencing `:cursor` or `{{cursor}}`. */
    sql: z.string().min(1),
    /** Column name used to advance the watermark from returned rows. */
    watermarkColumn: z.string().min(1),
    /** Fallback cursor value used on the first run when no checkpoint exists. */
    initialCursor: z.union([z.string(), z.number()]).optional(),
    /** Safety cap on rows emitted per poll. */
    maxRows: z.number().int().min(1).max(100_000).default(1_000),
    /** Per-query timeout in milliseconds. */
    timeoutMs: z.number().int().min(100).max(300_000).default(30_000),
  })
  .refine((config) => !UNSAFE_OBJECT_KEYS.has(config.watermarkColumn), {
    message: 'watermarkColumn cannot be a prototype-polluting property name',
    path: ['watermarkColumn'],
  });

export type DbPollConfig = z.infer<typeof dbPollConfigSchema>;

const INTEGER_STRING = /^-?\d+$/;
const FRACTIONAL_DIGITS = /\.(\d{1,6})/;

interface WatermarkCandidate {
  value: string | number;
  kind: 'number' | 'integer-string' | 'temporal' | 'string';
  instantMs?: number;
  subMsMicros?: number;
}

function isSqlTemporal(value: unknown): value is Date & { text: string } {
  return (
    value instanceof Date &&
    typeof (value as { text?: unknown }).text === 'string' &&
    !Number.isNaN(value.getTime())
  );
}

function extractSubMsMicros(text: string): number {
  const match = FRACTIONAL_DIGITS.exec(text);
  if (!match) return 0;
  const padded = match[1]!.padEnd(6, '0').slice(0, 6);
  return Number(padded.slice(3));
}

function toWatermarkCandidate(raw: unknown): WatermarkCandidate | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { value: raw, kind: 'number' };
  }
  if (typeof raw === 'bigint') {
    return { value: raw.toString(), kind: 'integer-string' };
  }
  if (isSqlTemporal(raw)) {
    return {
      value: raw.text,
      kind: 'temporal',
      instantMs: raw.getTime(),
      subMsMicros: extractSubMsMicros(raw.text),
    };
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return {
      value: raw.toISOString(),
      kind: 'temporal',
      instantMs: raw.getTime(),
      subMsMicros: 0,
    };
  }
  if (typeof raw === 'string') {
    if (INTEGER_STRING.test(raw)) {
      return { value: raw, kind: 'integer-string' };
    }
    return { value: raw, kind: 'string' };
  }
  return undefined;
}

function isCandidateGreater(candidate: WatermarkCandidate, best: WatermarkCandidate): boolean {
  if (candidate.kind === 'number' && best.kind === 'number') {
    return (candidate.value as number) > (best.value as number);
  }
  if (candidate.kind === 'integer-string' && best.kind === 'integer-string') {
    return BigInt(candidate.value as string) > BigInt(best.value as string);
  }
  if (candidate.kind === 'temporal' && best.kind === 'temporal') {
    const cMs = candidate.instantMs ?? 0;
    const bMs = best.instantMs ?? 0;
    if (cMs !== bMs) return cMs > bMs;
    return (candidate.subMsMicros ?? 0) > (best.subMsMicros ?? 0);
  }
  if (typeof candidate.value === 'string' && typeof best.value === 'string') {
    return candidate.value > best.value;
  }
  // Mixed incomparable types: fall back to advancing to the latest row's value.
  return true;
}

/**
 * Compute the next watermark cursor from emitted rows: takes the maximum
 * comparable watermark (numeric, BigInt/integer-string, microsecond temporal,
 * or lexicographic) across rows, falling back to the last non-null row value
 * when mixed types appear.
 */
function computeNextWatermark(
  rows: readonly Record<string, unknown>[],
  watermarkColumn: string,
): string | number | undefined {
  let best: WatermarkCandidate | undefined;
  for (const row of rows) {
    if (!Object.hasOwn(row, watermarkColumn)) continue;
    const candidate = toWatermarkCandidate(row[watermarkColumn]);
    if (!candidate) continue;
    if (!best || isCandidateGreater(candidate, best)) {
      best = candidate;
    }
  }
  return best?.value;
}

function readPreviousCursor(context: PipeContext, initialCursor: string | number | undefined): unknown {
  const cursor = context.checkpoint?.cursor;
  if (cursor && Object.hasOwn(cursor, 'watermark') && cursor.watermark !== undefined) {
    return cursor.watermark;
  }
  if (cursor && Object.hasOwn(cursor, 'cursor') && cursor.cursor !== undefined) {
    return cursor.cursor;
  }
  return initialCursor ?? null;
}

export class DbPollSourcePipe implements SourcePipe {
  readonly type = 'source.trigger.db-poll';
  readonly role = 'source';
  readonly continuesAcrossRuns = true;

  constructor(private readonly open: SqlRunner = foxSchemaDrivers) {}

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'DB watermark poll',
      category: 'Source/Database',
      family: 'database',
      tags: ['sql', 'poll', 'trigger', 'watermark', 'incremental', 'database'],
      version: '0.1.0',
      role: 'source',
      sideEffects: false,
      inputs: [],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: dbPollConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    const parsed = dbPollConfigSchema.parse(config);
    assertReadOnlyLookupSql(parsed.sql, parsed.dialect);
  }

  finishRun(workflowRunId: string): Promise<void> {
    return releaseRunMemoryDatabase(workflowRunId);
  }

  async *read(context: PipeContext): AsyncIterable<RecordBatch> {
    const config = dbPollConfigSchema.parse(context.pipe.config);
    const rawStatement = assertReadOnlyLookupSql(config.sql, config.dialect);
    const connection = await connectionFor(context, config);
    // Re-check read-only policy against the resolved connection dialect.
    assertReadOnlyLookupSql(rawStatement, connection.dialect);

    const parsedTemplate = parseLookupSqlTemplate(rawStatement);
    const previousCursor = readPreviousCursor(context, config.initialCursor);
    const baseScope = templateScope(context);
    const scope: Record<string, unknown> = {
      ...baseScope,
      vars: baseScope.vars,
      trigger: baseScope.trigger,
      cursor: previousCursor,
      watermark: previousCursor,
    };

    const values = parsedTemplate.tokens.map((token) => getPath(scope, token.name) ?? null);
    const { text, params } = renderSqlQuery(
      makeSqlQuery(parsedTemplate.strings, values),
      connection.dialect,
    );
    // Defense-in-depth: verify the rendered SQL is still a single read-only statement.
    assertReadOnlyLookupSql(text, connection.dialect);

    const rawRows = await withSession(this.open, connection, false, (session) =>
      runQueryWithLimits(
        () => readFirstRows(session, text, params, config.maxRows),
        config.timeoutMs,
        context.signal,
        'DB watermark poll',
      ),
    );

    if (rawRows.length === 0) {
      // Preserve previous cursor cleanly when no new rows arrived.
      return;
    }

    const rows = rawRows.map(sanitizeRow);
    const nextWatermark = computeNextWatermark(rows, config.watermarkColumn);
    const cursor =
      nextWatermark !== undefined
        ? { watermark: nextWatermark }
        : previousCursor !== null && previousCursor !== undefined
          ? { watermark: previousCursor }
          : undefined;

    yield {
      id: `${context.pipe.id}:0:${String(nextWatermark ?? rows.length)}`,
      partitionId: '0',
      records: rows,
      ...(cursor ? { cursor } : {}),
    };
  }
}
