/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow engine — moved from FoxAgent (packages/pipes/utility/src/transforms.ts).
 */
import { createHash } from 'node:crypto';
import * as z from 'zod';
import type {
  PipeContext,
  RecordBatch,
  TransformPipe,
  TransformResult,
  TransformSession,
} from '../../registry/index.js';
import { REJECTS_PORT, definePipeMetadata, type PipeMetadata } from '../../sdk/index.js';
import { splitBatch } from '../control/index.js';
import { getPath } from '../../common/index.js';
import {
  addDecimal,
  compareValues,
  decimalToString,
  decimalValue,
  toDecimal,
  type Decimal,
} from './exact-number.js';

const mapConfigSchema = z.object({
  mappings: z
    .record(z.string(), z.string().min(1))
    .refine((mappings) => Object.keys(mappings).length > 0, 'mappings required'),
  includeOriginal: z.boolean().default(true),
});

export class MapPipe implements TransformPipe {
  readonly type = 'transform.map';
  readonly role = 'transform';

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Map fields',
      category: 'Transform',
      family: 'logic',
      version: '0.1.0',
      role: 'transform',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: mapConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    mapConfigSchema.parse(config);
  }

  async transform(
    batch: RecordBatch,
    context: PipeContext,
  ): Promise<RecordBatch> {
    const config = mapConfigSchema.parse(context.pipe.config);
    return {
      ...batch,
      records: batch.records.map((record) => {
        const mapped = Object.fromEntries(
          Object.entries(config.mappings).map(([target, source]) => [
            target,
            getPath(record, source),
          ]),
        );
        return config.includeOriginal ? { ...record, ...mapped } : mapped;
      }),
    };
  }
}

/**
 * Verify rules and trigger conditions spell comparisons `op: 'gt'`; this pipe
 * has always spelled them `operator: 'greaterThan'`. Both spellings are
 * accepted here so a rule copied from one to the other just works — the
 * saved form keeps whichever the author wrote.
 */
const CONDITION_OPERATOR_ALIASES: Record<string, string> = {
  gt: 'greaterThan',
  gte: 'greaterThanOrEqual',
  lt: 'lessThan',
  lte: 'lessThanOrEqual',
};

function normalizeConditionConfig(config: unknown): unknown {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
  const { op, ...rest } = config as Record<string, unknown>;
  const operator = rest.operator ?? op;
  return {
    ...rest,
    ...(operator === undefined
      ? {}
      : {
          operator:
            typeof operator === 'string'
              ? (CONDITION_OPERATOR_ALIASES[operator] ?? operator)
              : operator,
        }),
  };
}

const conditionFieldsSchema = z.object({
  field: z.string().min(1),
  operator: z.enum([
    'equals',
    'notEquals',
    'greaterThan',
    'greaterThanOrEqual',
    'lessThan',
    'lessThanOrEqual',
    'contains',
    'exists',
  ]),
  value: z.unknown().optional(),
});

const conditionConfigSchema = z.preprocess(
  normalizeConditionConfig,
  conditionFieldsSchema,
);

export class ConditionPipe implements TransformPipe {
  readonly type = 'transform.condition';
  readonly role = 'transform';

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Condition',
      // Branching belongs to Logic; the `transform.` type id is frozen so
      // saved workflows keep resolving (same precedent as source.trigger.cron).
      category: 'Logic',
      family: 'logic',
      version: '0.2.0',
      role: 'transform',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [
        { name: 'true', type: 'records' },
        { name: 'false', type: 'records' },
      ],
      configSchema: conditionFieldsSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    conditionConfigSchema.parse(config);
  }

  async transform(
    batch: RecordBatch,
    context: PipeContext,
  ): Promise<Map<string, RecordBatch>> {
    const config = conditionConfigSchema.parse(context.pipe.config);
    return splitBatch(batch, (record) =>
      compare(getPath(record, config.field), config.operator, config.value)
        ? 'true'
        : 'false',
    );
  }
}

function compare(
  actual: unknown,
  operator: z.infer<typeof conditionConfigSchema>['operator'],
  expected: unknown,
): boolean {
  switch (operator) {
    case 'equals':
      return actual === expected;
    case 'notEquals':
      return actual !== expected;
    case 'greaterThan':
      return comparable(actual) > comparable(expected);
    case 'greaterThanOrEqual':
      return comparable(actual) >= comparable(expected);
    case 'lessThan':
      return comparable(actual) < comparable(expected);
    case 'lessThanOrEqual':
      return comparable(actual) <= comparable(expected);
    case 'contains':
      return typeof actual === 'string'
        ? actual.includes(String(expected))
        : Array.isArray(actual) && actual.includes(expected);
    case 'exists':
      return actual !== undefined && actual !== null;
  }
}

function comparable(value: unknown): number | string {
  if (typeof value === 'number' || typeof value === 'string') return value;
  return String(value);
}

const dedupeConfigSchema = z.object({
  keys: z.array(z.string().min(1)).min(1),
  keep: z.enum(['first', 'last']).default('last'),
});

export class DedupePipe implements TransformPipe {
  readonly type = 'transform.dedupe';
  readonly role = 'transform';

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Deduplicate',
      category: 'Transform',
      family: 'logic',
      tags: ['dedupe', 'unique', 'distinct', 'dba', 'etl'],
      version: '0.2.0',
      role: 'transform',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [
        { name: 'out', type: 'records' },
        { name: REJECTS_PORT, type: 'records' },
      ],
      configSchema: dedupeConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    dedupeConfigSchema.parse(config);
  }

  async transform(batch: RecordBatch, context: PipeContext): Promise<Map<string, RecordBatch>> {
    const session = this.session(context);
    const now = await session.push(batch);
    const rest = await session.end();
    return mergePorts(batch, now, rest);
  }

  /**
   * Duplicates are found across every batch of the run, not within each one:
   * a source reads in batches, and a key repeated in two of them is still a
   * duplicate.
   *
   * `keep: 'first'` streams — a record is handed on the moment it is first
   * seen. `keep: 'last'` cannot know a record is the last of its key until
   * the input ends, so it holds one record per key and hands them on then,
   * in the order each key was last seen. Superseded records go to rejects as
   * soon as they are superseded.
   */
  session(context: PipeContext): TransformSession {
    const config = dedupeConfigSchema.parse(context.pipe.config);
    const keyOf = (record: Record<string, unknown>): string =>
      JSON.stringify(config.keys.map((k) => getPath(record, k) ?? null));
    const seen = new Set<string>();
    const held = new Map<string, Record<string, unknown>>();
    let template: RecordBatch | undefined;

    return {
      async push(batch) {
        template ??= batch;
        const unique: Record<string, unknown>[] = [];
        const duplicates: Record<string, unknown>[] = [];
        for (const record of batch.records) {
          const key = keyOf(record);
          if (config.keep === 'first') {
            if (seen.has(key)) duplicates.push(record);
            else {
              seen.add(key);
              unique.push(record);
            }
          } else {
            const previous = held.get(key);
            if (previous) {
              duplicates.push(previous);
              held.delete(key);
            }
            held.set(key, record);
          }
        }
        return portsOf(batch, unique, duplicates);
      },
      async end() {
        if (config.keep === 'first' || held.size === 0 || !template) return undefined;
        // Map order is insertion order, and a superseded key is re-inserted,
        // so this is already the order keys were last seen.
        const records = [...held.values()];
        held.clear();
        return portsOf({ ...template, id: `${context.pipe.id}:end` }, records, []);
      },
    };
  }
}

function portsOf(
  batch: RecordBatch,
  unique: Record<string, unknown>[],
  duplicates: Record<string, unknown>[],
): Map<string, RecordBatch> {
  const ports = new Map<string, RecordBatch>();
  if (unique.length > 0) ports.set('out', { ...batch, records: unique });
  if (duplicates.length > 0) {
    ports.set(REJECTS_PORT, { ...batch, id: `${batch.id}:${REJECTS_PORT}`, records: duplicates });
  }
  return ports;
}

/** A lone batch's push and end output as one result, ports kept. */
function mergePorts(batch: RecordBatch, ...results: TransformResult[]): Map<string, RecordBatch> {
  const ports = new Map<string, RecordBatch>();
  for (const result of results) {
    if (!(result instanceof Map)) continue;
    for (const [port, out] of result) {
      const existing = ports.get(port);
      ports.set(port, existing ? { ...existing, records: [...existing.records, ...out.records] } : { ...out, id: port === 'out' ? batch.id : out.id });
    }
  }
  return ports;
}

const aggregateMetricSchema = z.object({
  fn: z.enum(['count', 'sum', 'avg', 'min', 'max']),
  field: z.string().optional(),
  as: z.string().min(1),
});

export type AggregateMetric = z.infer<typeof aggregateMetricSchema>;

const aggregateConfigSchema = z.object({
  groupBy: z.array(z.string().min(1)).default([]),
  metrics: z.array(aggregateMetricSchema).min(1),
});

/** One metric's running state for one group. */
interface MetricState {
  /** count: rows (or non-null values). sum/avg: numeric values seen. */
  n: number;
  /** Exact running sum while every value has been a plain decimal. */
  exact: Decimal;
  exactOnly: boolean;
  /** The same sum as a float, used once a value is not a plain decimal. */
  float: number;
  /** min/max: the best value so far, as it arrived. */
  best?: unknown;
}

const ZERO: Decimal = { digits: 0n, scale: 0 };

export class AggregatePipe implements TransformPipe {
  readonly type = 'transform.aggregate';
  readonly role = 'transform';

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Aggregate',
      category: 'Transform',
      family: 'logic',
      tags: ['aggregate', 'group-by', 'sum', 'count', 'rollup', 'dba'],
      version: '0.2.0',
      role: 'transform',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: aggregateConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    aggregateConfigSchema.parse(config);
  }

  async transform(batch: RecordBatch, context: PipeContext): Promise<RecordBatch> {
    const session = this.session(context);
    await session.push(batch);
    return ((await session.end()) as RecordBatch | undefined) ?? { ...batch, records: [] };
  }

  /**
   * One row per group over the whole input, however many batches it came in.
   * Only running totals are kept, never the rows, so memory grows with the
   * number of groups, not the number of records.
   *
   * Sums are exact while every value is a plain decimal (a database `numeric`
   * arrives as text), and handed on as a number when one holds the result
   * exactly, otherwise as the exact digits. min/max compare numbers as
   * numbers, whatever form they arrived in.
   */
  session(context: PipeContext): TransformSession {
    const config = aggregateConfigSchema.parse(context.pipe.config);
    const groups = new Map<string, { keys: Record<string, unknown>; metrics: MetricState[] }>();
    let template: RecordBatch | undefined;

    return {
      async push(batch) {
        template ??= batch;
        for (const record of batch.records) {
          const keyValues = config.groupBy.map((g) => getPath(record, g) ?? null);
          const groupKey = JSON.stringify(keyValues);
          let group = groups.get(groupKey);
          if (!group) {
            const keys: Record<string, unknown> = {};
            config.groupBy.forEach((g, idx) => {
              keys[g.includes('.') ? g.split('.').pop()! : g] = keyValues[idx];
            });
            group = {
              keys,
              metrics: config.metrics.map(() => ({ n: 0, exact: ZERO, exactOnly: true, float: 0 })),
            };
            groups.set(groupKey, group);
          }
          config.metrics.forEach((metric, idx) => accumulate(group!.metrics[idx]!, metric, record));
        }
        return undefined;
      },
      async end() {
        if (!template) return undefined;
        const records = [...groups.values()].map(({ keys, metrics }) => {
          const out: Record<string, unknown> = { ...keys };
          config.metrics.forEach((metric, idx) => {
            out[metric.as] = result(metrics[idx]!, metric);
          });
          return out;
        });
        groups.clear();
        return { ...template, id: `${context.pipe.id}:end`, records };
      },
    };
  }
}

function accumulate(state: MetricState, metric: AggregateMetric, record: Record<string, unknown>): void {
  if (metric.fn === 'count' && !metric.field) {
    state.n += 1;
    return;
  }
  const value = metric.field ? getPath(record, metric.field) : undefined;
  if (value === null || value === undefined) return;
  if (metric.fn === 'count') {
    state.n += 1;
  } else if (metric.fn === 'sum' || metric.fn === 'avg') {
    const decimal = toDecimal(value);
    const asNumber = Number(value);
    if (!decimal && !Number.isFinite(asNumber)) return;
    state.n += 1;
    state.float += asNumber;
    if (decimal && state.exactOnly) state.exact = addDecimal(state.exact, decimal);
    else state.exactOnly = false;
  } else if (state.best === undefined) {
    state.best = value;
  } else {
    const order = compareValues(value, state.best);
    if (metric.fn === 'min' ? order < 0 : order > 0) state.best = value;
  }
}

function result(state: MetricState, metric: AggregateMetric): unknown {
  switch (metric.fn) {
    case 'count':
      return state.n;
    case 'sum':
      return state.exactOnly ? decimalValue(state.exact) : state.float;
    case 'avg': {
      if (state.n === 0) return 0;
      const total = state.exactOnly ? Number(decimalToString(state.exact)) : state.float;
      return Number((total / state.n).toFixed(4));
    }
    default:
      return state.best ?? null;
  }
}

const redactConfigSchema = z.object({
  fields: z.array(z.string().min(1)).min(1),
  strategy: z.enum(['mask', 'hash', 'null', 'drop']).default('mask'),
});

function maskScalar(value: unknown): string {
  const str = textOf(value);
  const atIndex = str.indexOf('@');
  if (atIndex > 0) {
    const local = str.slice(0, atIndex);
    const domain = str.slice(atIndex);
    return `${local[0] ?? '*'}***${domain}`;
  }
  if (str.length <= 4) return '***';
  return `***${str.slice(-4)}`;
}

/** An object's text is its JSON: `String({})` is the same for every object. */
function textOf(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

type RedactStrategy = 'mask' | 'hash' | 'null' | 'drop';

function redactValue(current: unknown, strategy: Exclude<RedactStrategy, 'drop'>): unknown {
  if (strategy === 'null') return null;
  if (current === null || current === undefined) return current;
  if (strategy === 'hash') {
    return `sha256:${createHash('sha256').update(textOf(current)).digest('hex').slice(0, 16)}`;
  }
  return maskScalar(current);
}

/**
 * The record with `field` redacted, copying only what it changes. `field` is
 * a key of the record, or a dot path into nested objects (`contact.email`); a
 * key that itself contains a dot wins over the path. A field that is not
 * there is left alone.
 */
function redactField(
  record: Record<string, unknown>,
  path: string[],
  strategy: RedactStrategy,
): Record<string, unknown> {
  const joined = path.join('.');
  const [head, ...rest] = Object.hasOwn(record, joined) ? [joined] : path;
  if (!Object.hasOwn(record, head!)) return record;
  const copy: Record<string, unknown> = { ...record };
  if (rest.length > 0) {
    const child = record[head!];
    if (!child || typeof child !== 'object' || Array.isArray(child)) return record;
    copy[head!] = redactField(child as Record<string, unknown>, rest, strategy);
  } else if (strategy === 'drop') {
    delete copy[head!];
  } else {
    copy[head!] = redactValue(record[head!], strategy);
  }
  return copy;
}

export class RedactPipe implements TransformPipe {
  readonly type = 'transform.redact';
  readonly role = 'transform';

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Redact PII',
      category: 'Transform',
      family: 'logic',
      tags: ['redact', 'mask', 'pii', 'privacy', 'hash', 'dba', 'security'],
      version: '0.2.0',
      role: 'transform',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: redactConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    redactConfigSchema.parse(config);
  }

  async transform(
    batch: RecordBatch,
    context: PipeContext,
  ): Promise<RecordBatch> {
    const config = redactConfigSchema.parse(context.pipe.config);
    return {
      ...batch,
      records: batch.records.map((record) =>
        config.fields.reduce(
          (current, field) => redactField(current, field.split('.'), config.strategy),
          record,
        ),
      ),
    };
  }
}
