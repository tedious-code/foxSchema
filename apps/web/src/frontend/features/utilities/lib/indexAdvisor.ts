/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure, dialect-aware Safe Index Advisor analysis & DDL preview engine.
 *
 * Detects:
 *  1. Unused non-PK, non-unique, non-FK-backing indexes (scanCount === 0).
 *  2. Exact duplicate and redundant left-prefix indexes across all 14 SQL engines.
 *  3. Unindexed foreign keys across all 14 SQL engines.
 *
 * Strictly read-only: produces SQL previews with lock-impact metadata and never
 * executes statements or embeds credentials.
 */
import type { IndexInfo, TableSchema } from '@/shared/lib/types';

export type IndexAdvisorFindingKind = 'unused' | 'duplicate' | 'missing-fk';
export type IndexAdvisorSeverity = 'high' | 'medium' | 'low';
export type IndexAdvisorLockTone = 'online' | 'brief' | 'blocking';
export type DuplicateReason = 'exact' | 'prefix';

export interface IndexAdvisorFragmentationEntry {
  frag?: {
    scanCount?: number | null;
    lastUsed?: string | null;
    fragmentationPercent?: number | null;
  } | null;
  scanCount?: number | null;
  sizeBytes?: number | null;
}

export interface IndexAdvisorInput {
  dialect: string;
  schema?: string;
  tables: ReadonlyArray<TableSchema>;
  /**
   * Optional fragmentation/usage metrics keyed by `${tableName}::${indexName}`
   * (matched case-insensitively as a fallback).
   */
  fragmentationByKey?: Record<string, IndexAdvisorFragmentationEntry | null | undefined>;
  /**
   * Optional index byte sizes keyed by `${tableName}::${indexName}` or index name.
   */
  sizeBytesByKey?: Record<string, number | null | undefined>;
}

export interface IndexAdvisorFinding {
  id: string;
  kind: IndexAdvisorFindingKind;
  severity: IndexAdvisorSeverity;
  tableName: string;
  /** Existing index name for 'unused'/'duplicate', or suggested name for 'missing-fk'. */
  indexName: string;
  /** Row key `${tableName}::${indexName}` matching IndexManagementModal. */
  rowKey: string;
  columns: string[];
  title: string;
  explanation: string;
  coveredBy?: string;
  coveredByColumns?: string[];
  duplicateReason?: DuplicateReason;
  foreignKeyName?: string;
  referencedTable?: string;
  reclaimableBytes: number | null;
  scanCount?: number | null;
  sql: string;
  lockImpactLabel: string;
  lockImpactTone: IndexAdvisorLockTone;
  isConstraintBacked?: boolean;
}

export interface IndexAdvisorSummary {
  total: number;
  unusedCount: number;
  duplicateCount: number;
  missingFkCount: number;
  /** Total known reclaimable bytes across unused + duplicate indexes (deduped per index). */
  reclaimableBytes: number;
  hasSizeData: boolean;
  hasUsageStats: boolean;
}

export interface IndexAdvisorResult {
  dialect: string;
  findings: IndexAdvisorFinding[];
  summary: IndexAdvisorSummary;
  /** Set when the dialect does not use traditional B-tree indexes (e.g. Redshift, ClickHouse). */
  unsupportedReason?: string;
}

type DialectFamily =
  | 'postgres-online'
  | 'cockroach'
  | 'mysql-online'
  | 'sqlserver'
  | 'oracle'
  | 'db2'
  | 'sqlite'
  | 'duckdb'
  | 'clickhouse'
  | 'redshift'
  | 'ansi';

const MAX_IDENT_LEN = 63;
const TEN_MB = 10 * 1024 * 1024;

function resolveDialectFamily(dialect: string): DialectFamily {
  const d = (dialect || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (
    d === 'postgres' ||
    d === 'postgresql' ||
    d === 'pg' ||
    d === 'yugabyte' ||
    d === 'yugabytedb'
  ) {
    return 'postgres-online';
  }
  if (d === 'cockroach' || d === 'cockroachdb') {
    return 'cockroach';
  }
  if (d === 'mysql' || d === 'mariadb' || d === 'tidb') {
    return 'mysql-online';
  }
  if (d === 'sqlserver' || d === 'mssql' || d === 'azuresql' || d === 'azure') {
    return 'sqlserver';
  }
  if (d === 'oracle') return 'oracle';
  if (d === 'db2') return 'db2';
  if (d === 'sqlite' || d === 'sqlite3') return 'sqlite';
  if (d === 'duckdb') return 'duckdb';
  if (d === 'clickhouse') return 'clickhouse';
  if (d === 'redshift') return 'redshift';
  return 'ansi';
}

/** Flatten control/newline characters so catalog identifiers never break out of a SQL line. */
function flattenIdentifier(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').trim();
}

/** Quote and escape an identifier for the target SQL dialect. */
export function quoteAdvisorIdentifier(dialect: string, raw: string): string {
  const name = flattenIdentifier(raw);
  const family = resolveDialectFamily(dialect);
  if (family === 'mysql-online' || family === 'clickhouse') {
    return `\`${name.replace(/`/g, '``')}\``;
  }
  if (family === 'sqlserver') {
    return `[${name.replace(/]/g, ']]')}]`;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

function qualifyName(dialect: string, schema: string | undefined, name: string): string {
  const family = resolveDialectFamily(dialect);
  const cleanSchema = (schema || '').trim();
  const quotedName = quoteAdvisorIdentifier(dialect, name);
  if (!cleanSchema || family === 'sqlite') {
    return quotedName;
  }
  // Per DIALECTS.md: Db2 stores unquoted catalog schemas in UPPERCASE, while table/index names stay exact.
  const effectiveSchema = family === 'db2' ? cleanSchema.toUpperCase() : cleanSchema;
  return `${quoteAdvisorIdentifier(dialect, effectiveSchema)}.${quotedName}`;
}

export interface AdvisorDdlPreview {
  sql: string;
  lockImpactLabel: string;
  lockImpactTone: IndexAdvisorLockTone;
}

/** Build a safe, dialect-aware DROP INDEX statement with lock-impact metadata. */
export function buildSafeDropIndexSql(opts: {
  dialect: string;
  schema?: string;
  tableName: string;
  indexName: string;
}): AdvisorDdlPreview {
  const { dialect, schema, tableName, indexName } = opts;
  const family = resolveDialectFamily(dialect);
  const qIndex = quoteAdvisorIdentifier(dialect, indexName);
  const qQualifiedIndex = qualifyName(dialect, schema, indexName);
  const qQualifiedTable = qualifyName(dialect, schema, tableName);

  switch (family) {
    case 'postgres-online':
      return {
        sql: `DROP INDEX CONCURRENTLY IF EXISTS ${qQualifiedIndex};`,
        lockImpactLabel: 'Online / Non-blocking',
        lockImpactTone: 'online',
      };
    case 'cockroach':
      return {
        sql: `DROP INDEX IF EXISTS ${qQualifiedIndex};`,
        lockImpactLabel: 'Online (native)',
        lockImpactTone: 'online',
      };
    case 'mysql-online':
      return {
        sql: `ALTER TABLE ${qQualifiedTable} DROP INDEX ${qIndex}, ALGORITHM=INPLACE, LOCK=NONE;`,
        lockImpactLabel: 'Online (INPLACE)',
        lockImpactTone: 'online',
      };
    case 'sqlserver':
      return {
        sql: `DROP INDEX ${qIndex} ON ${qQualifiedTable};`,
        lockImpactLabel: 'Metadata / Brief lock',
        lockImpactTone: 'brief',
      };
    case 'oracle':
      return {
        sql: `DROP INDEX ${qQualifiedIndex};`,
        lockImpactLabel: 'Brief / Metadata lock',
        lockImpactTone: 'brief',
      };
    case 'db2':
      return {
        sql: `DROP INDEX ${qQualifiedIndex};`,
        lockImpactLabel: 'Brief / Metadata lock',
        lockImpactTone: 'brief',
      };
    case 'sqlite':
      return {
        sql: `DROP INDEX IF EXISTS ${qIndex};`,
        lockImpactLabel: 'Exclusive / Brief lock',
        lockImpactTone: 'brief',
      };
    case 'duckdb':
      return {
        sql: `DROP INDEX IF EXISTS ${qQualifiedIndex};`,
        lockImpactLabel: 'Exclusive / Brief lock',
        lockImpactTone: 'brief',
      };
    case 'clickhouse':
      return {
        sql: `-- review: ClickHouse uses MergeTree sorting keys rather than traditional B-tree indexes.`,
        lockImpactLabel: 'Not applicable',
        lockImpactTone: 'brief',
      };
    case 'redshift':
      return {
        sql: `-- review: Redshift uses SORTKEY / DISTKEY rather than traditional B-tree indexes.`,
        lockImpactLabel: 'Not applicable',
        lockImpactTone: 'brief',
      };
    default:
      return {
        sql: `DROP INDEX IF EXISTS ${qQualifiedIndex};`,
        lockImpactLabel: 'Brief / Metadata lock',
        lockImpactTone: 'brief',
      };
  }
}

/** Build a safe, dialect-aware CREATE INDEX statement with lock-impact metadata. */
export function buildSafeCreateIndexSql(opts: {
  dialect: string;
  schema?: string;
  tableName: string;
  indexName: string;
  columns: ReadonlyArray<string>;
}): AdvisorDdlPreview {
  const { dialect, schema, tableName, indexName, columns } = opts;
  const family = resolveDialectFamily(dialect);
  const qIndex = quoteAdvisorIdentifier(dialect, indexName);
  const qQualifiedIndex = qualifyName(dialect, schema, indexName);
  const qQualifiedTable = qualifyName(dialect, schema, tableName);
  const qCols = columns.map((c) => quoteAdvisorIdentifier(dialect, c)).join(', ');

  switch (family) {
    case 'postgres-online':
      return {
        sql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${qIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Online / Non-blocking',
        lockImpactTone: 'online',
      };
    case 'cockroach':
      return {
        sql: `CREATE INDEX IF NOT EXISTS ${qIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Online (native)',
        lockImpactTone: 'online',
      };
    case 'mysql-online':
      return {
        sql: `ALTER TABLE ${qQualifiedTable} ADD INDEX ${qIndex} (${qCols}), ALGORITHM=INPLACE, LOCK=NONE;`,
        lockImpactLabel: 'Online (INPLACE)',
        lockImpactTone: 'online',
      };
    case 'sqlserver':
      return {
        sql: `CREATE INDEX ${qIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Standard lock (add WITH (ONLINE = ON) on Enterprise)',
        lockImpactTone: 'brief',
      };
    case 'oracle':
      return {
        sql: `CREATE INDEX ${qQualifiedIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Share lock (blocks writes)',
        lockImpactTone: 'blocking',
      };
    case 'db2':
      return {
        sql: `CREATE INDEX ${qQualifiedIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Share lock (blocks writes)',
        lockImpactTone: 'blocking',
      };
    case 'sqlite':
      return {
        sql: `CREATE INDEX IF NOT EXISTS ${qIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Table lock during build',
        lockImpactTone: 'blocking',
      };
    case 'duckdb':
      return {
        sql: `CREATE INDEX IF NOT EXISTS ${qIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Table lock during build',
        lockImpactTone: 'blocking',
      };
    case 'clickhouse':
      return {
        sql: `-- review: ClickHouse uses MergeTree sorting keys rather than traditional B-tree indexes.`,
        lockImpactLabel: 'Not applicable',
        lockImpactTone: 'brief',
      };
    case 'redshift':
      return {
        sql: `-- review: Redshift uses SORTKEY / DISTKEY rather than traditional B-tree indexes.`,
        lockImpactLabel: 'Not applicable',
        lockImpactTone: 'brief',
      };
    default:
      return {
        sql: `CREATE INDEX ${qIndex} ON ${qQualifiedTable} (${qCols});`,
        lockImpactLabel: 'Share lock (blocks writes)',
        lockImpactTone: 'blocking',
      };
  }
}

/** Normalize a bare column name (stripping sort direction / NULLS) for FK & PK membership checks. */
function normalizeColumnName(col: string): string {
  return col
    .trim()
    .replace(/\s+NULLS\s+(FIRST|LAST)$/i, '')
    .replace(/\s+(ASC|DESC)$/i, '')
    .replace(/^["`[]|["`\]]$/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Normalize an index key column while preserving explicit ASC/DESC and NULLS FIRST/LAST.
 * Used for duplicate and redundant-prefix comparison so `(a, b ASC)` and `(a, b DESC)` are
 * never falsely treated as duplicates.
 */
function normalizeIndexKeyPart(col: string): string {
  let rest = col.trim();
  let nulls = '';
  const nullsMatch = /\s+NULLS\s+(FIRST|LAST)$/i.exec(rest);
  if (nullsMatch) {
    nulls = `nulls_${nullsMatch[1]!.toLowerCase()}`;
    rest = rest.slice(0, nullsMatch.index).trim();
  }
  let dir = 'asc';
  const dirMatch = /\s+(ASC|DESC)$/i.exec(rest);
  if (dirMatch) {
    dir = dirMatch[1]!.toLowerCase();
    rest = rest.slice(0, dirMatch.index).trim();
  }
  const base = rest.replace(/^["`[]|["`\]]$/g, '').trim().toLowerCase();
  return `${base}|${dir}|${nulls}`;
}

function normalizeFilter(filter: string | undefined): string {
  return (filter || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function isPrefix(prefix: ReadonlyArray<string>, full: ReadonlyArray<string>): boolean {
  if (prefix.length === 0 || prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== full[i]) return false;
  }
  return true;
}

function areColumnsEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  return a.length === b.length && isPrefix(a, b);
}

function getPrimaryKeyColumns(table: TableSchema): string[] {
  if (table.primaryKey?.columns?.length) {
    return table.primaryKey.columns;
  }
  return (table.columns ?? []).filter((c) => c.primaryKey).map((c) => c.name);
}

function isPrimaryKeyIndex(table: TableSchema, index: IndexInfo): boolean {
  const pkName = table.primaryKey?.name?.trim().toLowerCase();
  const idxName = index.name.trim().toLowerCase();
  if (pkName && pkName === idxName) return true;
  if (/^pk_|_pkey$|^primary$/i.test(index.name.trim())) return true;
  const pkCols = getPrimaryKeyColumns(table).map(normalizeColumnName);
  const idxCols = (index.columns ?? []).map(normalizeColumnName);
  if (
    pkCols.length > 0 &&
    Boolean(index.unique && index.constraint) &&
    areColumnsEqual(pkCols, idxCols)
  ) {
    return true;
  }
  return false;
}

function isBackingForeignKey(table: TableSchema, index: IndexInfo): boolean {
  const idxCols = (index.columns ?? []).map(normalizeColumnName);
  if (idxCols.length === 0) return false;
  for (const fk of table.foreignKeys ?? []) {
    const fkCols = (fk.columns ?? []).map(normalizeColumnName);
    if (fkCols.length > 0 && isPrefix(fkCols, idxCols)) {
      return true;
    }
  }
  return false;
}

function sanitizeNameSegment(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'col';
}

/**
 * Deterministic, collision-safe index name for an unindexed foreign key,
 * truncated safely to 63 characters (`idx_<table>_<cols>`).
 */
export function buildSuggestedFkIndexName(
  tableName: string,
  columns: ReadonlyArray<string>,
  existingNames: ReadonlySet<string>,
): string {
  const base = `idx_${sanitizeNameSegment(tableName)}_${columns.map(sanitizeNameSegment).join('_')}`;
  const truncatedBase = base.slice(0, MAX_IDENT_LEN).replace(/_+$/, '') || 'idx_fk';
  if (!existingNames.has(truncatedBase.toLowerCase())) {
    return truncatedBase;
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tag = `_${suffix}`;
    const candidate = `${truncatedBase.slice(0, MAX_IDENT_LEN - tag.length).replace(/_+$/, '')}${tag}`;
    if (!existingNames.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return truncatedBase;
}

interface IndexedMetrics {
  scanCount: number | null;
  sizeBytes: number | null;
}

function buildMetricsLookup(
  fragmentationByKey?: IndexAdvisorInput['fragmentationByKey'],
  sizeBytesByKey?: IndexAdvisorInput['sizeBytesByKey'],
) {
  const fragMap = new Map<string, IndexAdvisorFragmentationEntry>();
  if (fragmentationByKey) {
    for (const [k, v] of Object.entries(fragmentationByKey)) {
      if (v) fragMap.set(k.toLowerCase(), v);
    }
  }
  const sizeMap = new Map<string, number>();
  if (sizeBytesByKey) {
    for (const [k, v] of Object.entries(sizeBytesByKey)) {
      if (v != null && Number.isFinite(v) && v >= 0) {
        sizeMap.set(k.toLowerCase(), v);
      }
    }
  }

  return (tableName: string, indexName: string): IndexedMetrics => {
    const key = `${tableName}::${indexName}`;
    const lowerKey = key.toLowerCase();
    const entry = fragmentationByKey?.[key] ?? fragMap.get(lowerKey);
    const rawScan = entry?.frag?.scanCount ?? entry?.scanCount ?? null;
    const scanCount = rawScan != null && Number.isFinite(rawScan) ? rawScan : null;

    const rawSize =
      entry?.sizeBytes ??
      sizeBytesByKey?.[key] ??
      sizeMap.get(lowerKey) ??
      sizeMap.get(indexName.toLowerCase()) ??
      null;
    const sizeBytes =
      rawSize != null && Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : null;

    return { scanCount, sizeBytes };
  };
}

interface IndexCandidate {
  name: string;
  columns: string[];
  normCols: string[];
  normFilter: string;
  unique: boolean;
  constraint: boolean;
  isPrimary: boolean;
  syntheticPk: boolean;
}

const SEVERITY_ORDER: Record<IndexAdvisorSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

const KIND_ORDER: Record<IndexAdvisorFindingKind, number> = {
  'missing-fk': 0,
  duplicate: 1,
  unused: 2,
};

/**
 * Analyze schema metadata and optional usage/size metrics to produce categorized
 * Safe Index Advisor findings with dialect-aware DDL previews.
 */
export function analyzeIndexes(input: IndexAdvisorInput): IndexAdvisorResult {
  const dialect = (input.dialect || '').trim();
  const family = resolveDialectFamily(dialect);
  if (family === 'redshift' || family === 'clickhouse') {
    return {
      dialect,
      findings: [],
      summary: {
        total: 0,
        unusedCount: 0,
        duplicateCount: 0,
        missingFkCount: 0,
        reclaimableBytes: 0,
        hasSizeData: false,
        hasUsageStats: false,
      },
      unsupportedReason:
        family === 'redshift'
          ? 'Redshift uses SORTKEY and DISTKEY table design rather than traditional B-tree indexes — Safe Index Advisor DDL recommendations are not applicable.'
          : 'ClickHouse uses MergeTree sorting keys rather than traditional B-tree indexes or foreign keys — Safe Index Advisor DDL recommendations are not applicable.',
    };
  }

  const schema = input.schema?.trim() || undefined;
  const lookupMetrics = buildMetricsLookup(input.fragmentationByKey, input.sizeBytesByKey);

  const findings: IndexAdvisorFinding[] = [];
  let hasUsageStats = false;

  const catalogTables = (input.tables ?? []).filter(
    (t) => t.objectType === 'TABLE' || t.objectType === 'MQT',
  );

  for (const table of catalogTables) {
    const indices = table.indices ?? [];
    const pkColsRaw = getPrimaryKeyColumns(table);
    const pkColsNorm = pkColsRaw.map(normalizeColumnName);

    // 1. Unused indexes (non-PK, non-unique, non-FK-backing, scanCount === 0)
    for (const index of indices) {
      const metrics = lookupMetrics(table.name, index.name);
      if (metrics.scanCount != null) {
        hasUsageStats = true;
      }
      const isPk = isPrimaryKeyIndex(table, index);
      if (isPk || index.unique || index.constraint) continue;
      if (isBackingForeignKey(table, index)) continue;
      if (metrics.scanCount !== 0) continue;

      const ddl = buildSafeDropIndexSql({
        dialect,
        schema,
        tableName: table.name,
        indexName: index.name,
      });
      const colsLabel = index.columns.length > 0 ? `(${index.columns.join(', ')})` : '(expression)';
      findings.push({
        id: `unused::${table.name}::${index.name}`,
        kind: 'unused',
        severity:
          metrics.sizeBytes != null && metrics.sizeBytes >= TEN_MB ? 'high' : 'medium',
        tableName: table.name,
        indexName: index.name,
        rowKey: `${table.name}::${index.name}`,
        columns: [...index.columns],
        title: `Unused index ${index.name}`,
        explanation: `0 index scans recorded since statistics were last reset. Non-unique index on ${table.name} ${colsLabel} adds write overhead on every INSERT, UPDATE, and DELETE.`,
        reclaimableBytes: metrics.sizeBytes,
        scanCount: 0,
        sql: ddl.sql,
        lockImpactLabel: ddl.lockImpactLabel,
        lockImpactTone: ddl.lockImpactTone,
        isConstraintBacked: Boolean(index.constraint),
      });
    }

    // 2. Duplicate & Redundant Prefix indexes (works across all 14 SQL engines)
    const pkKeyParts = pkColsRaw.map(normalizeIndexKeyPart);
    const candidates: IndexCandidate[] = indices
      .filter((idx) => (idx.columns?.length ?? 0) > 0)
      .map((idx) => ({
        name: idx.name,
        columns: [...idx.columns],
        normCols: idx.columns.map(normalizeIndexKeyPart),
        normFilter: normalizeFilter(idx.filter),
        unique: Boolean(idx.unique),
        constraint: Boolean(idx.constraint),
        isPrimary: isPrimaryKeyIndex(table, idx),
        syntheticPk: false,
      }));

    // Include PK as a covering candidate if the catalog didn't also emit it in table.indices.
    if (
      pkKeyParts.length > 0 &&
      !candidates.some((c) => c.isPrimary && areColumnsEqual(c.normCols, pkKeyParts))
    ) {
      candidates.push({
        name: table.primaryKey?.name || 'PRIMARY KEY',
        columns: [...pkColsRaw],
        normCols: pkKeyParts,
        normFilter: '',
        unique: true,
        constraint: true,
        isPrimary: true,
        syntheticPk: true,
      });
    }

    for (let i = 0; i < candidates.length; i += 1) {
      const target = candidates[i]!;
      // Never flag synthetic PK, actual PK, or constraint-backed indexes.
      if (target.syntheticPk || target.isPrimary || target.constraint) continue;

      let covering: IndexCandidate | null = null;
      let reason: DuplicateReason | null = null;

      for (let j = 0; j < candidates.length; j += 1) {
        if (i === j) continue;
        const other = candidates[j]!;
        if (other.name.toLowerCase() === target.name.toLowerCase()) continue;
        // Partial/filtered indexes must have matching WHERE predicates to be considered equivalent/redundant.
        if (target.normFilter !== other.normFilter) continue;

        const isExact = areColumnsEqual(target.normCols, other.normCols);
        const isStrictPrefix =
          target.normCols.length < other.normCols.length &&
          isPrefix(target.normCols, other.normCols);

        if (isExact) {
          // Never flag a unique index as redundant to a non-unique index.
          if (target.unique && !other.unique && !other.isPrimary) continue;
          // When both have identical uniqueness (and neither is PK/constraint), break ties
          // deterministically so only one of the duplicate pair is flagged.
          const targetPriority = (target.isPrimary ? 4 : 0) + (target.constraint ? 2 : 0) + (target.unique ? 1 : 0);
          const otherPriority = (other.isPrimary ? 4 : 0) + (other.constraint ? 2 : 0) + (other.unique ? 1 : 0);
          if (otherPriority < targetPriority) continue;
          if (otherPriority === targetPriority) {
            const cmp = other.name.toLowerCase().localeCompare(target.name.toLowerCase());
            if (cmp > 0 || (cmp === 0 && j > i)) continue;
          }
          // Prefer exact match over prefix; prefer higher-priority (PK/unique) covering index.
          if (
            !covering ||
            reason === 'prefix' ||
            (other.isPrimary && !covering.isPrimary) ||
            (other.unique && !covering.unique)
          ) {
            covering = other;
            reason = 'exact';
          }
        } else if (isStrictPrefix) {
          // Never flag a unique index as a redundant prefix of a wider index!
          if (target.unique) continue;
          if (reason === 'exact') continue;
          if (
            !covering ||
            other.isPrimary && !covering.isPrimary ||
            (other.isPrimary === covering.isPrimary && other.normCols.length < covering.normCols.length)
          ) {
            covering = other;
            reason = 'prefix';
          }
        }
      }

      if (covering && reason) {
        const metrics = lookupMetrics(table.name, target.name);
        const ddl = buildSafeDropIndexSql({
          dialect,
          schema,
          tableName: table.name,
          indexName: target.name,
        });
        const coveringColsStr = covering.columns.join(', ');
        const targetColsStr = target.columns.join(', ');
        findings.push({
          id: `duplicate::${table.name}::${target.name}`,
          kind: 'duplicate',
          severity: reason === 'exact' ? 'high' : 'medium',
          tableName: table.name,
          indexName: target.name,
          rowKey: `${table.name}::${target.name}`,
          columns: [...target.columns],
          title:
            reason === 'exact'
              ? `Exact duplicate index ${target.name}`
              : `Redundant prefix index ${target.name}`,
          explanation:
            reason === 'exact'
              ? `Exact duplicate of ${covering.name} (${coveringColsStr}). Dropping it saves storage and reduces write overhead without losing query coverage.`
              : `Covered by ${covering.name} (${coveringColsStr}). Leading columns (${targetColsStr}) are already a left-prefix of ${covering.name}.`,
          coveredBy: covering.name,
          coveredByColumns: [...covering.columns],
          duplicateReason: reason,
          reclaimableBytes: metrics.sizeBytes,
          sql: ddl.sql,
          lockImpactLabel: ddl.lockImpactLabel,
          lockImpactTone: ddl.lockImpactTone,
          isConstraintBacked: false,
        });
      }
    }

    // 3. Unindexed Foreign Keys (works across all 14 SQL engines)
    const existingIndexNames = new Set(indices.map((idx) => idx.name.toLowerCase()));
    const nonPartialIndexes = indices.filter(
      (idx) => !normalizeFilter(idx.filter) && (idx.columns?.length ?? 0) > 0,
    );

    for (const fk of table.foreignKeys ?? []) {
      const fkColsRaw = fk.columns ?? [];
      const fkColsNorm = fkColsRaw.map(normalizeColumnName);
      if (fkColsNorm.length === 0) continue;

      const coveredByPk = pkColsNorm.length >= fkColsNorm.length && isPrefix(fkColsNorm, pkColsNorm);
      const coveredByIndex = nonPartialIndexes.some((idx) =>
        isPrefix(fkColsNorm, idx.columns.map(normalizeColumnName)),
      );
      if (coveredByPk || coveredByIndex) continue;

      const suggestedName = buildSuggestedFkIndexName(table.name, fkColsRaw, existingIndexNames);
      existingIndexNames.add(suggestedName.toLowerCase());

      const ddl = buildSafeCreateIndexSql({
        dialect,
        schema,
        tableName: table.name,
        indexName: suggestedName,
        columns: fkColsRaw,
      });

      findings.push({
        id: `missing-fk::${table.name}::${suggestedName}`,
        kind: 'missing-fk',
        severity: 'high',
        tableName: table.name,
        indexName: suggestedName,
        rowKey: `${table.name}::${suggestedName}`,
        columns: [...fkColsRaw],
        title: `Unindexed foreign key ${fk.name}`,
        explanation: `Foreign key ${fk.name} on ${table.name} (${fkColsRaw.join(', ')}) → ${fk.referencedTable} has no supporting index. Parent DELETE/UPDATE checks and joins may cause full table scans.`,
        foreignKeyName: fk.name,
        referencedTable: fk.referencedTable,
        reclaimableBytes: null,
        sql: ddl.sql,
        lockImpactLabel: ddl.lockImpactLabel,
        lockImpactTone: ddl.lockImpactTone,
      });
    }
  }

  findings.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const kindDiff = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    if (kindDiff !== 0) return kindDiff;
    const sizeDiff = (b.reclaimableBytes ?? -1) - (a.reclaimableBytes ?? -1);
    if (sizeDiff !== 0) return sizeDiff;
    const tblDiff = a.tableName.localeCompare(b.tableName);
    if (tblDiff !== 0) return tblDiff;
    return a.indexName.localeCompare(b.indexName);
  });

  // Deduplicate reclaimable bytes when an index appears in both 'unused' and 'duplicate'.
  const reclaimableByRowKey = new Map<string, number>();
  let unusedCount = 0;
  let duplicateCount = 0;
  let missingFkCount = 0;

  for (const f of findings) {
    if (f.kind === 'unused') unusedCount += 1;
    else if (f.kind === 'duplicate') duplicateCount += 1;
    else if (f.kind === 'missing-fk') missingFkCount += 1;

    if (f.reclaimableBytes != null && f.reclaimableBytes > 0) {
      const prev = reclaimableByRowKey.get(f.rowKey.toLowerCase()) ?? 0;
      if (f.reclaimableBytes > prev) {
        reclaimableByRowKey.set(f.rowKey.toLowerCase(), f.reclaimableBytes);
      }
    }
  }

  let reclaimableBytes = 0;
  for (const bytes of reclaimableByRowKey.values()) {
    reclaimableBytes += bytes;
  }

  return {
    dialect,
    findings,
    summary: {
      total: findings.length,
      unusedCount,
      duplicateCount,
      missingFkCount,
      reclaimableBytes,
      hasSizeData: reclaimableBytes > 0,
      hasUsageStats,
    },
  };
}
