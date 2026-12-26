/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure helpers for 1-click EXPLAIN query construction and execution-plan parsing
 * across supported SQL dialects.
 *
 * Safety invariant: `buildExplainSql` refuses empty input, write/DDL/transaction
 * statements, and `EXPLAIN ANALYZE` (which actually executes the statement on
 * Postgres and MySQL 8+). Only read-only plan inspection is permitted.
 */
import { dialectFamily } from '@foxschema/ui-shared';
import type { SqlStatementResult } from '@/shared/api/sqlApi';
import { firstKeyword, isTransactionControl, isWriteStatement } from '@/shared/lib/sql-splitter';

export type ExplainWarningKind = 'seq-scan' | 'full-scan' | 'temp-sort';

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
  children: ExplainPlanNode[];
}

export interface ParsedExplainPlan {
  dialect: string;
  nodes: ExplainPlanNode[];
  rawText: string;
  summary: {
    totalCost?: string;
    estRows?: number;
    warningCount: number;
    indexScanCount: number;
  };
}

const READ_ONLY_ERROR = 'Explain only runs read-only SELECT queries.';
const EXPLAIN_ANALYZE_ERROR =
  'EXPLAIN ANALYZE is not allowed in 1-click Explain because it executes the query.';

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
 * Build a safe, read-only EXPLAIN statement for the given SQL and dialect.
 *
 * Refuses empty statements, write/DDL/transaction statements, `EXPLAIN ANALYZE`,
 * and dialects without 1-click EXPLAIN support.
 */
export function buildExplainSql(sql: string, dialect: string): { sql: string } | { error: string } {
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

  const family = dialectFamily(normalized);
  if (family === 'postgres') {
    return { sql: `EXPLAIN (FORMAT JSON) ${clean}` };
  }
  if (family === 'mysql') {
    return { sql: `EXPLAIN FORMAT=JSON ${clean}` };
  }

  return { error: `1-click EXPLAIN is not supported for ${normalized || dialect} yet.` };
}

/* -------------------------------------------------------------------------- */
/* Parsing helpers                                                            */
/* -------------------------------------------------------------------------- */

function countTreeStats(nodes: readonly ExplainPlanNode[]): {
  warningCount: number;
  indexScanCount: number;
} {
  let warningCount = 0;
  let indexScanCount = 0;
  const visit = (node: ExplainPlanNode) => {
    if (node.warning) warningCount++;
    if (node.isIndexScan) indexScanCount++;
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return { warningCount, indexScanCount };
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

/* -------------------------------------------------------------------------- */
/* Postgres / CockroachDB / YugabyteDB JSON parser                            */
/* -------------------------------------------------------------------------- */

const PG_INDEX_SCAN_TYPES = new Set([
  'Index Scan',
  'Index Only Scan',
  'Bitmap Index Scan',
]);

function parsePgPlanNode(raw: Record<string, unknown>, id: string): ExplainPlanNode {
  const nodeType = asNonEmptyString(raw['Node Type']) ?? 'Plan Node';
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

  let warning: ExplainWarningKind | undefined;
  let warningText: string | undefined;
  if (nodeType === 'Seq Scan') {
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
  const joinType = asNonEmptyString(raw['Join Type']);
  if (joinType) detailParts.push(`Join: ${joinType}`);
  const indexCond = asNonEmptyString(raw['Index Cond']);
  if (indexCond) detailParts.push(`Index Cond: ${indexCond}`);
  const filter = asNonEmptyString(raw['Filter']);
  if (filter) detailParts.push(`Filter: ${filter}`);
  const hashCond = asNonEmptyString(raw['Hash Cond']);
  if (hashCond) detailParts.push(`Hash Cond: ${hashCond}`);
  const mergeCond = asNonEmptyString(raw['Merge Cond']);
  if (mergeCond) detailParts.push(`Merge Cond: ${mergeCond}`);
  if (Array.isArray(raw['Sort Key']) && raw['Sort Key'].length > 0) {
    detailParts.push(`Sort Key: ${raw['Sort Key'].map(String).join(', ')}`);
  }

  const rawPlans = Array.isArray(raw['Plans']) ? raw['Plans'] : [];
  const children: ExplainPlanNode[] = [];
  rawPlans.forEach((child, idx) => {
    const childRec = asRecord(child);
    if (childRec) children.push(parsePgPlanNode(childRec, `${id}-${idx}`));
  });

  return {
    id,
    label: nodeType,
    ...(relation ? { relation } : {}),
    ...(indexName ? { indexName } : {}),
    ...(cost ? { cost } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(warning ? { warning, warningText } : {}),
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

  entries.forEach((entry, idx) => {
    const rec = asRecord(entry);
    const plan = rec ? asRecord(rec['Plan']) : null;
    if (plan) {
      nodes.push(parsePgPlanNode(plan, `pg-${idx}`));
    }
  });

  if (nodes.length === 0) return null;

  const stats = countTreeStats(nodes);
  const root = nodes[0]!;
  return {
    dialect,
    nodes,
    rawText: JSON.stringify(payload, null, 2),
    summary: {
      ...(root.cost ? { totalCost: root.cost } : {}),
      ...(root.rows !== undefined ? { estRows: root.rows } : {}),
      ...stats,
    },
  };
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

function parseMysqlTableNode(table: Record<string, unknown>, id: string): ExplainPlanNode {
  const tableName = asNonEmptyString(table['table_name']);
  const accessType = asNonEmptyString(table['access_type']);
  const indexName = asNonEmptyString(table['key']);
  const rows =
    asFiniteNumber(table['rows_examined_per_scan']) ??
    asFiniteNumber(table['rows_produced_per_join']) ??
    asFiniteNumber(table['rows']);

  const costInfo = asRecord(table['cost_info']);
  const prefixCost = asNonEmptyString(costInfo?.['prefix_cost']) ?? (
    asFiniteNumber(costInfo?.['prefix_cost']) !== undefined
      ? String(costInfo?.['prefix_cost'])
      : undefined
  );
  const readCost = asNonEmptyString(costInfo?.['read_cost']) ?? (
    asFiniteNumber(costInfo?.['read_cost']) !== undefined
      ? String(costInfo?.['read_cost'])
      : undefined
  );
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
  const matBlock = materialized ? asRecord(materialized['query_block']) : null;
  if (matBlock) {
    children.push(...parseMysqlQueryBlockChildren(matBlock, `${id}-mat`));
  }
  const subqueries = Array.isArray(table['attached_subqueries'])
    ? table['attached_subqueries']
    : [];
  subqueries.forEach((sub, idx) => {
    const subRec = asRecord(sub);
    const subBlock = subRec ? asRecord(subRec['query_block']) : null;
    if (subBlock) {
      children.push(...parseMysqlQueryBlockChildren(subBlock, `${id}-sub-${idx}`));
    }
  });

  const label = accessType
    ? `${accessType === 'ALL' ? 'Full Table Scan' : `Access (${accessType})`}${tableName ? `: ${tableName}` : ''}`
    : tableName
      ? `Table: ${tableName}`
      : 'Table Scan';

  return {
    id,
    label,
    ...(tableName ? { relation: tableName } : {}),
    ...(indexName ? { indexName } : {}),
    ...(cost ? { cost } : {}),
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
  id: string
): ExplainPlanNode {
  const usesFilesort = op['using_filesort'] === true;
  const usesTemp = op['using_temporary_table'] === true;
  const costInfo = asRecord(op['cost_info']);
  const sortCost = asNonEmptyString(costInfo?.['sort_cost']) ?? (
    asFiniteNumber(costInfo?.['sort_cost']) !== undefined
      ? String(costInfo?.['sort_cost'])
      : undefined
  );

  const detailParts: string[] = [];
  if (usesFilesort) detailParts.push('Using filesort');
  if (usesTemp) detailParts.push('Using temporary');

  const children = parseMysqlQueryBlockChildren(op, `${id}-c`);

  return {
    id,
    label: usesFilesort ? `${label} (filesort)` : label,
    ...(sortCost ? { cost: sortCost } : {}),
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
    children.push(parseMysqlOperation(ordering, 'Sort', `${prefix}-${idx++}`));
  }

  const grouping = asRecord(block['grouping_operation']);
  if (grouping) {
    children.push(parseMysqlOperation(grouping, 'Group', `${prefix}-${idx++}`));
  }

  const duplicates = asRecord(block['duplicates_removal']);
  if (duplicates) {
    children.push(parseMysqlOperation(duplicates, 'Distinct', `${prefix}-${idx++}`));
  }

  const table = asRecord(block['table']);
  if (table) {
    children.push(parseMysqlTableNode(table, `${prefix}-${idx++}`));
  }

  if (Array.isArray(block['nested_loop'])) {
    for (const item of block['nested_loop']) {
      const itemRec = asRecord(item);
      const nestedTable = itemRec ? asRecord(itemRec['table']) : null;
      if (nestedTable) {
        children.push(parseMysqlTableNode(nestedTable, `${prefix}-${idx++}`));
      }
    }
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
  const queryCost =
    asNonEmptyString(costInfo?.['query_cost']) ??
    (asFiniteNumber(costInfo?.['query_cost']) !== undefined
      ? String(costInfo?.['query_cost'])
      : undefined);

  const firstRows = nodes.find((n) => n.rows !== undefined)?.rows;
  const stats = countTreeStats(nodes);

  return {
    dialect,
    nodes,
    rawText: JSON.stringify(payload, null, 2),
    summary: {
      ...(queryCost ? { totalCost: queryCost } : {}),
      ...(firstRows !== undefined ? { estRows: firstRows } : {}),
      ...stats,
    },
  };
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

  let warning: ExplainWarningKind | undefined;
  let warningText: string | undefined;
  if (normalizedUpper.includes('USE TEMP B-TREE')) {
    warning = 'temp-sort';
    warningText = 'Temporary B-tree used for sorting or grouping';
  } else if (upper.includes('SCAN')) {
    warning = 'full-scan';
    warningText = relation ? `Full table scan on ${relation}` : 'Full table scan';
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
    ...(relation ? { relation } : {}),
    ...(indexName ? { indexName } : {}),
    ...(warning ? { warning, warningText } : {}),
    ...(isIndexScan ? { isIndexScan } : {}),
    children: [],
  };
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

  const stats = countTreeStats(roots);
  return {
    dialect,
    nodes: roots,
    rawText: rawLines.join('\n'),
    summary: stats,
  };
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
    // CockroachDB and TiDB name a whole-table read.
    ...((dialect === 'cockroachdb' && line.includes('spans: FULL SCAN')) ||
    (dialect === 'tidb' && line.includes('TableFullScan'))
      ? { warning: 'full-scan' as const, warningText: 'Full table scan' }
      : {}),
    children: [],
  }));

  const stats = countTreeStats(nodes);
  return {
    dialect,
    nodes,
    rawText: lines.join('\n'),
    summary: stats,
  };
}

/**
 * Parse a `SqlStatementResult` returned from an EXPLAIN execution into a
 * normalized `ParsedExplainPlan` tree with warnings, index-scan counts, and
 * raw text fallback.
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
      summary: { warningCount: 0, indexScanCount: 0 },
    };
  }

  if (result.rows.length === 0) {
    return {
      dialect: normalized,
      nodes: [],
      rawText: '',
      summary: { warningCount: 0, indexScanCount: 0 },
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
    const parsed = tryParseMysqlJson(normalized, result.rows);
    if (parsed) return parsed;
  }

  return parseTextFallback(normalized, result.rows);
}
