/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import * as z from 'zod';
import { safeGetPath } from '../../common/index.js';
import type {
  PipeContext,
  RecordBatch,
  TransformPipe,
  TransformSession,
} from '../../registry/index.js';
import { definePipeMetadata, type PipeMetadata } from '../../sdk/index.js';

export const DEFAULT_SORT_MAX_RECORDS = 50_000;
export const MAX_SORT_MAX_RECORDS = 200_000;
export const MAX_SORT_KEYS = 10;
export const MAX_SORT_LIMIT = 100_000;

export const sortKeySchema = z.object({
  field: z.string().min(1),
  direction: z.enum(['asc', 'desc']).default('asc'),
  nulls: z.enum(['first', 'last']).default('last'),
});

export const sortConfigSchema = z.object({
  keys: z.array(sortKeySchema).min(1).max(MAX_SORT_KEYS),
  limit: z.number().int().min(1).max(MAX_SORT_LIMIT).optional(),
  offset: z.number().int().min(0).max(MAX_SORT_LIMIT).default(0),
  maxRecords: z
    .number()
    .int()
    .min(1)
    .max(MAX_SORT_MAX_RECORDS)
    .default(DEFAULT_SORT_MAX_RECORDS),
  caseInsensitive: z.boolean().default(false),
});

export type SortKey = z.infer<typeof sortKeySchema>;
export type SortConfig = z.infer<typeof sortConfigSchema>;

function typeRank(value: unknown): number {
  if (typeof value === 'boolean') return 0;
  if (typeof value === 'number' || typeof value === 'bigint') return 1;
  if (value instanceof Date) return 2;
  if (typeof value === 'string') return 3;
  return 4;
}

function compareNumberToBigInt(num: number, bi: bigint): number {
  if (Number.isNaN(num)) return 1; // NaN sorts after all real numbers & bigints
  if (!Number.isFinite(num)) return num < 0 ? -1 : 1;
  if (Number.isInteger(num)) {
    const bigNum = BigInt(num);
    return bigNum < bi ? -1 : bigNum > bi ? 1 : 0;
  }
  // Finite non-integer: floorBig < num < floorBig + 1n
  const floorBig = BigInt(Math.floor(num));
  return bi <= floorBig ? 1 : -1;
}

function compareNumeric(a: number | bigint, b: number | bigint): number {
  if (typeof a === 'number' && typeof b === 'number') {
    const aNaN = Number.isNaN(a);
    const bNaN = Number.isNaN(b);
    if (aNaN && bNaN) return 0;
    if (aNaN) return 1;
    if (bNaN) return -1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'bigint' && typeof b === 'bigint') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (typeof a === 'number') return compareNumberToBigInt(a, b as bigint);
  return -compareNumberToBigInt(b as number, a);
}

function toComparableText(value: unknown, caseInsensitive: boolean): string {
  let text: string;
  if (value instanceof Date) {
    text = Number.isNaN(value.getTime()) ? '' : value.toISOString();
  } else if (typeof value === 'object' && value !== null) {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  } else {
    text = String(value);
  }
  return caseInsensitive ? text.toLowerCase() : text;
}

/**
 * Deterministic, strict-weak-ordering comparator for two non-nullish values.
 *
 * Distinct types are ordered by a fixed rank (`boolean < number/bigint < Date
 * < string < object`) to guarantee transitivity across heterogeneous inputs.
 * Within the same rank: booleans compare `false < true`, numbers/bigints
 * compare numerically (with `NaN` ordered consistently after all finite and
 * infinite values), Dates by epoch timestamp, and strings/objects in
 * deterministic code-point order (optionally case-insensitive).
 */
function compareNonNull(a: unknown, b: unknown, caseInsensitive: boolean): number {
  const rankA = typeRank(a);
  const rankB = typeRank(b);
  if (rankA !== rankB) return rankA - rankB;

  if (rankA === 0) {
    return Number(a as boolean) - Number(b as boolean);
  }

  if (rankA === 1) {
    return compareNumeric(a as number | bigint, b as number | bigint);
  }

  if (rankA === 2) {
    const ta = (a as Date).getTime();
    const tb = (b as Date).getTime();
    const aNaN = Number.isNaN(ta);
    const bNaN = Number.isNaN(tb);
    if (aNaN && bNaN) return 0;
    if (aNaN) return 1;
    if (bNaN) return -1;
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  }

  const left = toComparableText(a, caseInsensitive);
  const right = toComparableText(b, caseInsensitive);
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Deterministically sort records by multi-key specification with stable
 * original-index tie-breaking, then apply `offset` and optional `limit`.
 */
export function sortRecords(
  records: readonly Record<string, unknown>[],
  config: SortConfig,
): Record<string, unknown>[] {
  const indexed = records.map((record, index) => ({ record, index }));

  indexed.sort((left, right) => {
    for (const key of config.keys) {
      const a = safeGetPath(left.record, key.field);
      const b = safeGetPath(right.record, key.field);
      const aNull = a === null || a === undefined;
      const bNull = b === null || b === undefined;
      if (aNull && bNull) continue;
      if (aNull) return key.nulls === 'first' ? -1 : 1;
      if (bNull) return key.nulls === 'first' ? 1 : -1;

      const cmp = compareNonNull(a, b, config.caseInsensitive);
      if (cmp !== 0) {
        return key.direction === 'desc' ? -cmp : cmp;
      }
    }
    return left.index - right.index;
  });

  const end =
    config.limit !== undefined ? config.offset + config.limit : undefined;
  return indexed.slice(config.offset, end).map((entry) => entry.record);
}

/**
 * Multi-key sort & Top-N transform.
 *
 * Uses `TransformSession` so multi-batch runs sort globally across every
 * incoming batch and apply `offset`/`limit` on flush, while enforcing a hard
 * `maxRecords` memory ceiling.
 */
export class SortPipe implements TransformPipe {
  readonly type = 'transform.sort';
  readonly role = 'transform' as const;

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Sort & Top-N',
      category: 'Transform',
      family: 'logic',
      tags: ['sort', 'order', 'top-n', 'limit', 'rank', 'etl'],
      version: '0.1.0',
      role: 'transform',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: sortConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    sortConfigSchema.parse(config);
  }

  async transform(batch: RecordBatch, context: PipeContext): Promise<RecordBatch> {
    const session = this.session(context);
    await session.push(batch);
    return (
      ((await session.end()) as RecordBatch | undefined) ?? {
        ...batch,
        records: [],
      }
    );
  }

  session(context: PipeContext): TransformSession {
    const config = sortConfigSchema.parse(context.pipe.config);
    const buffer: Record<string, unknown>[] = [];
    let template: RecordBatch | undefined;

    return {
      async push(batch) {
        template ??= batch;
        if (buffer.length + batch.records.length > config.maxRecords) {
          throw new Error(
            `transform.sort exceeded maxRecords limit (${config.maxRecords})`,
          );
        }
        for (const record of batch.records) {
          buffer.push(record);
        }
        return undefined;
      },
      async end() {
        if (!template) return undefined;
        try {
          const sorted = sortRecords(buffer, config);
          return { ...template, id: `${context.pipe.id}:end`, records: sorted };
        } finally {
          buffer.length = 0;
        }
      },
    };
  }
}
