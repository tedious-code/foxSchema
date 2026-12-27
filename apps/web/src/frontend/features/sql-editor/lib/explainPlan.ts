/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure helpers for 1-click EXPLAIN / safe read-only EXPLAIN ANALYZE query
 * construction, execution-plan parsing, cost/time heat analysis, join &
 * subquery classification, hotspot ranking, and SQL highlight span mapping.
 *
 * Safety invariant: `buildExplainSql` refuses empty input, write/DDL/transaction
 * statements, data-modifying CTEs, and raw `EXPLAIN ANALYZE` pasted into the
 * SQL text. Explicit opt-in `{ analyze: true }` is only permitted for
 * validated read-only queries on engines that support `EXPLAIN ANALYZE`.
 */
import { dialectFamily } from '@foxschema/ui-shared';
import type { SqlStatementResult } from '@/shared/api/sqlApi';
import { firstKeyword, isTransactionControl, isWriteStatement } from '@/shared/lib/sql-splitter';

export type ExplainWarningKind =
  | 'seq-scan'
  | 'full-scan'
  | 'temp-sort'
  | 'costly-join'
  | 'correlated-subquery'
  | 'costly-subquery';

export type ExplainNodeCategory = 'join' | 'subquery' | 'scan' | 'sort' | 'aggregate' | 'other';

export type ExplainHeat = 'hot' | 'warm' | 'normal';

export interface ExplainPlanNode {
  id: string;
  label: string;
  relation?: string;
  indexName?: string;
  cost?: string;
  rows?: number;
  warning?: ExplainWarningKind;
  warningText?: string;
  isIndexScan?: boolean;
  details?: string;
  category?: ExplainNodeCategory;
  heat?: ExplainHeat;
  totalCostNum?: number;
  selfCostNum?: number;
  costPct?: number;
  actualMs?: number;
  timePct?: number;
  actualRows?: number;
  actualLoops?: number;
  rowEstimateMismatch?: boolean;
  tuningTip?: string;
  children: ExplainPlanNode[];
}

export interface ExplainHotspot {
  nodeId: string;
  title: string;
  category: ExplainNodeCategory;
  heat: 'hot' | 'warm';
  metricLabel: string;
  reason: string;
  tuningTip: string;
  relation?: string;
  sqlNeedle?: string;
}

export interface SqlHighlightSpan {
  start: number;
  end: number;
  heat: 'hot' | 'warm';
  nodeId: string;
  label: string;
}

export interface ParsedExplainPlan {
  dialect: string;
  nodes: ExplainPlanNode[];
  rawText: string;
  analyzed?: boolean;
  hotspots: ExplainHotspot[];
  summary: {
    totalCost?: string;
    estRows?: number;
    warningCount: number;
    indexScanCount: number;
    actualTotalMs?: number;
    joinCount: number;
    subqueryCount: number;
  };
}

const READ_ONLY_ERROR = 'Explain only runs read-only SELECT queries.';
const EXPLAIN_ANALYZE_ERROR =
  'EXPLAIN ANALYZE is not allowed in 1-click Explain because it executes the query.';

/**
 * Return true when the dialect supports safe read-only `EXPLAIN ANALYZE`
 * with actual execution timing.
 */
export function supportsExplainAnalyze(dialect: string): boolean {
  const normalized = (dialect || '').trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === 'duckdb') return true;
  // MariaDB spells it ANALYZE <stmt>; CockroachDB and TiDB have no plan this
  // parser can time (no FORMAT JSON).
  if (['redshift', 'tidb', 'mariadb', 'cockroachdb'].includes(normalized)) return false;
  const family = dialectFamily(normalized);
  return family === 'postgres' || family === 'mysql';
}

/**
 * Strip leading SQL line comments (`-- ...`) and block comments (`/* ... *\/`)
 * so prefix checks cannot be bypassed or confused by comments before `EXPLAIN`.
 */
function stripLeadingComments(sql: string): string {
  let rest = sql.trimStart();
  while (rest.length > 0) {
    if (rest.startsWith('--')) {
      const nl = rest.indexOf('\n');
      rest = nl === -1 ? '' : rest.slice(nl + 1).trimStart();
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/');
      if (end === -1) return '';
      rest = rest.slice(end + 2).trimStart();
    } else {
      break;
    }
  }
  return rest;
}

/**
 * If `sql` already starts with `EXPLAIN`, check for `ANALYZE` (always refused)
 * and strip the read-only `EXPLAIN ...` wrapper so the inner statement can be
 * validated and wrapped in the dialect's canonical EXPLAIN form.
 */
function unwrapLeadingExplain(sql: string): { sql: string } | { error: string } {
  const withoutComments = stripLeadingComments(sql);
  if (!/^explain\b/i.test(withoutComments)) {
    return { sql };
  }

  // Refuse `EXPLAIN ANALYZE ...`, `EXPLAIN (ANALYZE ...) ...`, `EXPLAIN ANALYSE ...`.
  if (
    /^explain\s+(?:analy[sz]e\b|verbose\s+analy[sz]e\b)/i.test(withoutComments) ||
    /^explain\s*\([^)]*\banaly[sz]e\b[^)]*\)/i.test(withoutComments)
  ) {
    return { error: EXPLAIN_ANALYZE_ERROR };
  }

  // Strip known read-only EXPLAIN prefixes:
  //   EXPLAIN (FORMAT JSON, ...) <stmt>
  //   EXPLAIN FORMAT=JSON <stmt>
  //   EXPLAIN QUERY PLAN <stmt>
  //   EXPLAIN PLAN [FOR] <stmt>
  //   EXPLAIN [EXTENDED | PARTITIONS | TREE | VERBOSE] <stmt>
  let inner = withoutComments.replace(/^explain\b\s*/i, '');
  if (inner.startsWith('(')) {
    const closeIdx = inner.indexOf(')');
    if (closeIdx !== -1) {
      inner = inner.slice(closeIdx + 1).trimStart();
    }
  } else {
    inner = inner.replace(/^query\s+plan\b\s*/i, '');
    if (/^plan\b/i.test(inner)) {
      inner = inner.replace(/^plan\b\s*/i, '').replace(/^for\b\s*/i, '');
    }
    inner = inner
      .replace(/^format\s*=\s*\w+\s*/i, '')
      .replace(/^(?:extended|partitions|verbose)\b\s*/i, '');
  }

  return { sql: inner.trim() };
}

/**
 * Build a safe, read-only EXPLAIN (or opt-in EXPLAIN ANALYZE) statement for
 * the given SQL and dialect.
 *
 * Refuses empty statements, write/DDL/transaction statements, data-modifying
 * CTEs, raw `EXPLAIN ANALYZE` in user SQL, and unsupported dialects.
 */
export function buildExplainSql(
  sql: string,
  dialect: string,
  opts?: { analyze?: boolean }
): { sql: string } | { error: string } {
  const normalized = (dialect || '').trim().toLowerCase();
  const trimmed = sql.trim().replace(/;+\s*$/, '').trim();

  if (!trimmed || !stripLeadingComments(trimmed) || !firstKeyword(trimmed)) {
    return { error: READ_ONLY_ERROR };
  }

  // Unwrap any leading read-only EXPLAIN (and explicitly refuse EXPLAIN ANALYZE).
  const unwrapped = unwrapLeadingExplain(trimmed);
  if ('error' in unwrapped) return unwrapped;
  const clean = unwrapped.sql;

  if (!clean || !stripLeadingComments(clean) || !firstKeyword(clean)) {
    return { error: READ_ONLY_ERROR };
  }

  if (isWriteStatement(clean, normalized) || isTransactionControl(clean)) {
    return { error: READ_ONLY_ERROR };
  }

  const family = dialectFamily(normalized);

  if (opts?.analyze) {
    if (!supportsExplainAnalyze(normalized)) {
      return {
        error: `Actual execution timing (EXPLAIN ANALYZE) is not supported for ${normalized || dialect}.`,
      };
    }
    if (family === 'postgres') {
      return { sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${clean}` };
    }
    if (family === 'mysql' || normalized === 'duckdb') {
      return { sql: `EXPLAIN ANALYZE ${clean}` };
    }
  }

  // Plain text plans: DuckDB has no QUERY PLAN form, CockroachDB and TiDB no FORMAT JSON.
  if (['redshift', 'duckdb', 'cockroachdb', 'tidb'].includes(normalized)) {
    return { sql: `EXPLAIN ${clean}` };
  }
  if (normalized === 'clickhouse') {
    return { sql: `EXPLAIN PLAN ${clean}` };
  }
  if (normalized === 'sqlite') {
    return { sql: `EXPLAIN QUERY PLAN ${clean}` };
  }

  if (family === 'postgres') {
    return { sql: `EXPLAIN (FORMAT JSON) ${clean}` };
  }
  if (family === 'mysql') {
    return { sql: `EXPLAIN FORMAT=JSON ${clean}` };
  }

  return { error: `1-click EXPLAIN is not supported for ${normalized || dialect} yet.` };
}

/* -------------------------------------------------------------------------- */
/* Parsing & numeric helpers                                                  */
/* -------------------------------------------------------------------------- */

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function extractJsonPayload(rows: readonly unknown[][]): unknown {
  if (rows.length === 0) return null;
  const firstCell = rows[0]?.[0];
  if (typeof firstCell === 'object' && firstCell !== null) {
    return firstCell;
  }
  const combined = rows
    .map((row) => (row[0] === null || row[0] === undefined ? '' : String(row[0])))
    .join('\n')
    .trim();
  if (!combined) return null;
  try {
    return JSON.parse(combined);
  } catch {
    return null;
  }
}

function hasRowEstimateMismatch(estRows?: number, actualRows?: number): boolean {
  if (estRows === undefined || actualRows === undefined) return false;
  if (Math.abs(actualRows - estRows) < 100) return false;
  const low = Math.max(1, Math.min(estRows, actualRows));
  const high = Math.max(estRows, actualRows);
  return high / low >= 10;
}

/* -------------------------------------------------------------------------- */
/* Postgres / CockroachDB / YugabyteDB JSON parser                            */
/* -------------------------------------------------------------------------- */

const PG_INDEX_SCAN_TYPES = new Set([
  'Index Scan',
  'Index Only Scan',
  'Bitmap Index Scan',
]);

const PG_JOIN_TYPES = new Set(['Nested Loop', 'Hash Join', 'Merge Join']);

const PG_SUBQUERY_TYPES = new Set([
  'SubPlan',
  'InitPlan',
  'Subquery Scan',
  'CTE Scan',
  'Materialize',
]);

const PG_SCAN_TYPES = new Set([
  'Seq Scan',
  'Index Scan',
  'Index Only Scan',
  'Bitmap Index Scan',
  'Bitmap Heap Scan',
  'Tid Scan',
  'Tid Range Scan',
  'Foreign Scan',
  'Function Scan',
  'Values Scan',
  'Sample Scan',
]);

const PG_SORT_TYPES = new Set(['Sort', 'Incremental Sort']);

const PG_AGG_TYPES = new Set([
  'Aggregate',
  'HashAggregate',
  'GroupAggregate',
  'MixedAggregate',
  'Group',
  'WindowAgg',
  'Unique',
]);

function classifyPgNode(nodeType: string, parentRel?: string): ExplainNodeCategory {
  if (parentRel === 'SubPlan' || parentRel === 'InitPlan' || PG_SUBQUERY_TYPES.has(nodeType)) {
    return 'subquery';
  }
  if (PG_JOIN_TYPES.has(nodeType) || nodeType.endsWith(' Join')) {
    return 'join';
  }
  if (PG_SCAN_TYPES.has(nodeType) || nodeType.endsWith(' Scan')) {
    return 'scan';
  }
  if (PG_SORT_TYPES.has(nodeType)) {
    return 'sort';
  }
  if (PG_AGG_TYPES.has(nodeType)) {
    return 'aggregate';
  }
  return 'other';
}

/**
 * A SubPlan runs once per outer row, unless PostgreSQL hashes it (`NOT IN
 * (SELECT …)`): then it runs once, and the parent's condition says "hashed".
 */
function runsPerOuterRow(
  subplanName: string | undefined,
  loops: number | undefined,
  parent: Record<string, unknown> | undefined
): boolean {
  if (loops !== undefined) return loops > 1;
  if (!subplanName || !parent) return true;
  return !Object.values(parent).some(
    (value) => typeof value === 'string' && value.includes(`hashed ${subplanName}`)
  );
}

function parsePgPlanNode(
  raw: Record<string, unknown>,
  id: string,
  parent?: Record<string, unknown>
): ExplainPlanNode {
  const nodeType = asNonEmptyString(raw['Node Type']) ?? 'Plan Node';
  const parentRel = asNonEmptyString(raw['Parent Relationship']);
  const subplanName = asNonEmptyString(raw['Subplan Name']);
  const relation = asNonEmptyString(raw['Relation Name']);
  const indexName = asNonEmptyString(raw['Index Name']);
  const startupCost = asFiniteNumber(raw['Startup Cost']);
  const totalCost = asFiniteNumber(raw['Total Cost']);
  const cost =
    startupCost !== undefined && totalCost !== undefined
      ? `${startupCost.toFixed(2)}..${totalCost.toFixed(2)}`
      : totalCost !== undefined
        ? totalCost.toFixed(2)
        : undefined;
  const rows = asFiniteNumber(raw['Plan Rows']);

  const actualTotalTime = asFiniteNumber(raw['Actual Total Time']);
  const actualRows = asFiniteNumber(raw['Actual Rows']);
  const actualLoops = asFiniteNumber(raw['Actual Loops']);
  const actualMs =
    actualTotalTime !== undefined
      ? round2(actualTotalTime * (actualLoops !== undefined && actualLoops > 0 ? actualLoops : 1))
      : undefined;

  const filter = asNonEmptyString(raw['Filter']);
  const category = classifyPgNode(nodeType, parentRel);

  let warning: ExplainWarningKind | undefined;
  let warningText: string | undefined;
  let tuningTip: string | undefined;

  if (
    (parentRel === 'SubPlan' && runsPerOuterRow(subplanName, actualLoops, parent)) ||
    (nodeType === 'SubPlan' && (Boolean(filter) || (actualLoops !== undefined && actualLoops > 1)))
  ) {
    warning = 'correlated-subquery';
    warningText = subplanName
      ? `Correlated subquery (${subplanName}) re-executes per outer row`
      : 'Correlated subquery re-executes per outer row';
    tuningTip =
      'Correlated subquery runs repeatedly per outer row — rewrite as a JOIN or pre-aggregated CTE.';
  } else if (
    nodeType === 'SubPlan' ||
    nodeType === 'InitPlan' ||
    parentRel === 'SubPlan' ||
    parentRel === 'InitPlan' ||
    nodeType === 'Subquery Scan' ||
    nodeType === 'CTE Scan' ||
    nodeType === 'Materialize'
  ) {
    warning = 'costly-subquery';
    warningText = subplanName
      ? `Subquery / CTE materialization (${subplanName})`
      : `${nodeType} materializes intermediate rows`;
    tuningTip = 'Review whether this subquery/CTE can be flattened into a JOIN or indexed.';
  } else if (nodeType === 'Seq Scan') {
    warning = 'seq-scan';
    warningText = relation
      ? `Sequential scan on ${relation}`
      : 'Sequential scan reads the entire table';
  } else if (nodeType === 'Sort' || nodeType === 'Incremental Sort') {
    warning = 'temp-sort';
    warningText = 'Requires sorting rows';
  }

  const isIndexScan = PG_INDEX_SCAN_TYPES.has(nodeType) ? true : undefined;

  const detailParts: string[] = [];
  if (subplanName) detailParts.push(`Subplan: ${subplanName}`);
  const joinType = asNonEmptyString(raw['Join Type']);
  if (joinType) detailParts.push(`Join: ${joinType}`);
  const indexCond = asNonEmptyString(raw['Index Cond']);
  if (indexCond) detailParts.push(`Index Cond: ${indexCond}`);
  if (filter) detailParts.push(`Filter: ${filter}`);
  const hashCond = asNonEmptyString(raw['Hash Cond']);
  if (hashCond) detailParts.push(`Hash Cond: ${hashCond}`);
  const mergeCond = asNonEmptyString(raw['Merge Cond']);
  if (mergeCond) detailParts.push(`Merge Cond: ${mergeCond}`);
  if (Array.isArray(raw['Sort Key']) && raw['Sort Key'].length > 0) {
    detailParts.push(`Sort Key: ${raw['Sort Key'].map(String).join(', ')}`);
  }
  const sharedHit = asFiniteNumber(raw['Shared Hit Blocks']);
  const sharedRead = asFiniteNumber(raw['Shared Read Blocks']);
  if (sharedHit !== undefined || sharedRead !== undefined) {
    detailParts.push(`Buffers: hit=${sharedHit ?? 0} read=${sharedRead ?? 0}`);
  }

  const rawPlans = Array.isArray(raw['Plans']) ? raw['Plans'] : [];
  const children: ExplainPlanNode[] = [];
  rawPlans.forEach((child, idx) => {
    const childRec = asRecord(child);
    if (childRec) children.push(parsePgPlanNode(childRec, `${id}-${idx}`, raw));
  });

  return {
    id,
    label: nodeType,
    category,
    ...(relation ? { relation } : {}),
    ...(indexName ? { indexName } : {}),
    ...(cost ? { cost } : {}),
    ...(totalCost !== undefined ? { totalCostNum: totalCost } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(actualMs !== undefined ? { actualMs } : {}),
    ...(actualRows !== undefined ? { actualRows } : {}),
    ...(actualLoops !== undefined ? { actualLoops } : {}),
    ...(warning ? { warning, warningText } : {}),
    ...(tuningTip ? { tuningTip } : {}),
    ...(isIndexScan ? { isIndexScan } : {}),
    ...(detailParts.length > 0 ? { details: detailParts.join(' · ') } : {}),
    children,
  };
}

function tryParsePostgresJson(dialect: string, rows: readonly unknown[][]): ParsedExplainPlan | null {
  const payload = extractJsonPayload(rows);
  if (!payload) return null;

  const entries = Array.isArray(payload) ? payload : [payload];
  const nodes: ExplainPlanNode[] = [];
  let executionTimeMs: number | undefined;

  entries.forEach((entry, idx) => {
    const rec = asRecord(entry);
    const plan = rec ? asRecord(rec['Plan']) : null;
    if (plan) {
      nodes.push(parsePgPlanNode(plan, `pg-${idx}`));
    }
    const execTime = rec ? asFiniteNumber(rec['Execution Time']) : undefined;
    if (execTime !== undefined) {
      executionTimeMs = executionTimeMs === undefined ? execTime : round2(executionTimeMs + execTime);
    }
  });

  if (nodes.length === 0) return null;

  const root = nodes[0]!;
  return finalizeExplainPlan(dialect, nodes, JSON.stringify(payload, null, 2), {
    totalCostStr: root.cost,
    totalCostNum: root.totalCostNum,
    estRows: root.rows,
    actualTotalMs: executionTimeMs,
  });
}

/* -------------------------------------------------------------------------- */
/* MySQL / MariaDB / TiDB JSON parser                                         */
/* -------------------------------------------------------------------------- */

const MYSQL_INDEX_ACCESS_TYPES = new Set([
  'ref',
  'eq_ref',
  'range',
  'const',
  'index',
  'system',
  'index_merge',
  'ref_or_null',
]);

function parseMysqlSubqueryEntry(
  subRec: Record<string, unknown>,
  id: string,
  defaultLabel: string
): ExplainPlanNode | null {
  const subBlock = asRecord(subRec['query_block']);
  if (!subBlock) return null;
  const isDependent = subRec['dependent'] === true;
  const subChildren = parseMysqlQueryBlockChildren(subBlock, `${id}-c`);
  const costInfo = asRecord(subBlock['cost_info']);
  const queryCostNum = asFiniteNumber(costInfo?.['query_cost']);
  const queryCost =
    asNonEmptyString(costInfo?.['query_cost']) ??
    (queryCostNum !== undefined ? String(queryCostNum) : undefined);

  return {
    id,
    label: isDependent ? 'Correlated Subquery' : defaultLabel,
    category: 'subquery',
    ...(queryCost ? { cost: queryCost } : {}),
    ...(queryCostNum !== undefined ? { totalCostNum: queryCostNum } : {}),
    warning: isDependent ? 'correlated-subquery' : 'costly-subquery',
    warningText: isDependent
      ? 'Dependent (correlated) subquery re-executes per outer row'
      : `${defaultLabel} execution`,
    tuningTip: isDependent
      ? 'Dependent subquery runs per outer row — rewrite as a JOIN or derived table.'
      : 'Review whether this subquery can be flattened into a JOIN or indexed.',
    children: subChildren,
  };
}

function parseMysqlTableNode(table: Record<string, unknown>, id: string): ExplainPlanNode {
  const tableName = asNonEmptyString(table['table_name']);
  const accessType = asNonEmptyString(table['access_type']);
  const indexName = asNonEmptyString(table['key']);
  const rows =
    asFiniteNumber(table['rows_examined_per_scan']) ??
    asFiniteNumber(table['rows_produced_per_join']) ??
    asFiniteNumber(table['rows']);

  const costInfo = asRecord(table['cost_info']);
  const prefixCostNum = asFiniteNumber(costInfo?.['prefix_cost']);
  const readCostNum = asFiniteNumber(costInfo?.['read_cost']);
  const totalCostNum = prefixCostNum ?? readCostNum;
  const prefixCost =
    asNonEmptyString(costInfo?.['prefix_cost']) ??
    (prefixCostNum !== undefined ? String(prefixCostNum) : undefined);
  const readCost =
    asNonEmptyString(costInfo?.['read_cost']) ??
    (readCostNum !== undefined ? String(readCostNum) : undefined);
  const cost = prefixCost ?? readCost;

  const accessLower = accessType?.toLowerCase();
  const usesFilesort = table['using_filesort'] === true;

  let warning: ExplainWarningKind | undefined;
  let warningText: string | undefined;
  if (accessLower === 'all') {
    warning = 'full-scan';
    warningText = tableName
      ? `Full table scan on ${tableName} (access_type: ALL)`
      : 'Full table scan (access_type: ALL)';
  } else if (usesFilesort) {
    warning = 'temp-sort';
    warningText = 'Filesort required';
  }

  const isIndexScan =
    accessLower !== undefined && MYSQL_INDEX_ACCESS_TYPES.has(accessLower) ? true : undefined;

  const detailParts: string[] = [];
  if (accessType) detailParts.push(`Access: ${accessType}`);
  if (table['using_index'] === true) detailParts.push('Using index');
  if (usesFilesort) detailParts.push('Using filesort');
  if (table['using_temporary_table'] === true) detailParts.push('Using temporary');
  const attachedCond = asNonEmptyString(table['attached_condition']);
  if (attachedCond) detailParts.push(`Condition: ${attachedCond}`);

  const children: ExplainPlanNode[] = [];
  const materialized = asRecord(table['materialized_from_subquery']);
  if (materialized) {
    const matNode = parseMysqlSubqueryEntry(materialized, `${id}-mat`, 'Materialized Subquery');
    if (matNode) children.push(matNode);
  }
  const subqueries = Array.isArray(table['attached_subqueries'])
    ? table['attached_subqueries']
    : [];
  subqueries.forEach((sub, idx) => {
    const subRec = asRecord(sub);
    if (!subRec) return;
    const subNode = parseMysqlSubqueryEntry(subRec, `${id}-sub-${idx}`, 'Attached Subquery');
    if (subNode) children.push(subNode);
  });

  const label = accessType
    ? `${accessType === 'ALL' ? 'Full Table Scan' : `Access (${accessType})`}${tableName ? `: ${tableName}` : ''}`
    : tableName
      ? `Table: ${tableName}`
      : 'Table Scan';

  return {
    id,
    label,
    category: 'scan',
    ...(tableName ? { relation: tableName } : {}),
    ...(indexName ? { indexName } : {}),
    ...(cost ? { cost } : {}),
    ...(totalCostNum !== undefined ? { totalCostNum } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(warning ? { warning, warningText } : {}),
    ...(isIndexScan ? { isIndexScan } : {}),
    ...(detailParts.length > 0 ? { details: detailParts.join(' · ') } : {}),
    children,
  };
}

function parseMysqlOperation(
  op: Record<string, unknown>,
  label: string,
  category: ExplainNodeCategory,
  id: string
): ExplainPlanNode {
  const usesFilesort = op['using_filesort'] === true;
  const usesTemp = op['using_temporary_table'] === true;
  const costInfo = asRecord(op['cost_info']);
  const sortCostNum = asFiniteNumber(costInfo?.['sort_cost']);
  const sortCost =
    asNonEmptyString(costInfo?.['sort_cost']) ??
    (sortCostNum !== undefined ? String(sortCostNum) : undefined);

  const detailParts: string[] = [];
  if (usesFilesort) detailParts.push('Using filesort');
  if (usesTemp) detailParts.push('Using temporary');

  const children = parseMysqlQueryBlockChildren(op, `${id}-c`);

  return {
    id,
    label: usesFilesort ? `${label} (filesort)` : label,
    category,
    ...(sortCost ? { cost: sortCost } : {}),
    ...(sortCostNum !== undefined ? { totalCostNum: sortCostNum } : {}),
    ...(usesFilesort
      ? { warning: 'temp-sort' as const, warningText: 'Filesort required' }
      : {}),
    ...(detailParts.length > 0 ? { details: detailParts.join(' · ') } : {}),
    children,
  };
}

function parseMysqlQueryBlockChildren(
  block: Record<string, unknown>,
  prefix: string
): ExplainPlanNode[] {
  const children: ExplainPlanNode[] = [];
  let idx = 0;

  const ordering = asRecord(block['ordering_operation']);
  if (ordering) {
    children.push(parseMysqlOperation(ordering, 'Sort', 'sort', `${prefix}-${idx++}`));
  }

  const grouping = asRecord(block['grouping_operation']);
  if (grouping) {
    children.push(parseMysqlOperation(grouping, 'Group', 'aggregate', `${prefix}-${idx++}`));
  }

  const duplicates = asRecord(block['duplicates_removal']);
  if (duplicates) {
    children.push(parseMysqlOperation(duplicates, 'Distinct', 'aggregate', `${prefix}-${idx++}`));
  }

  const table = asRecord(block['table']);
  if (table) {
    children.push(parseMysqlTableNode(table, `${prefix}-${idx++}`));
  }

  if (Array.isArray(block['nested_loop'])) {
    const loopNodes: ExplainPlanNode[] = [];
    for (const item of block['nested_loop']) {
      const itemRec = asRecord(item);
      const nestedTable = itemRec ? asRecord(itemRec['table']) : null;
      if (nestedTable) {
        loopNodes.push(parseMysqlTableNode(nestedTable, `${prefix}-nl-${loopNodes.length}`));
      }
    }
    if (loopNodes.length >= 2) {
      let maxCost: number | undefined;
      for (const n of loopNodes) {
        if (n.totalCostNum !== undefined && (maxCost === undefined || n.totalCostNum > maxCost)) {
          maxCost = n.totalCostNum;
        }
      }
      children.push({
        id: `${prefix}-${idx++}`,
        label: 'Nested Loop',
        category: 'join',
        ...(maxCost !== undefined ? { cost: maxCost.toFixed(2), totalCostNum: maxCost } : {}),
        children: loopNodes,
      });
    } else {
      children.push(...loopNodes);
    }
  }

  for (const key of ['attached_subqueries', 'subqueries', 'select_list_subqueries'] as const) {
    const list = Array.isArray(block[key]) ? block[key] : [];
    list.forEach((sub, sIdx) => {
      const subRec = asRecord(sub);
      if (!subRec) return;
      const subNode = parseMysqlSubqueryEntry(subRec, `${prefix}-${key}-${sIdx}`, 'Subquery');
      if (subNode) children.push(subNode);
    });
  }

  const unionResult = asRecord(block['union_result']);
  if (unionResult && Array.isArray(unionResult['query_specifications'])) {
    const unionChildren: ExplainPlanNode[] = [];
    unionResult['query_specifications'].forEach((spec, sIdx) => {
      const specRec = asRecord(spec);
      const subBlock = specRec ? asRecord(specRec['query_block']) : null;
      if (subBlock) {
        unionChildren.push(...parseMysqlQueryBlockChildren(subBlock, `${prefix}-u-${sIdx}`));
      }
    });
    children.push({
      id: `${prefix}-${idx++}`,
      label: 'Union Result',
      category: 'other',
      children: unionChildren,
    });
  }

  return children;
}

function tryParseMysqlJson(dialect: string, rows: readonly unknown[][]): ParsedExplainPlan | null {
  const payload = extractJsonPayload(rows);
  const root = asRecord(payload);
  const queryBlock = root ? asRecord(root['query_block']) : null;
  if (!queryBlock) return null;

  const nodes = parseMysqlQueryBlockChildren(queryBlock, 'my');
  if (nodes.length === 0) return null;

  const costInfo = asRecord(queryBlock['cost_info']);
  const queryCostNum = asFiniteNumber(costInfo?.['query_cost']);
  const queryCost =
    asNonEmptyString(costInfo?.['query_cost']) ??
    (queryCostNum !== undefined ? String(queryCostNum) : undefined);

  const firstRows = nodes.find((n) => n.rows !== undefined)?.rows;

  return finalizeExplainPlan(dialect, nodes, JSON.stringify(payload, null, 2), {
    totalCostStr: queryCost,
    totalCostNum: queryCostNum,
    estRows: firstRows,
  });
}

/* -------------------------------------------------------------------------- */
/* MySQL EXPLAIN ANALYZE / FORMAT=TREE text parser (linear-time, no ReDoS)    */
/* -------------------------------------------------------------------------- */

function extractKeyValueToken(segment: string, key: string): string | undefined {
  const needle = `${key}=`;
  const idx = segment.indexOf(needle);
  if (idx === -1) return undefined;
  const start = idx + needle.length;
  let end = start;
  while (end < segment.length && segment[end] !== ' ' && segment[end] !== ')') {
    end++;
  }
  return end > start ? segment.slice(start, end) : undefined;
}

function extractRangeEnd(raw: string): number | undefined {
  const dots = raw.indexOf('..');
  const target = dots === -1 ? raw : raw.slice(dots + 2);
  return asFiniteNumber(target);
}

function extractWordAfterPhrase(text: string, phrase: string): string | undefined {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(phrase);
  if (idx === -1) return undefined;
  let pos = idx + phrase.length;
  while (pos < text.length && text[pos] === ' ') pos++;
  if (pos >= text.length) return undefined;
  let end = pos;
  while (end < text.length && text[end] !== ' ' && text[end] !== '(' && text[end] !== ',') {
    end++;
  }
  const token = stripSqlQuotes(text.slice(pos, end));
  return token.length > 0 ? token : undefined;
}

function parseMysqlTreeLine(line: string, id: string): { indent: number; node: ExplainPlanNode } | null {
  const trimmedStart = line.trimStart();
  if (!trimmedStart.startsWith('->')) return null;

  const indent = line.length - trimmedStart.length;
  let body = trimmedStart.slice(2).trim();

  let cost: string | undefined;
  let totalCostNum: number | undefined;
  let rows: number | undefined;
  let actualMs: number | undefined;
  let actualRows: number | undefined;
  let actualLoops: number | undefined;

  // Locate `(cost=...)`, `(actual ...)`, `(never executed)` via linear indexOf.
  let labelEnd = body.length;

  const costIdx = body.indexOf('(cost=');
  if (costIdx !== -1) {
    labelEnd = Math.min(labelEnd, costIdx);
    const closeIdx = body.indexOf(')', costIdx);
    const seg = closeIdx === -1 ? body.slice(costIdx + 1) : body.slice(costIdx + 1, closeIdx);
    const costTok = extractKeyValueToken(seg, 'cost');
    if (costTok) {
      cost = costTok;
      totalCostNum = extractRangeEnd(costTok);
    }
    const rowsTok = extractKeyValueToken(seg, 'rows');
    if (rowsTok) rows = asFiniteNumber(rowsTok);
  }

  const actualIdx = body.indexOf('(actual ');
  if (actualIdx !== -1) {
    labelEnd = Math.min(labelEnd, actualIdx);
    const closeIdx = body.indexOf(')', actualIdx);
    const seg = closeIdx === -1 ? body.slice(actualIdx + 1) : body.slice(actualIdx + 1, closeIdx);
    const timeTok = extractKeyValueToken(seg, 'time');
    const rowsTok = extractKeyValueToken(seg, 'rows');
    const loopsTok = extractKeyValueToken(seg, 'loops');
    const perLoopMs = timeTok ? extractRangeEnd(timeTok) : undefined;
    actualRows = rowsTok ? asFiniteNumber(rowsTok) : undefined;
    actualLoops = loopsTok ? asFiniteNumber(loopsTok) : undefined;
    if (perLoopMs !== undefined) {
      actualMs = round2(perLoopMs * (actualLoops !== undefined && actualLoops > 0 ? actualLoops : 1));
    }
  }

  const neverIdx = body.indexOf('(never executed)');
  if (neverIdx !== -1) {
    labelEnd = Math.min(labelEnd, neverIdx);
  }

  body = body.slice(0, labelEnd).trim();
  const lower = body.toLowerCase();

  let category: ExplainNodeCategory = 'other';
  let warning: ExplainWarningKind | undefined;
  let warningText: string | undefined;
  let isIndexScan: boolean | undefined;

  const relation = extractWordAfterPhrase(body, ' on ');
  const indexName = extractWordAfterPhrase(body, ' using ');

  if (lower.includes('subquery') || lower.includes('materialize')) {
    category = 'subquery';
    if (lower.includes('dependent') || lower.includes('correlated')) {
      warning = 'correlated-subquery';
      warningText = 'Correlated subquery re-executes per outer row';
    } else {
      warning = 'costly-subquery';
      warningText = 'Subquery or materialized intermediate result';
    }
  } else if (
    lower.includes('nested loop') ||
    lower.includes('hash join') ||
    lower.includes('merge join') ||
    lower.includes('inner join') ||
    lower.includes('left join') ||
    lower.includes('outer join') ||
    lower.includes('semi-join') ||
    lower.includes('antijoin')
  ) {
    category = 'join';
  } else if (
    lower.includes('table scan') ||
    lower.includes('index lookup') ||
    lower.includes('index scan') ||
    lower.includes('index range scan') ||
    lower.includes('covering index')
  ) {
    category = 'scan';
    if (lower.includes('table scan')) {
      warning = 'full-scan';
      warningText = relation ? `Full table scan on ${relation}` : 'Full table scan';
    } else {
      isIndexScan = true;
    }
  } else if (lower.startsWith('sort')) {
    category = 'sort';
    warning = 'temp-sort';
    warningText = 'Requires sorting rows';
  } else if (lower.includes('aggregate') || lower.includes('group')) {
    category = 'aggregate';
  }

  return {
    indent,
    node: {
      id,
      label: body || 'Plan Node',
      category,
      ...(relation ? { relation } : {}),
      ...(indexName ? { indexName } : {}),
      ...(cost ? { cost } : {}),
      ...(totalCostNum !== undefined ? { totalCostNum } : {}),
      ...(rows !== undefined ? { rows } : {}),
      ...(actualMs !== undefined ? { actualMs } : {}),
      ...(actualRows !== undefined ? { actualRows } : {}),
      ...(actualLoops !== undefined ? { actualLoops } : {}),
      ...(warning ? { warning, warningText } : {}),
      ...(isIndexScan ? { isIndexScan } : {}),
      children: [],
    },
  };
}

function tryParseMysqlAnalyzeTree(
  dialect: string,
  rows: readonly unknown[][]
): ParsedExplainPlan | null {
  const lines: string[] = [];
  for (const row of rows) {
    for (const cell of row) {
      if (cell === null || cell === undefined) continue;
      for (const line of String(cell).split(/\r?\n/)) {
        if (line.trim().length > 0) lines.push(line);
      }
    }
  }
  if (lines.length === 0 || !lines[0]!.trimStart().startsWith('->')) {
    return null;
  }

  const roots: ExplainPlanNode[] = [];
  const stack: Array<{ indent: number; node: ExplainPlanNode }> = [];

  lines.forEach((line, idx) => {
    const parsed = parseMysqlTreeLine(line, `my-tree-${idx}`);
    if (!parsed) return;
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= parsed.indent) {
      stack.pop();
    }
    if (stack.length > 0) {
      stack[stack.length - 1]!.node.children.push(parsed.node);
    } else {
      roots.push(parsed.node);
    }
    stack.push(parsed);
  });

  if (roots.length === 0) return null;

  const root = roots[0]!;
  return finalizeExplainPlan(dialect, roots, lines.join('\n'), {
    totalCostStr: root.cost,
    totalCostNum: root.totalCostNum,
    estRows: root.rows,
    actualTotalMs: root.actualMs,
  });
}

/* -------------------------------------------------------------------------- */
/* SQLite EXPLAIN QUERY PLAN parser                                           */
/* -------------------------------------------------------------------------- */

function stripSqlQuotes(ident: string): string {
  return ident.replace(/^[`"[]|[`"\]]$/g, '');
}

function parseSqliteDetailNode(detail: string, id: string): ExplainPlanNode {
  const tokens = detail.trim().split(/\s+/);
  const upper = tokens.map((t) => t.toUpperCase());
  const normalizedUpper = upper.join(' ');

  let relation: string | undefined;
  const scanIdx = upper.findIndex((t) => t === 'SCAN' || t === 'SEARCH');
  if (scanIdx !== -1) {
    const nextTok = upper[scanIdx + 1] === 'TABLE' ? tokens[scanIdx + 2] : tokens[scanIdx + 1];
    if (nextTok) {
      const cleaned = stripSqlQuotes(nextTok);
      if (cleaned) relation = cleaned;
    }
  }

  let indexName: string | undefined;
  const usingIdx = upper.indexOf('USING');
  if (usingIdx !== -1) {
    let idxTok: string | undefined;
    if (upper[usingIdx + 1] === 'INDEX') {
      idxTok = tokens[usingIdx + 2];
    } else if (upper[usingIdx + 1] === 'COVERING' && upper[usingIdx + 2] === 'INDEX') {
      idxTok = tokens[usingIdx + 3];
    }
    if (idxTok) {
      const cleaned = stripSqlQuotes(idxTok);
      if (cleaned) indexName = cleaned;
    }
  }

  let category: ExplainNodeCategory = 'other';
  let warning: ExplainWarningKind | undefined;
  let warningText: string | undefined;
  let tuningTip: string | undefined;

  if (
    normalizedUpper.includes('CORRELATED SCALAR SUBQUERY') ||
    normalizedUpper.includes('CORRELATED LIST SUBQUERY') ||
    normalizedUpper.includes('CORRELATED SUBQUERY')
  ) {
    category = 'subquery';
    warning = 'correlated-subquery';
    warningText = 'Correlated subquery re-executes for each outer row';
    tuningTip = 'Correlated subquery runs once per outer row — rewrite as a JOIN or CTE.';
  } else if (
    normalizedUpper.includes('SCALAR SUBQUERY') ||
    normalizedUpper.includes('LIST SUBQUERY') ||
    normalizedUpper.includes('CO-ROUTINE') ||
    normalizedUpper.includes('MATERIALIZE')
  ) {
    category = 'subquery';
    warning = 'costly-subquery';
    warningText = 'Subquery or materialized temporary result';
    tuningTip = 'Consider rewriting this subquery as a JOIN or indexing inner predicates.';
  } else if (normalizedUpper.includes('USE TEMP B-TREE')) {
    category = 'sort';
    warning = 'temp-sort';
    warningText = 'Temporary B-tree used for sorting or grouping';
  } else if (upper.includes('SCAN') || upper.includes('SEARCH')) {
    category = 'scan';
    if (upper.includes('SCAN')) {
      warning = 'full-scan';
      warningText = relation ? `Full table scan on ${relation}` : 'Full table scan';
    }
  }

  const isIndexScan =
    upper.includes('SEARCH') &&
    (normalizedUpper.includes('USING INDEX') ||
      normalizedUpper.includes('USING COVERING INDEX') ||
      normalizedUpper.includes('USING PRIMARY KEY') ||
      normalizedUpper.includes('USING INTEGER PRIMARY KEY'))
      ? true
      : undefined;

  return {
    id,
    label: detail,
    category,
    ...(relation ? { relation } : {}),
    ...(indexName ? { indexName } : {}),
    ...(warning ? { warning, warningText } : {}),
    ...(tuningTip ? { tuningTip } : {}),
    ...(isIndexScan ? { isIndexScan } : {}),
    children: [],
  };
}

/**
 * SQLite represents multi-table joins as nested or sibling SCAN/SEARCH nodes.
 * Promote inner join scans/searches to `category: 'join'` and flag unindexed
 * inner table scans as `costly-join`.
 */
function classifySqliteJoins(nodes: ExplainPlanNode[], underScan: boolean): void {
  let seenScanAtLevel = underScan;
  for (const node of nodes) {
    const isScanLike = node.category === 'scan';
    if (isScanLike && seenScanAtLevel) {
      node.category = 'join';
      if (node.warning === 'full-scan') {
        node.warning = 'costly-join';
        node.warningText = node.relation
          ? `Unindexed nested-loop join scan on ${node.relation}`
          : 'Unindexed nested-loop join scan';
        node.tuningTip = node.relation
          ? `Add an index on the join key of ${node.relation} to avoid scanning it for every outer row.`
          : 'Add an index on the inner join key to avoid scanning the table for every outer row.';
      }
    }
    if (isScanLike) {
      seenScanAtLevel = true;
    }
    if (node.children.length > 0) {
      classifySqliteJoins(node.children, isScanLike || node.category === 'join');
    }
  }
}

function parseSqliteExplain(
  dialect: string,
  columns: readonly string[],
  rows: readonly unknown[][]
): ParsedExplainPlan {
  const lowerCols = columns.map((c) => c.toLowerCase());
  const idIdx = lowerCols.indexOf('id');
  const parentIdx = lowerCols.indexOf('parent');
  let detailIdx = lowerCols.indexOf('detail');

  const hasTreeCols = idIdx !== -1 && parentIdx !== -1 && detailIdx !== -1;
  if (detailIdx === -1) {
    detailIdx = rows[0] && rows[0].length >= 4 ? 3 : 0;
  }

  const rawLines: string[] = [];
  const roots: ExplainPlanNode[] = [];
  const byId = new Map<number, ExplainPlanNode>();

  rows.forEach((row, idx) => {
    const detail = String(row[detailIdx] ?? '').trim();
    if (!detail) return;
    rawLines.push(detail);

    const rowId = hasTreeCols ? asFiniteNumber(row[idIdx]) : undefined;
    const parentId = hasTreeCols ? asFiniteNumber(row[parentIdx]) : undefined;
    const node = parseSqliteDetailNode(detail, `sqlite-${rowId ?? idx}`);

    if (rowId !== undefined) {
      byId.set(rowId, node);
    }

    if (parentId !== undefined && parentId !== 0 && byId.has(parentId)) {
      byId.get(parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  });

  classifySqliteJoins(roots, false);

  return finalizeExplainPlan(dialect, roots, rawLines.join('\n'), {});
}

/* -------------------------------------------------------------------------- */
/* Generic text fallback (DuckDB / Redshift / ClickHouse / unparseable)       */
/* -------------------------------------------------------------------------- */

function parseTextFallback(dialect: string, rows: readonly unknown[][]): ParsedExplainPlan {
  const lines: string[] = [];
  for (const whole of rows) {
    // DuckDB names each plan in the first column ("physical_plan") and draws it in the second.
    const row = dialect === 'duckdb' && whole.length === 2 ? whole.slice(1) : whole;
    const joined = row
      .filter((cell) => cell !== null && cell !== undefined && String(cell).trim() !== '')
      .map((cell) => (typeof cell === 'object' ? JSON.stringify(cell) : String(cell)))
      .join(' | ');
    if (!joined) continue;
    for (const line of joined.split(/\r?\n/)) {
      if (line.trim().length > 0) lines.push(line);
    }
  }

  const nodes: ExplainPlanNode[] = lines.map((line, idx) => ({
    id: `line-${idx}`,
    label: line.trim(),
    category: 'other',
    // CockroachDB and TiDB name a whole-table read.
    ...((dialect === 'cockroachdb' && line.includes('spans: FULL SCAN')) ||
    (dialect === 'tidb' && line.includes('TableFullScan'))
      ? { warning: 'full-scan' as const, warningText: 'Full table scan' }
      : {}),
    children: [],
  }));

  return finalizeExplainPlan(dialect, nodes, lines.join('\n'), {});
}

/* -------------------------------------------------------------------------- */
/* Universal enrichment: cost/time %, heat, tuning tips, and ranked hotspots  */
/* -------------------------------------------------------------------------- */

interface FinalizeMeta {
  totalCostStr?: string;
  totalCostNum?: number;
  estRows?: number;
  actualTotalMs?: number;
}

function defaultTuningTip(node: ExplainPlanNode): string | undefined {
  switch (node.warning) {
    case 'correlated-subquery':
      return 'Correlated subquery runs repeatedly per outer row — rewrite as a JOIN or CTE.';
    case 'costly-join':
      return node.label.toLowerCase().includes('nested loop')
        ? 'High-cost Nested Loop join — verify join keys are indexed or reduce outer rows.'
        : 'High-cost join — ensure join keys are indexed and filter rows before joining.';
    case 'seq-scan':
    case 'full-scan':
      return node.relation
        ? `Full scan on ${node.relation} — consider adding an index on filtered or joined columns.`
        : 'Full table scan — consider adding an index on filtered or joined columns.';
    case 'temp-sort':
      return 'Sorting rows — add an index matching the ORDER BY or GROUP BY columns.';
    case 'costly-subquery':
      return 'Subquery adds overhead — consider flattening into a JOIN or indexing inner predicates.';
    default:
      if (node.rowEstimateMismatch) {
        return 'Row estimate differs by >=10x from actual rows — run ANALYZE to refresh statistics.';
      }
      return undefined;
  }
}

function inferRelationForHotspot(node: ExplainPlanNode): string | undefined {
  if (node.relation) return node.relation;
  if (node.category === 'join' && node.children.length > 0) {
    // Prefer the inner (second) child's relation for JOIN <relation> highlighting.
    const ordered =
      node.children.length >= 2
        ? [node.children[1]!, node.children[0]!, ...node.children.slice(2)]
        : node.children;
    for (const child of ordered) {
      const rel = inferRelationForHotspot(child);
      if (rel) return rel;
    }
  }
  return undefined;
}

const WARNING_SEVERITY: Record<ExplainWarningKind, number> = {
  'correlated-subquery': 5,
  'costly-join': 4,
  'seq-scan': 3,
  'full-scan': 3,
  'costly-subquery': 2,
  'temp-sort': 1,
};

function buildHotspotMetricLabel(node: ExplainPlanNode): string {
  const parts: string[] = [];
  if (node.actualMs !== undefined) {
    parts.push(
      node.timePct !== undefined ? `${node.actualMs} ms (${node.timePct}%)` : `${node.actualMs} ms`
    );
  } else if (node.costPct !== undefined) {
    parts.push(`${node.costPct}% cost`);
  }
  if (node.actualLoops !== undefined && node.actualLoops > 1) {
    parts.push(`${node.actualLoops} loops`);
  } else if (node.actualRows !== undefined) {
    parts.push(`${node.actualRows} rows`);
  } else if (node.rows !== undefined) {
    parts.push(`~${node.rows} rows`);
  }
  return parts.length > 0 ? parts.join(' · ') : (node.warningText ?? node.label);
}

function finalizeExplainPlan(
  dialect: string,
  nodes: ExplainPlanNode[],
  rawText: string,
  meta: FinalizeMeta
): ParsedExplainPlan {
  let rootTotalCost = meta.totalCostNum;
  if (rootTotalCost === undefined) {
    for (const n of nodes) {
      if (n.totalCostNum !== undefined && (rootTotalCost === undefined || n.totalCostNum > rootTotalCost)) {
        rootTotalCost = n.totalCostNum;
      }
    }
  }

  let rootActualMs = meta.actualTotalMs;
  if (rootActualMs === undefined) {
    for (const n of nodes) {
      if (n.actualMs !== undefined && (rootActualMs === undefined || n.actualMs > rootActualMs)) {
        rootActualMs = n.actualMs;
      }
    }
  }

  let analyzed = rootActualMs !== undefined;
  let warningCount = 0;
  let indexScanCount = 0;
  let joinCount = 0;
  let subqueryCount = 0;

  const hotspotCandidates: Array<{ node: ExplainPlanNode; hotspot: ExplainHotspot }> = [];

  const visit = (node: ExplainPlanNode): void => {
    if (node.actualMs !== undefined || node.actualRows !== undefined) {
      analyzed = true;
    }

    for (const child of node.children) {
      visit(child);
    }

    if (node.totalCostNum !== undefined) {
      let childCostSum = 0;
      for (const child of node.children) {
        if (child.totalCostNum !== undefined) childCostSum += child.totalCostNum;
      }
      node.selfCostNum = round2(Math.max(0, node.totalCostNum - childCostSum));
      if (rootTotalCost !== undefined && rootTotalCost > 0) {
        node.costPct = Math.min(100, round1((node.totalCostNum / rootTotalCost) * 100));
      }
    }

    if (node.actualMs !== undefined && rootActualMs !== undefined && rootActualMs > 0) {
      node.timePct = Math.min(100, round1((node.actualMs / rootActualMs) * 100));
    }

    if (hasRowEstimateMismatch(node.rows, node.actualRows)) {
      node.rowEstimateMismatch = true;
    }

    // Classify costly joins once costPct / timePct are known.
    if (node.category === 'join' && !node.warning) {
      const labelLower = node.label.toLowerCase();
      const isNestedLoop = labelLower.includes('nested loop');
      const isHashOrMerge = labelLower.includes('hash join') || labelLower.includes('merge join');

      if (
        isNestedLoop &&
        ((node.costPct ?? 0) >= 30 || (node.actualLoops ?? 0) >= 10 || (node.actualMs ?? 0) >= 50)
      ) {
        node.warning = 'costly-join';
        node.warningText = 'High-cost Nested Loop join';
        node.tuningTip =
          'High-cost Nested Loop join — verify join keys are indexed or reduce outer rows.';
      } else if (isHashOrMerge && ((node.costPct ?? 0) >= 40 || (node.timePct ?? 0) >= 40)) {
        node.warning = 'costly-join';
        node.warningText = `High-cost ${node.label}`;
        node.tuningTip =
          'High-cost join — ensure join keys are indexed and filter rows before joining.';
      }
    }

    if (!node.tuningTip) {
      const tip = defaultTuningTip(node);
      if (tip) node.tuningTip = tip;
    }

    const heat: ExplainHeat =
      node.warning === 'correlated-subquery' ||
      node.warning === 'costly-join' ||
      (node.costPct ?? 0) >= 40 ||
      (node.timePct ?? 0) >= 40
        ? 'hot'
        : node.warning === 'seq-scan' ||
            node.warning === 'full-scan' ||
            node.warning === 'temp-sort' ||
            node.warning === 'costly-subquery' ||
            (node.costPct ?? 0) >= 20 ||
            (node.timePct ?? 0) >= 20 ||
            node.rowEstimateMismatch === true
          ? 'warm'
          : 'normal';

    node.heat = heat;

    if (node.warning) warningCount++;
    if (node.isIndexScan) indexScanCount++;
    if (node.category === 'join') joinCount++;
    if (node.category === 'subquery') subqueryCount++;

    if (heat === 'hot' || heat === 'warm') {
      const category = node.category ?? 'other';
      const rel = inferRelationForHotspot(node);
      const title =
        rel && !node.label.toLowerCase().includes(rel.toLowerCase())
          ? `${node.label} (${rel})`
          : node.label;
      const reason =
        node.warningText ??
        (node.rowEstimateMismatch
          ? 'Row estimate differs significantly from actual rows'
          : node.timePct !== undefined
            ? `Accounts for ${node.timePct}% of execution time`
            : node.costPct !== undefined
              ? `Accounts for ${node.costPct}% of estimated cost`
              : node.label);

      let sqlNeedle: string | undefined;
      if (category === 'subquery') {
        sqlNeedle = '(SELECT';
      } else if (category === 'join') {
        sqlNeedle = rel ? `JOIN ${rel}` : 'JOIN';
      } else if (rel) {
        sqlNeedle = rel;
      } else if (category === 'sort') {
        sqlNeedle = 'ORDER BY';
      }

      hotspotCandidates.push({
        node,
        hotspot: {
          nodeId: node.id,
          title,
          category,
          heat,
          metricLabel: buildHotspotMetricLabel(node),
          reason,
          tuningTip:
            node.tuningTip ?? 'Inspect this operation and verify supporting indexes exist.',
          ...(rel ? { relation: rel } : {}),
          ...(sqlNeedle ? { sqlNeedle } : {}),
        },
      });
    }
  };

  for (const node of nodes) {
    visit(node);
  }

  hotspotCandidates.sort((a, b) => {
    const heatDiff = (b.hotspot.heat === 'hot' ? 2 : 1) - (a.hotspot.heat === 'hot' ? 2 : 1);
    if (heatDiff !== 0) return heatDiff;

    const pctDiff = (b.node.timePct ?? b.node.costPct ?? 0) - (a.node.timePct ?? a.node.costPct ?? 0);
    if (pctDiff !== 0) return pctDiff;

    const absDiff =
      (b.node.actualMs ?? b.node.totalCostNum ?? 0) -
      (a.node.actualMs ?? a.node.totalCostNum ?? 0);
    if (absDiff !== 0) return absDiff;

    const sevA = a.node.warning ? WARNING_SEVERITY[a.node.warning] : 0;
    const sevB = b.node.warning ? WARNING_SEVERITY[b.node.warning] : 0;
    return sevB - sevA;
  });

  const hotspots = hotspotCandidates.slice(0, 5).map((c) => c.hotspot);

  return {
    dialect,
    nodes,
    rawText,
    ...(analyzed ? { analyzed: true } : {}),
    hotspots,
    summary: {
      ...(meta.totalCostStr ? { totalCost: meta.totalCostStr } : {}),
      ...(meta.estRows !== undefined ? { estRows: meta.estRows } : {}),
      ...(rootActualMs !== undefined ? { actualTotalMs: round2(rootActualMs) } : {}),
      warningCount,
      indexScanCount,
      joinCount,
      subqueryCount,
    },
  };
}

/**
 * Parse a `SqlStatementResult` returned from an EXPLAIN / EXPLAIN ANALYZE
 * execution into a normalized `ParsedExplainPlan` tree with cost/time heat,
 * join/subquery classification, ranked hotspots, and raw text fallback.
 */
export function parseExplainResult(
  dialect: string,
  result: SqlStatementResult
): ParsedExplainPlan {
  const normalized = (dialect || '').trim().toLowerCase();

  if (!result.ok) {
    return {
      dialect: normalized,
      nodes: [],
      rawText: result.error,
      hotspots: [],
      summary: { warningCount: 0, indexScanCount: 0, joinCount: 0, subqueryCount: 0 },
    };
  }

  if (result.rows.length === 0) {
    return {
      dialect: normalized,
      nodes: [],
      rawText: '',
      hotspots: [],
      summary: { warningCount: 0, indexScanCount: 0, joinCount: 0, subqueryCount: 0 },
    };
  }

  if (normalized === 'sqlite') {
    return parseSqliteExplain(normalized, result.columns, result.rows);
  }

  const family = dialectFamily(normalized);
  if (family === 'postgres' && normalized !== 'redshift') {
    const parsed = tryParsePostgresJson(normalized, result.rows);
    if (parsed) return parsed;
  }

  if (family === 'mysql') {
    const jsonParsed = tryParseMysqlJson(normalized, result.rows);
    if (jsonParsed) return jsonParsed;

    const treeParsed = tryParseMysqlAnalyzeTree(normalized, result.rows);
    if (treeParsed) return treeParsed;
  }

  return parseTextFallback(normalized, result.rows);
}

/* -------------------------------------------------------------------------- */
/* SQL Highlight Span Mapping (linear-time, zero ReDoS)                       */
/* -------------------------------------------------------------------------- */

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 36 // $
  );
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function skipWs(sql: string, pos: number): number {
  let i = pos;
  while (i < sql.length && isWhitespaceChar(sql[i])) i++;
  return i;
}

/**
 * Build a boolean mask marking characters inside single-quoted string literals
 * or SQL comments so keyword/identifier scans ignore them. Linear O(n).
 */
function buildIgnoredMask(sql: string): Uint8Array {
  const n = sql.length;
  const mask = new Uint8Array(n);
  let i = 0;
  while (i < n) {
    const ch = sql[i];
    if (ch === "'") {
      mask[i++] = 1;
      while (i < n) {
        mask[i] = 1;
        if (sql[i] === "'") {
          i++;
          if (sql[i] === "'") {
            mask[i++] = 1;
            continue;
          }
          break;
        }
        i++;
      }
    } else if (ch === '-' && sql[i + 1] === '-') {
      while (i < n && sql[i] !== '\n') {
        mask[i++] = 1;
      }
    } else if (ch === '/' && sql[i + 1] === '*') {
      mask[i++] = 1;
      mask[i++] = 1;
      while (i < n) {
        mask[i] = 1;
        if (sql[i] === '*' && sql[i + 1] === '/') {
          mask[i + 1] = 1;
          i += 2;
          break;
        }
        i++;
      }
    } else {
      i++;
    }
  }
  return mask;
}

interface ParsedIdent {
  start: number;
  end: number;
  tableName: string;
}

function readSqlIdentifier(sql: string, fromPos: number): ParsedIdent | null {
  const start = skipWs(sql, fromPos);
  if (start >= sql.length) return null;

  const readSinglePart = (pos: number): { end: number; name: string } | null => {
    if (pos >= sql.length) return null;
    const q = sql[pos];
    if (q === '"' || q === '`' || q === '[') {
      const closeChar = q === '[' ? ']' : q;
      const closeIdx = sql.indexOf(closeChar, pos + 1);
      if (closeIdx === -1) return null;
      return { end: closeIdx + 1, name: sql.slice(pos + 1, closeIdx) };
    }
    if (!isWordChar(q)) return null;
    let end = pos;
    while (end < sql.length && isWordChar(sql[end])) end++;
    return { end, name: sql.slice(pos, end) };
  };

  const first = readSinglePart(start);
  if (!first) return null;
  let end = first.end;
  let tableName = first.name;

  // Handle schema.table (or catalog.schema.table)
  while (end < sql.length && sql[end] === '.') {
    const next = readSinglePart(end + 1);
    if (!next) break;
    end = next.end;
    tableName = next.name;
  }

  return { start, end, tableName };
}

function findPreviousWord(
  sql: string,
  mask: Uint8Array,
  beforePos: number
): { word: string; start: number; end: number } | null {
  let end = beforePos;
  while (end > 0 && (isWhitespaceChar(sql[end - 1]) || mask[end - 1] === 1)) {
    end--;
  }
  if (end <= 0 || !isWordChar(sql[end - 1])) return null;
  let start = end;
  while (start > 0 && isWordChar(sql[start - 1]) && mask[start - 1] === 0) {
    start--;
  }
  return { word: sql.slice(start, end).toLowerCase(), start, end };
}

const JOIN_PREFIX_KEYWORDS = new Set(['inner', 'left', 'right', 'full', 'cross', 'natural', 'outer']);

function findSubquerySpans(sql: string, mask: Uint8Array): Array<{ start: number; end: number }> {
  const lower = sql.toLowerCase();
  const spans: Array<{ start: number; end: number }> = [];
  const n = sql.length;

  for (let i = 0; i < n; i++) {
    if (mask[i] === 1 || sql[i] !== '(') continue;
    const afterOpen = skipWs(sql, i + 1);
    if (
      lower.startsWith('select', afterOpen) &&
      !isWordChar(sql[afterOpen + 6]) &&
      mask[afterOpen] === 0
    ) {
      let depth = 1;
      let j = afterOpen + 6;
      while (j < n && depth > 0) {
        if (mask[j] === 0) {
          if (sql[j] === '(') depth++;
          else if (sql[j] === ')') depth--;
        }
        j++;
      }
      spans.push({ start: i, end: j });
    }
  }
  return spans;
}

function findJoinClauses(
  sql: string,
  mask: Uint8Array
): Array<{ start: number; end: number; tableName?: string }> {
  const lower = sql.toLowerCase();
  const results: Array<{ start: number; end: number; tableName?: string }> = [];
  let pos = 0;

  while (pos < sql.length) {
    const idx = lower.indexOf('join', pos);
    if (idx === -1) break;
    pos = idx + 4;

    if (mask[idx] === 1 || isWordChar(sql[idx - 1]) || isWordChar(sql[idx + 4])) {
      continue;
    }

    // Walk back across up to 2 join modifiers (e.g. `LEFT OUTER JOIN`).
    let clauseStart = idx;
    for (let step = 0; step < 2; step++) {
      const prev = findPreviousWord(sql, mask, clauseStart);
      if (prev && JOIN_PREFIX_KEYWORDS.has(prev.word)) {
        clauseStart = prev.start;
      } else {
        break;
      }
    }

    const ident = readSqlIdentifier(sql, idx + 4);
    results.push({
      start: clauseStart,
      end: ident ? ident.end : idx + 4,
      ...(ident ? { tableName: ident.tableName } : {}),
    });
  }

  return results;
}

function findRelationSpans(
  sql: string,
  mask: Uint8Array,
  relation: string
): Array<{ start: number; end: number }> {
  const needle = relation.toLowerCase();
  if (!needle) return [];
  const lower = sql.toLowerCase();

  const fromJoinMatches: Array<{ start: number; end: number }> = [];
  const fallbackMatches: Array<{ start: number; end: number }> = [];

  let pos = 0;
  while (pos < sql.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) break;
    pos = idx + needle.length;

    if (mask[idx] === 1) continue;
    const before = sql[idx - 1];
    const after = sql[idx + needle.length];
    if (isWordChar(before) || isWordChar(after)) continue;

    // Expand to include surrounding quotes if quoted identifier (e.g. "orders").
    let start = idx;
    let end = idx + needle.length;
    if (
      (before === '"' && after === '"') ||
      (before === '`' && after === '`') ||
      (before === '[' && after === ']')
    ) {
      start--;
      end++;
    }

    // Check if preceded by FROM, JOIN, or a comma (comma-join in FROM clause).
    let lookBefore = start;
    if (lookBefore > 0 && sql[lookBefore - 1] === '.') {
      // Schema-qualified table like public.orders — walk back past schema name.
      const schemaWord = findPreviousWord(sql, mask, lookBefore - 1);
      if (schemaWord) lookBefore = schemaWord.start;
    }

    const prevWord = findPreviousWord(sql, mask, lookBefore);
    let nonWsBefore = lookBefore - 1;
    while (nonWsBefore >= 0 && isWhitespaceChar(sql[nonWsBefore])) nonWsBefore--;

    if (
      (prevWord && (prevWord.word === 'from' || prevWord.word === 'join')) ||
      (nonWsBefore >= 0 && sql[nonWsBefore] === ',')
    ) {
      fromJoinMatches.push({ start, end });
    } else if (after !== '.') {
      fallbackMatches.push({ start, end });
    }
  }

  return fromJoinMatches.length > 0 ? fromJoinMatches : fallbackMatches;
}

/**
 * Map ranked `ExplainHotspot` items to non-overlapping character highlight
 * spans `[start, end)` in the original SQL string.
 *
 * Uses linear-time scanning with zero ReDoS regexes and prefers `'hot'` spans
 * over `'warm'` spans when two spans overlap.
 */
export function findSqlHighlightRanges(
  sql: string,
  hotspots: readonly ExplainHotspot[]
): SqlHighlightSpan[] {
  if (!sql || hotspots.length === 0) return [];

  const mask = buildIgnoredMask(sql);
  const subquerySpans = findSubquerySpans(sql, mask);
  const joinClauses = findJoinClauses(sql, mask);

  const candidates: SqlHighlightSpan[] = [];

  for (const hotspot of hotspots) {
    if (hotspot.category === 'subquery') {
      const relLower = hotspot.relation?.toLowerCase();
      const matchingSubs = relLower
        ? subquerySpans.filter((sp) =>
            sql.slice(sp.start, sp.end).toLowerCase().includes(relLower)
          )
        : [];
      const chosen = matchingSubs.length > 0 ? matchingSubs : subquerySpans;
      for (const sp of chosen) {
        candidates.push({
          start: sp.start,
          end: sp.end,
          heat: hotspot.heat,
          nodeId: hotspot.nodeId,
          label: hotspot.title,
        });
      }
      continue;
    }

    if (hotspot.category === 'join') {
      const relLower = hotspot.relation?.toLowerCase();
      const matchedJoins = relLower
        ? joinClauses.filter((jc) => jc.tableName?.toLowerCase() === relLower)
        : joinClauses;

      if (matchedJoins.length > 0) {
        for (const jc of matchedJoins) {
          candidates.push({
            start: jc.start,
            end: jc.end,
            heat: hotspot.heat,
            nodeId: hotspot.nodeId,
            label: hotspot.title,
          });
        }
      } else if (joinClauses.length > 0) {
        for (const jc of joinClauses) {
          candidates.push({
            start: jc.start,
            end: jc.end,
            heat: hotspot.heat,
            nodeId: hotspot.nodeId,
            label: hotspot.title,
          });
        }
      } else if (hotspot.relation) {
        for (const sp of findRelationSpans(sql, mask, hotspot.relation)) {
          candidates.push({
            start: sp.start,
            end: sp.end,
            heat: hotspot.heat,
            nodeId: hotspot.nodeId,
            label: hotspot.title,
          });
        }
      }
      continue;
    }

    if (hotspot.relation) {
      for (const sp of findRelationSpans(sql, mask, hotspot.relation)) {
        candidates.push({
          start: sp.start,
          end: sp.end,
          heat: hotspot.heat,
          nodeId: hotspot.nodeId,
          label: hotspot.title,
        });
      }
      continue;
    }

    if (hotspot.category === 'sort') {
      const lower = sql.toLowerCase();
      let pos = 0;
      while (pos < sql.length) {
        const idx = lower.indexOf('order', pos);
        if (idx === -1) break;
        pos = idx + 5;
        if (mask[idx] === 1 || isWordChar(sql[idx - 1]) || isWordChar(sql[idx + 5])) continue;
        const afterOrder = skipWs(sql, idx + 5);
        if (
          lower.startsWith('by', afterOrder) &&
          !isWordChar(sql[afterOrder + 2]) &&
          mask[afterOrder] === 0
        ) {
          candidates.push({
            start: idx,
            end: afterOrder + 2,
            heat: hotspot.heat,
            nodeId: hotspot.nodeId,
            label: hotspot.title,
          });
        }
      }
    }
  }

  if (candidates.length === 0) return [];

  // Prefer `'hot'` over `'warm'`, then earlier start, then longer span.
  candidates.sort((a, b) => {
    const heatDiff = (b.heat === 'hot' ? 2 : 1) - (a.heat === 'hot' ? 2 : 1);
    if (heatDiff !== 0) return heatDiff;
    if (a.start !== b.start) return a.start - b.start;
    return b.end - b.start - (a.end - a.start);
  });

  const accepted: SqlHighlightSpan[] = [];
  for (const cand of candidates) {
    if (cand.end <= cand.start) continue;
    const overlaps = accepted.some((acc) => cand.start < acc.end && cand.end > acc.start);
    if (!overlaps) {
      accepted.push(cand);
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}
