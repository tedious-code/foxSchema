/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Additional clipboard copy formats for SQL Editor result grids:
 * SQL literals, SQL `IN (...)` lists, `INSERT INTO` statements,
 * GFM Markdown tables, and pretty-printed JSON row arrays.
 *
 * Dialect quoting and literal escaping delegate to `@foxschema/ui-shared`
 * so the frontend never drifts from the engine's quoting rules.
 */
import {
  dialectFamily,
  qualifiedNameParts,
  quoteSqlIdentifier,
  sqlLiteral,
} from '@foxschema/ui-shared';
import { toJson } from './exportJson';

/**
 * Dialect families where boolean literals are copied as `1`/`0` rather than
 * `TRUE`/`FALSE` (SQLite, T-SQL / Azure SQL, Oracle, Db2).
 */
const NUMERIC_BOOLEAN_FAMILIES = new Set(['sqlite', 'sqlserver', 'mssql', 'oracle', 'db2']);

/**
 * Format a single grid cell value as a safe SQL literal for `dialect`.
 *
 * - `null` / `undefined` -> `NULL`
 * - finite numbers -> numeric literal (`NaN`/`Infinity` -> `NULL`)
 * - booleans -> `1`/`0` on sqlite/sqlserver/azuresql/oracle/db2, `TRUE`/`FALSE` elsewhere
 * - strings -> single-quoted with `'` doubled (`''`) and engine-appropriate escaping
 */
export function formatSqlLiteral(value: unknown, dialect?: string): string {
  const effectiveDialect = dialect ?? 'postgres';
  if (typeof value === 'boolean') {
    const family = dialectFamily(effectiveDialect);
    if (NUMERIC_BOOLEAN_FAMILIES.has(family)) return value ? '1' : '0';
    return value ? 'TRUE' : 'FALSE';
  }
  return sqlLiteral(value, effectiveDialect);
}

/**
 * Build a SQL `IN (...)` value list from selected cells.
 *
 * Skips `null`/`undefined` and deduplicates formatted literals in encounter
 * order. Returns an empty string when no non-null values are present.
 */
export function toSqlInList(values: readonly unknown[], dialect?: string): string {
  const seen = new Set<string>();
  const literals: string[] = [];
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const literal = formatSqlLiteral(value, dialect);
    if (seen.has(literal)) continue;
    seen.add(literal);
    literals.push(literal);
  }
  if (literals.length === 0) return '';
  return `(${literals.join(', ')})`;
}

function quoteTableName(tableName: string, dialect: string): string {
  const parts = qualifiedNameParts(tableName);
  if (parts.length === 0) return quoteSqlIdentifier('table_name', dialect);
  return parts.map((part) => quoteSqlIdentifier(part, dialect)).join('.');
}

/**
 * Generate per-row `INSERT INTO <table> (<cols>) VALUES (...);` statements
 * using dialect-appropriate identifier quoting and SQL literal escaping.
 *
 * Emits one `INSERT` per row so the output runs cleanly on every supported
 * dialect (including Oracle and Db2). Returns `''` when columns or rows are empty.
 */
export function toSqlInsert(
  tableName: string,
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
  dialect?: string
): string {
  if (columns.length === 0 || rows.length === 0) return '';
  const effectiveDialect = dialect ?? 'postgres';
  const quotedTable = quoteTableName(tableName, effectiveDialect);
  const quotedCols = columns.map((col) => quoteSqlIdentifier(col, effectiveDialect)).join(', ');

  return rows
    .map((row) => {
      const vals = columns.map((_, i) => formatSqlLiteral(row[i], effectiveDialect)).join(', ');
      return `INSERT INTO ${quotedTable} (${quotedCols}) VALUES (${vals});`;
    })
    .join('\n');
}

function escapeMarkdownCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text: string;
  if (value instanceof Date) {
    text = value.toISOString();
  } else if (typeof value === 'object') {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  } else {
    text = String(value);
  }
  return text.replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, '<br>');
}

/**
 * Format grid columns and rows as a GitHub-Flavored Markdown table,
 * escaping `|` as `\|` and line breaks as `<br>`.
 */
export function toMarkdownTable(
  columns: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  if (columns.length === 0) return '';
  const header = `| ${columns.map((c) => escapeMarkdownCell(c)).join(' | ')} |`;
  const separator = `| ${columns.map(() => '---').join(' | ')} |`;
  const body = rows.map(
    (row) => `| ${columns.map((_, i) => escapeMarkdownCell(row[i])).join(' | ')} |`
  );
  return [header, separator, ...body].join('\n');
}

/**
 * Format grid columns and rows as a pretty-printed JSON array of objects
 * (`JSON.stringify(..., null, 2)`), preserving duplicate column names and
 * stringifying `BigInt` / `Date` values safely.
 */
export function toJsonRows(
  columns: readonly string[],
  rows: readonly (readonly unknown[])[]
): string {
  return toJson(columns, rows);
}
