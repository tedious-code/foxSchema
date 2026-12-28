/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `transform.db.lookup` — enrich each incoming record with a parameterized,
 * read-only SQL lookup against a configured database connection.
 *
 * Parameter tokens (`:paramName` or `{{record.field}}`) are always bound via
 * dialect-native placeholders (`$1`, `?`, `@p0`, `:1`) and never interpolated
 * into SQL text. Only single read-only SELECT / CTE statements are permitted.
 */
import * as z from 'zod';
import {
  firstKeyword,
  makeSqlQuery,
  renderSqlQuery,
  requiresWritePermission,
  type RenderedSql,
} from '@foxschema/sql';
import { getPath } from '../../common/index.js';
import type {
  PipeContext,
  RecordBatch,
  TransformPipe,
} from '../../registry/index.js';
import {
  REJECTS_PORT,
  definePipeMetadata,
  type PipeMetadata,
} from '../../sdk/index.js';
import { templateScope } from '../pipe-context.js';
import {
  connectionFields,
  connectionFor,
  foxSchemaDrivers,
  readFirstRows,
  releaseRunMemoryDatabase,
  statementsOf,
  withSession,
  type SqlConnection,
  type SqlRunner,
} from './sql.js';

export const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const ALLOWED_LOOKUP_VERBS: ReadonlySet<string> = new Set([
  'select',
  'with',
  'values',
  'table',
]);

const MAX_ACTIVE_RUN_CACHES = 64;

export const sqlLookupConfigSchema = z
  .object({
    /** Saved database connection / credential id. Falls back to the pipe credential or dialect. */
    connectionId: z.string().min(1).optional(),
    /** Parameterized read-only SQL query using `:field` or `{{record.field}}` placeholders. */
    sql: z.string().min(1),
    /** Optional explicit mapping of SQL parameter name to record field path. */
    params: z.record(z.string().min(1), z.string().min(1)).optional(),
    /** `single` attaches the first matching row; `multi` attaches an array capped by `maxMatches`. */
    mode: z.enum(['single', 'multi']).default('single'),
    /** Maximum rows attached per record in `multi` mode. */
    maxMatches: z.number().int().min(1).max(10_000).default(100),
    /**
     * Field name to store the lookup result. In `single` mode, omitting this merges
     * matched columns directly onto a shallow copy of the record. In `multi` mode,
     * defaults to `"matches"`.
     */
    targetField: z.string().min(1).optional(),
    /** Behavior when the query returns no rows: pass unchanged, drop, or send to `rejects`. */
    onMiss: z.enum(['pass', 'drop', 'reject']).default('pass'),
    /** Cache lookup results within the run by serialized parameter values. */
    cache: z.boolean().default(true),
    /** Maximum entries held in the in-run LRU lookup cache. */
    cacheMaxEntries: z.number().int().min(1).max(50_000).default(1_000),
    /** Optional per-query timeout in milliseconds. */
    timeoutMs: z.number().int().min(100).max(300_000).optional(),
    ...connectionFields,
  })
  .refine(
    (config) => config.targetField === undefined || !UNSAFE_OBJECT_KEYS.has(config.targetField),
    {
      message: 'targetField cannot be a prototype-polluting property name',
      path: ['targetField'],
    },
  );

export type SqlLookupConfig = z.infer<typeof sqlLookupConfigSchema>;

export interface LookupSqlToken {
  kind: 'mustache' | 'named';
  name: string;
}

export interface ParsedLookupSql {
  strings: string[];
  tokens: LookupSqlToken[];
}

function isIdentStart(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isIdentPart(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    isIdentStart(ch) ||
    (code >= 48 && code <= 57) ||
    code === 46
  );
}

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95
  );
}

function isMustachePathChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return isWordChar(ch) || ch === '.' || ch === '$' || ch === '-';
}

/**
 * Scan SQL linearly to extract `{{path}}` and `:paramName` placeholders outside
 * string literals, quoted identifiers, comments, dollar-quoted strings, and
 * PostgreSQL `::type` casts.
 */
export function parseLookupSqlTemplate(sql: string): ParsedLookupSql {
  const strings: string[] = [];
  const tokens: LookupSqlToken[] = [];
  let chunkStart = 0;
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    // Single-quoted string literal ('...'), with '' escaping.
    if (ch === "'") {
      i += 1;
      while (i < len) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Double-quoted identifier ("..."), with "" escaping.
    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Backtick-quoted identifier (`...`), with `` escaping.
    if (ch === '`') {
      i += 1;
      while (i < len) {
        if (sql[i] === '`') {
          if (sql[i + 1] === '`') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Line comment (-- ...\n).
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i += 1;
      continue;
    }

    // Block comment (/* ... */).
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      if (i < len) i += 2;
      continue;
    }

    // PostgreSQL dollar-quoted string ($tag$...$tag$).
    if (ch === '$') {
      let j = i + 1;
      if (j < len && isIdentStart(sql[j])) {
        while (j < len && isWordChar(sql[j])) j += 1;
      }
      if (j < len && sql[j] === '$') {
        const tag = sql.slice(i, j + 1);
        const closeIdx = sql.indexOf(tag, j + 1);
        if (closeIdx !== -1) {
          i = closeIdx + tag.length;
          continue;
        }
      }
    }

    // Mustache template placeholder: {{ path }}.
    if (ch === '{' && next === '{') {
      let j = i + 2;
      while (j < len && (sql[j] === ' ' || sql[j] === '\t')) j += 1;
      const nameStart = j;
      while (j < len && isMustachePathChar(sql[j])) j += 1;
      const nameEnd = j;
      while (j < len && (sql[j] === ' ' || sql[j] === '\t')) j += 1;
      if (nameEnd > nameStart && sql[j] === '}' && sql[j + 1] === '}') {
        strings.push(sql.slice(chunkStart, i));
        tokens.push({ kind: 'mustache', name: sql.slice(nameStart, nameEnd) });
        i = j + 2;
        chunkStart = i;
        continue;
      }
    }

    // Named SQL parameter: :paramName (not ::type cast, not preceded by word char).
    if (ch === ':' && next !== ':' && isIdentStart(next)) {
      const prev = i > 0 ? sql[i - 1] : undefined;
      if (prev !== ':' && !isWordChar(prev)) {
        let j = i + 2;
        while (j < len && isIdentPart(sql[j])) j += 1;
        // Trim any trailing dot (e.g. accidental punctuation) so only valid path segments remain.
        while (j > i + 1 && sql[j - 1] === '.') j -= 1;
        const name = sql.slice(i + 1, j);
        if (name.length > 0) {
          strings.push(sql.slice(chunkStart, i));
          tokens.push({ kind: 'named', name });
          i = j;
          chunkStart = i;
          continue;
        }
      }
    }

    i += 1;
  }

  strings.push(sql.slice(chunkStart));
  return { strings, tokens };
}

/**
 * Enforce that the lookup query is a single read-only SELECT / CTE statement.
 */
export function assertReadOnlyLookupSql(sql: string, dialect?: string): string {
  const statements = statementsOf(sql);
  if (statements.length === 0) {
    throw new Error('SQL lookup query is empty');
  }
  if (statements.length > 1) {
    throw new Error('SQL lookup only allows a single read-only SELECT statement');
  }
  const statement = statements[0]!;
  const verb = firstKeyword(statement);
  if (!verb || !ALLOWED_LOOKUP_VERBS.has(verb) || requiresWritePermission(statement, dialect)) {
    throw new Error('SQL lookup only allows read-only SELECT queries');
  }
  return statement;
}

function resolveLookupParam(
  token: LookupSqlToken,
  explicitParams: Record<string, string> | undefined,
  scope: Record<string, unknown>,
): unknown {
  const mappedPath =
    explicitParams && Object.hasOwn(explicitParams, token.name)
      ? explicitParams[token.name]
      : undefined;
  const path = mappedPath ?? token.name;
  const value = getPath(scope, path);
  return value ?? null;
}

function bindLookupQuery(
  parsed: ParsedLookupSql,
  explicitParams: Record<string, string> | undefined,
  scope: Record<string, unknown>,
  dialect: string,
): RenderedSql {
  const values = parsed.tokens.map((token) =>
    resolveLookupParam(token, explicitParams, scope),
  );
  return renderSqlQuery(makeSqlQuery(parsed.strings, values), dialect);
}

/** Deterministic type-aware serializer for lookup cache keys (handles BigInt, Date, Buffer, cycles). */
function serializeCacheValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undef';
  switch (typeof value) {
    case 'string':
      return `str:${JSON.stringify(value)}`;
    case 'number':
      return `num:${Object.is(value, -0) ? '-0' : String(value)}`;
    case 'boolean':
      return `bool:${value ? '1' : '0'}`;
    case 'bigint':
      return `big:${value.toString()}`;
    default:
      break;
  }
  if (value instanceof Date) {
    return `date:${Number.isNaN(value.getTime()) ? 'NaN' : value.toISOString()}`;
  }
  if (value instanceof Uint8Array) {
    return `bin:${Buffer.from(value).toString('base64')}`;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return 'arr:[Circular]';
    seen.add(value);
    try {
      return `arr:[${value.map((item) => serializeCacheValue(item, seen)).join(',')}]`;
    } finally {
      seen.delete(value);
    }
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return 'obj:[Circular]';
    seen.add(value);
    try {
      const entries = Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${JSON.stringify(k)}:${serializeCacheValue(v, seen)}`);
      return `obj:{${entries.join(',')}}`;
    } finally {
      seen.delete(value);
    }
  }
  return `other:${String(value)}`;
}

function buildCacheKey(
  connection: SqlConnection,
  credentialKey: string,
  sqlText: string,
  rowLimit: number,
  params: readonly unknown[],
): string {
  return `${connection.dialect}\0${connection.schema ?? ''}\0${credentialKey}\0${rowLimit}\0${sqlText}\0${params.map((p) => serializeCacheValue(p)).join('\u001f')}`;
}

class BoundedLruCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(private readonly maxEntries: number) {}

  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key)!;
    // Refresh recency for LRU eviction.
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, value);
  }

  get size(): number {
    return this.entries.size;
  }
}

/** Shallow copy of a row, dropping any prototype-polluting keys. */
export function sanitizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue;
    Object.defineProperty(clean, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clean;
}

/** Merge matched columns onto a shallow copy of `record`, blocking prototype pollution. */
function mergeSafeColumns(
  record: Record<string, unknown>,
  matched: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...record };
  for (const [key, value] of Object.entries(matched)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue;
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** Set `targetField` safely on a shallow copy of `record`. */
function setSafeField(
  record: Record<string, unknown>,
  field: string,
  value: unknown,
): Record<string, unknown> {
  if (UNSAFE_OBJECT_KEYS.has(field)) {
    throw new Error(`Refusing to assign unsafe targetField: ${field}`);
  }
  const out: Record<string, unknown> = { ...record };
  Object.defineProperty(out, field, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return out;
}

function abortError(message = 'SQL lookup aborted'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export async function runQueryWithLimits(
  execute: () => Promise<Record<string, unknown>[]>,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined,
  label = 'SQL lookup',
): Promise<Record<string, unknown>[]> {
  if (signal?.aborted) {
    throw abortError(`${label} aborted`);
  }
  if (timeoutMs === undefined && !signal) {
    return execute();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const queryPromise = execute();
  // Prevent a late rejection (e.g., driver teardown after timeout/abort) from
  // becoming an UnhandledPromiseRejection while keeping Promise.race propagation intact.
  queryPromise.catch(() => undefined);

  const limitPromise = new Promise<never>((_resolve, reject) => {
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        reject(new Error(`${label} query timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
    }
    if (signal) {
      onAbort = () => reject(abortError(`${label} aborted`));
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    return await Promise.race([queryPromise, limitPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export class SqlLookupTransformPipe implements TransformPipe {
  readonly type = 'transform.db.lookup';
  readonly role = 'transform';

  private readonly runCaches = new Map<
    string,
    { maxEntries: number; cache: BoundedLruCache<string, Record<string, unknown>[]> }
  >();

  constructor(private readonly open: SqlRunner = foxSchemaDrivers) {}

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'SQL lookup',
      category: 'Transform/Database',
      family: 'database',
      tags: ['sql', 'lookup', 'enrich', 'join', 'database', 'query'],
      version: '0.1.0',
      role: 'transform',
      sideEffects: true,
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [
        { name: 'out', type: 'records' },
        { name: REJECTS_PORT, type: 'records' },
      ],
      configSchema: sqlLookupConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    const parsed = sqlLookupConfigSchema.parse(config);
    assertReadOnlyLookupSql(parsed.sql, parsed.dialect);
  }

  finishRun(workflowRunId: string): Promise<void> {
    const prefix = `${workflowRunId}:`;
    for (const key of this.runCaches.keys()) {
      if (key.startsWith(prefix)) {
        this.runCaches.delete(key);
      }
    }
    return releaseRunMemoryDatabase(workflowRunId);
  }

  private cacheFor(
    context: PipeContext,
    maxEntries: number,
  ): BoundedLruCache<string, Record<string, unknown>[]> {
    const scopeKey = `${context.workflowRunId}:${context.pipelineId}:${context.pipe.id}`;
    const existing = this.runCaches.get(scopeKey);
    if (existing && existing.maxEntries === maxEntries) {
      return existing.cache;
    }
    if (this.runCaches.size >= MAX_ACTIVE_RUN_CACHES && !existing) {
      const oldest = this.runCaches.keys().next().value;
      if (oldest !== undefined) {
        this.runCaches.delete(oldest);
      }
    }
    const cache = new BoundedLruCache<string, Record<string, unknown>[]>(maxEntries);
    this.runCaches.set(scopeKey, { maxEntries, cache });
    return cache;
  }

  async transform(
    batch: RecordBatch,
    context: PipeContext,
  ): Promise<Map<string, RecordBatch>> {
    const config = sqlLookupConfigSchema.parse(context.pipe.config);
    // Validate SQL shape up front even if the batch is empty so bad config fails fast.
    const rawStatement = assertReadOnlyLookupSql(config.sql, config.dialect);

    if (batch.records.length === 0) {
      return new Map();
    }

    const connection = await connectionFor(context, config);
    // Re-check read-only policy against the resolved connection dialect.
    assertReadOnlyLookupSql(rawStatement, connection.dialect);

    const parsedTemplate = parseLookupSqlTemplate(rawStatement);
    const baseScope = templateScope(context);
    const cache = config.cache ? this.cacheFor(context, config.cacheMaxEntries) : undefined;
    const credentialKey = config.connectionId ?? context.pipe.credentialId ?? connection.dialect;
    const rowLimit = config.mode === 'multi' ? config.maxMatches : 1;

    const enriched: Record<string, unknown>[] = [];
    const rejected: Record<string, unknown>[] = [];

    await withSession(this.open, connection, false, async (session) => {
      let verifiedRenderedSql: string | undefined;

      for (const record of batch.records) {
        if (context.signal?.aborted) {
          throw abortError();
        }

        const scope: Record<string, unknown> = {
          ...baseScope,
          ...record,
          vars: baseScope.vars,
          trigger: baseScope.trigger,
          record,
        };

        const { text, params } = bindLookupQuery(
          parsedTemplate,
          config.params,
          scope,
          connection.dialect,
        );

        // Defense-in-depth: also assert the rendered SQL (with dialect placeholders) is read-only.
        if (verifiedRenderedSql !== text) {
          assertReadOnlyLookupSql(text, connection.dialect);
          verifiedRenderedSql = text;
        }

        const cacheKey = cache
          ? buildCacheKey(connection, credentialKey, text, rowLimit, params)
          : undefined;

        let matchedRows: Record<string, unknown>[];
        const cached = cache && cacheKey !== undefined ? cache.get(cacheKey) : undefined;
        if (cached !== undefined) {
          matchedRows = cached;
        } else {
          const rawRows = await runQueryWithLimits(
            () => readFirstRows(session, text, params, rowLimit),
            config.timeoutMs,
            context.signal,
          );
          matchedRows = rawRows.map(sanitizeRow);
          if (cache && cacheKey !== undefined) {
            cache.set(cacheKey, matchedRows);
          }
        }

        if (matchedRows.length === 0) {
          if (config.onMiss === 'pass') {
            enriched.push({ ...record });
          } else if (config.onMiss === 'reject') {
            rejected.push({
              ...record,
              _error: 'SQL lookup returned no matching rows',
            });
          }
          // `onMiss === 'drop'`: omit record from both ports.
          continue;
        }

        if (config.mode === 'multi') {
          const field = config.targetField ?? 'matches';
          const copies = matchedRows.map((row) => ({ ...row }));
          enriched.push(setSafeField(record, field, copies));
        } else {
          const firstRow = matchedRows[0]!;
          if (config.targetField) {
            enriched.push(setSafeField(record, config.targetField, { ...firstRow }));
          } else {
            enriched.push(mergeSafeColumns(record, firstRow));
          }
        }
      }
    });

    const ports = new Map<string, RecordBatch>();
    if (enriched.length > 0) {
      ports.set('out', { ...batch, records: enriched });
    }
    if (rejected.length > 0) {
      ports.set(REJECTS_PORT, {
        ...batch,
        id: `${batch.id}:rejects`,
        records: rejected,
        cursor: undefined,
      });
    }
    return ports;
  }
}
