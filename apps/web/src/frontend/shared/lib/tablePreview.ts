/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Queries behind data peek (schema Cmd/Ctrl-click, or FK click in editor results).
 *
 * Everything here goes through the `sql` template engine, so a drill-down value
 * taken from a grid cell is bound, never pasted into the statement — the value
 * may be any string a row happens to contain.
 *
 * No LIMIT is added: `/sql/execute` already wraps a SELECT with the dialect's
 * paging syntax (see sql-page-wrap.ts), which also gives the peek Next/Prev.
 */

import { sqlTag as sql, renderSqlQuery } from './sql-splitter';
import {
  isSubsetDialect,
  qualifiedNameParts as tableNameParts,
  splitSelectItems,
  splitTopLevel,
} from '@foxschema/ui-shared';
import type { ForeignKeyInfo, TableSchema } from './types';

export interface PreviewQuery {
  sql: string;
  params: unknown[];
}

/**
 * Split `schema.table` into identifier parts, honouring quoted segments.
 *
 * One implementation, in @foxschema/sql, so the frontend and the server split a
 * qualified name the same way.
 */
export { tableNameParts };

/** Engines whose catalog stores an unquoted name uppercased (the session folds it too). */
const UPPERCASE_CATALOG = new Set(['oracle', 'db2']);
/** Engines that fold an unquoted name to lower case (`search_path = Sales` finds `sales`). */
const LOWERCASE_CATALOG = new Set(['postgres', 'redshift', 'cockroachdb', 'yugabytedb']);

/**
 * `tableNameParts`, with the connection's schema in front of a bare name.
 *
 * Grid reads and writes run on the connection's schema, but only some engines
 * have a session schema to set: SQL Server's `setCurrentSchema` is a no-op, so
 * a bare `customers` resolved against the login's default schema — "Invalid
 * object name" on Save, or a same-named `dbo` table written instead. Naming
 * the schema makes every engine hit the table the grid was read from.
 *
 * Oracle and Db2 store an unquoted name uppercased and their sessions fold the
 * typed schema the same way (`ALTER SESSION SET CURRENT_SCHEMA = "DEMO_B"`), so
 * the schema is folded here too — the quoted identifier is case-exact. The
 * PostgreSQL family folds the other way: `Sales` typed as the schema is the
 * `sales` schema to its search_path, and `"Sales"` would name a schema that
 * does not exist. A schema typed in double quotes keeps its case. SQLite has no schemas, and Redis and
 * MongoDB read a single bare name (query-subset).
 */
export function qualifiedTableParts(tableName: string, dialect: string, schema?: string): string[] {
  const parts = tableNameParts(tableName);
  const typed = schema?.trim() ?? '';
  const d = dialect.toLowerCase();
  if (parts.length !== 1 || !typed || d === 'sqlite' || isSubsetDialect(d)) return parts;
  const quoted = typed.startsWith('"');
  const schemaParts = tableNameParts(typed);
  if (schemaParts.length !== 1) return parts;
  const typedName = schemaParts[0]!;
  const name = quoted
    ? typedName
    : UPPERCASE_CATALOG.has(d)
      ? typedName.toUpperCase()
      : LOWERCASE_CATALOG.has(d)
        ? typedName.toLowerCase()
        : typedName;
  return [name, ...parts];
}

/** `SELECT * FROM <table>` — the row cap and paging come from the server. */
export function buildTablePreview(tableName: string, dialect: string, schema?: string): PreviewQuery {
  const parts = qualifiedTableParts(tableName, dialect, schema);
  const { text, params } = renderSqlQuery(sql`SELECT * FROM ${sql.id(...parts)}`, dialect);
  return { sql: text, params };
}

/**
 * Parent relation for an FK drill: prefer catalog schema so a cross-schema
 * (or cross-database) FK does not resolve a bare name in the wrong place.
 * Already-qualified `referencedTable` values are left alone.
 */
export function fkDrillTableName(fk: Pick<ForeignKeyInfo, 'referencedTable' | 'referencedSchema'>): string {
  const table = (fk.referencedTable ?? '').trim();
  if (!table) return '';
  if (tableNameParts(table).length > 1) return table;
  const schema = (fk.referencedSchema ?? '').trim();
  return schema ? `${schema}.${table}` : table;
}

/**
 * `SELECT * FROM <parent> WHERE <refCol> = <value> …` for one FK.
 * Returns null when the FK has no usable parent columns (the catalog omitted
 * them and no parent PK was resolvable) — the caller should not offer a link.
 *
 * `schema` (the connection's) qualifies a parent the catalog named bare, as
 * every builder here does — see {@link qualifiedTableParts}.
 */
export function buildForeignKeyDrilldown(
  fk: ForeignKeyInfo,
  values: unknown[],
  dialect: string,
  schema?: string
): PreviewQuery | null {
  const refCols = fk.referencedColumns ?? [];
  if (refCols.length === 0 || refCols.length !== values.length) return null;
  if (values.some((v) => v === null || v === undefined)) return null;

  const parts = qualifiedTableParts(fkDrillTableName(fk), dialect, schema);
  if (parts.length === 0) return null;

  let query = sql`SELECT * FROM ${sql.id(...parts)} WHERE `;
  refCols.forEach((col, i) => {
    const clause = i === 0 ? sql`` : sql` AND `;
    query = sql`${query}${clause}${sql.id(col)} = ${values[i]}`;
  });
  const { text, params } = renderSqlQuery(query, dialect);
  return { sql: text, params };
}

/**
 * `SELECT * FROM <table> WHERE <key> = <value> …` for one known row.
 *
 * The way back from a joined grid to a row of one of its base tables. The
 * result is a single-table SELECT, which is what makes it editable through the
 * ordinary path — the join itself never becomes writable.
 *
 * Values are bound, never interpolated: they come from grid cells and may hold
 * anything the row happens to contain.
 */
export function buildRowLookup(
  tableName: string,
  keys: readonly { column: string; value: unknown }[],
  dialect: string,
  schema?: string
): PreviewQuery | null {
  if (keys.length === 0) return null;
  const parts = qualifiedTableParts(tableName, dialect, schema);
  if (parts.length === 0) return null;
  if (keys.some((k) => k.value === null || k.value === undefined)) return null;

  let query = sql`SELECT * FROM ${sql.id(...parts)} WHERE `;
  keys.forEach((k, i) => {
    const clause = i === 0 ? sql`` : sql` AND `;
    query = sql`${query}${clause}${sql.id(k.column)} = ${k.value}`;
  });
  const { text, params } = renderSqlQuery(query, dialect);
  return { sql: text, params };
}

/**
 * How a foreign key is named, both as a map key and on screen.
 *
 * Spelled in three places before this — twice in Peek Insight and once in the
 * store — and the store's copy joined with `', '` where the others used `','`.
 * The two Peek copies had to stay byte-identical or the count written under one
 * key was never found under the other, showing "not checked" for every key.
 */
export function fkKey(fk: Pick<ForeignKeyInfo, 'name' | 'columns'>): string {
  return fk.name || (fk.columns ?? []).join(',');
}

/**
 * Child rows whose foreign key points at a parent row that is not there.
 *
 * Deliberately not part of the table-insight probe. That probe is catalog-only
 * — `pg_stats`, `TABLE_ROWS`, a page count — and answers in constant time
 * whatever the table's size. Counting orphans is a scan of the child against
 * the parent, so it is offered as something the reader asks for, once, rather
 * than something a 2.4M-row table pays for because a tab was opened.
 *
 * `NOT EXISTS`, not `NOT IN`: a single NULL in the parent's key column makes
 * `NOT IN` return no rows at all, which would report a table with orphans as
 * clean. The two forms are not interchangeable and this is the direction that
 * gets the answer right.
 *
 * Rows with a NULL foreign key are excluded. A NULL FK is an absent
 * relationship, not a broken one — counting it would call every optional
 * reference an orphan.
 *
 * Returns null when the catalog gave no usable column pair, so the caller can
 * leave the affordance off rather than offer a check that cannot run.
 */
function orphanQuery(
  shape: 'count' | 'rows',
  childTable: string,
  fk: ForeignKeyInfo,
  dialect: string,
  schema?: string
): PreviewQuery | null {
  const childCols = fk.columns ?? [];
  const refCols = fk.referencedColumns ?? [];
  if (childCols.length === 0 || childCols.length !== refCols.length) return null;

  const childParts = qualifiedTableParts(childTable, dialect, schema);
  const parentParts = qualifiedTableParts(fkDrillTableName(fk), dialect, schema);
  if (childParts.length === 0 || parentParts.length === 0) return null;

  // Aliases keep the two sides apart when a table references itself.
  // No `AS` before a table alias: Oracle rejects it (ORA-00933), while a bare
  // correlation name is valid on every engine this ships against. One spelling
  // beats a dialect branch for a difference this small.
  const select = shape === 'count' ? sql`COUNT(*) AS fox_orphans` : sql`fox_c.*`;
  let query = sql`SELECT ${select} FROM ${sql.id(...childParts)} fox_c WHERE `;
  childCols.forEach((col, i) => {
    const joiner = i === 0 ? sql`` : sql` AND `;
    query = sql`${query}${joiner}fox_c.${sql.id(col)} IS NOT NULL`;
  });
  query = sql`${query} AND NOT EXISTS (SELECT 1 FROM ${sql.id(...parentParts)} fox_p WHERE `;
  refCols.forEach((refCol, i) => {
    const joiner = i === 0 ? sql`` : sql` AND `;
    query = sql`${query}${joiner}fox_p.${sql.id(refCol)} = fox_c.${sql.id(childCols[i]!)}`;
  });
  query = sql`${query})`;

  const { text, params } = renderSqlQuery(query, dialect);
  return { sql: text, params };
}

/** How many child rows point at a parent row that does not exist. */
export function buildOrphanCount(
  childTable: string,
  fk: ForeignKeyInfo,
  dialect: string,
  schema?: string
): PreviewQuery | null {
  return orphanQuery('count', childTable, fk, dialect, schema);
}

/** The orphan rows themselves — what "Peek orphans" opens. */
export function buildOrphanPeek(
  childTable: string,
  fk: ForeignKeyInfo,
  dialect: string,
  schema?: string
): PreviewQuery | null {
  return orphanQuery('rows', childTable, fk, dialect, schema);
}

export interface FkColumnLink {
  /** Index into the result's `columns` that carries the child value. */
  columnIndex: number;
  fk: ForeignKeyInfo;
  /** All column indexes of this FK, in the parent's column order. */
  valueIndexes: number[];
}

/**
 * Map result columns to the foreign keys they participate in, so the grid can
 * render those cells as drill-through links. Column names are matched
 * case-insensitively — Oracle and Db2 fold them to upper case.
 */
export function foreignKeyLinksFor(
  table: TableSchema | undefined,
  resultColumns: string[]
): FkColumnLink[] {
  if (!table?.foreignKeys?.length) return [];
  const indexOf = (name: string) =>
    resultColumns.findIndex((c) => c.toLowerCase() === name.toLowerCase());

  const links: FkColumnLink[] = [];
  for (const fk of table.foreignKeys) {
    const cols = fk.columns ?? [];
    if (cols.length === 0) continue;
    const valueIndexes = cols.map(indexOf);
    // Every column of a composite FK must be present, or the WHERE would be
    // built from a partial key and match the wrong parent rows.
    if (valueIndexes.some((i) => i < 0)) continue;
    links.push({ columnIndex: valueIndexes[0]!, fk, valueIndexes });
  }
  return links;
}

/** One foreign key pointing *at* a table, and the child table that holds it. */
export interface InboundForeignKey {
  /** The child table whose rows reference the parent. */
  table: string;
  fk: ForeignKeyInfo;
}

/**
 * Foreign keys pointing at `targetTable`, with the child table that owns each.
 *
 * The mirror of {@link foreignKeyLinksFor}: that answers "which parent does this
 * row point at", this answers "who points at this row". `findInboundForeignKeyTables`
 * in the blueprint lib returns names only, which is enough to warn before a
 * rename but not enough to build a query — a drill needs the FK's columns.
 *
 * Matching is case-insensitive and tolerates a bare name on either side, the
 * same way {@link findCachedTable} does: catalogs disagree about whether they
 * qualify `referencedTable`, and Oracle and Db2 fold names to upper case.
 */
export function inboundForeignKeysFor(
  tables: TableSchema[] | undefined,
  targetTable: string,
  targetSchema?: string
): InboundForeignKey[] {
  if (!tables?.length || !targetTable.trim()) return [];
  const bareOf = (n: string) => {
    const l = n.trim().toLowerCase();
    return l.includes('.') ? l.slice(l.lastIndexOf('.') + 1) : l;
  };
  const wantedBare = bareOf(targetTable);
  const wantedQual = targetTable.trim().toLowerCase();
  const wantedParts = tableNameParts(targetTable);
  const wantedSchema =
    (wantedParts.length > 1 ? wantedParts[wantedParts.length - 2] : targetSchema)
      ?.trim()
      .toLowerCase() ?? '';

  const found: InboundForeignKey[] = [];
  for (const t of tables) {
    // A self-referencing FK is a real relation (manager_id → employees), so it
    // is kept; only the table's own identity is used to label it.
    for (const fk of t.foreignKeys ?? []) {
      const ref = (fk.referencedTable ?? '').trim().toLowerCase();
      if (!ref) continue;
      if (ref !== wantedQual && bareOf(ref) !== wantedBare) continue;
      const refParts = tableNameParts(ref);
      const refSchema =
        (refParts.length > 1 ? refParts[refParts.length - 2] : fk.referencedSchema)
          ?.trim()
          .toLowerCase() ?? '';
      if (wantedSchema && refSchema && wantedSchema !== refSchema) continue;
      if ((fk.columns ?? []).length === 0) continue;
      found.push({ table: t.name, fk });
    }
  }
  return found.sort(
    (a, b) => a.table.localeCompare(b.table) || fkKey(a.fk).localeCompare(fkKey(b.fk))
  );
}

/**
 * `SELECT * FROM <child> WHERE <childCol> = <parentValue> …` — the rows that
 * reference one parent row.
 *
 * `values` are the parent's values for `fk.referencedColumns`, in that order,
 * and the WHERE is built on the child's own `fk.columns`. Getting those two
 * backwards would silently query the wrong side, so the lengths of both lists
 * are checked against `values` rather than assumed equal.
 */
export function buildInboundDrilldown(
  child: InboundForeignKey,
  values: unknown[],
  dialect: string,
  schema?: string
): PreviewQuery | null {
  const childCols = child.fk.columns ?? [];
  const refCols = child.fk.referencedColumns ?? [];
  if (childCols.length === 0 || childCols.length !== values.length) return null;
  // A catalog that omitted the parent side still names the child columns, but
  // then there is no way to know which parent value belongs to which of them.
  if (refCols.length !== childCols.length) return null;
  if (values.some((v) => v === null || v === undefined)) return null;

  const parts = qualifiedTableParts(child.table, dialect, schema);
  if (parts.length === 0) return null;

  let query = sql`SELECT * FROM ${sql.id(...parts)} WHERE `;
  childCols.forEach((col, i) => {
    const clause = i === 0 ? sql`` : sql` AND `;
    query = sql`${query}${clause}${sql.id(col)} = ${values[i]}`;
  });
  const { text, params } = renderSqlQuery(query, dialect);
  return { sql: text, params };
}

/** Resolve a table name (qualified or bare) against the schema cache. */
export function findCachedTable(
  tables: TableSchema[] | undefined,
  name: string
): TableSchema | undefined {
  if (!tables?.length || !name.trim()) return undefined;
  const wanted = name.toLowerCase();
  const bare = wanted.includes('.') ? wanted.slice(wanted.lastIndexOf('.') + 1) : wanted;
  return (
    tables.find((t) => t.name.toLowerCase() === wanted) ??
    tables.find((t) => {
      const n = t.name.toLowerCase();
      return (n.includes('.') ? n.slice(n.lastIndexOf('.') + 1) : n) === bare;
    })
  );
}

/**
 * Resolve a table for query-result row edits. Unlike {@link findCachedTable},
 * a schema-qualified SQL name must not fall back to a bare cache entry from a
 * different schema (that would UPDATE/DELETE the wrong table).
 *
 * Bare SQL names still match bare or qualified cache entries. Qualified SQL
 * names match an exact cache name, or a bare cache entry when `connectionSchema`
 * equals the SQL schema (the usual Postgres/SQL Server cache shape).
 */
export function findCachedTableForEdit(
  tables: TableSchema[] | undefined,
  name: string,
  connectionSchema?: string
): TableSchema | undefined {
  if (!tables?.length || !name.trim()) return undefined;
  const parts = tableNameParts(name);
  if (parts.length === 0) return undefined;
  const wanted = name.toLowerCase();
  const exact = tables.find((t) => t.name.toLowerCase() === wanted);
  if (exact) return exact;

  if (parts.length === 1) {
    const bare = parts[0]!.toLowerCase();
    return tables.find((t) => {
      const n = t.name.toLowerCase();
      return (n.includes('.') ? n.slice(n.lastIndexOf('.') + 1) : n) === bare;
    });
  }

  const sqlSchema = parts[parts.length - 2]!.toLowerCase();
  const sqlBare = parts[parts.length - 1]!.toLowerCase();
  const conn = connectionSchema?.trim().toLowerCase();
  if (!conn || conn !== sqlSchema) return undefined;
  return tables.find((t) => t.name.toLowerCase() === sqlBare);
}

/**
 * Tables referenced in a statement (FROM/JOIN/UPDATE/INTO only).
 * Uses a stricter scan than {@link extractTableAliases} so
 * `SELECT a, b FROM t` is not mistaken for a comma-FROM list.
 */
export function tableNamesFromSql(sql: string): string[] {
  if (!sql.trim()) return [];
  const ident =
    '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*(?:\\.[A-Za-z_][\\w$]*)*)';
  const re = new RegExp(`\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(${ident})`, 'gi');
  const names: string[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    const raw = m[1];
    if (!raw) continue;
    const cleaned = stripSqlIdent(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(cleaned);
  }
  return names;
}

function stripSqlIdent(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2) {
    const a = s[0];
    const b = s[s.length - 1];
    if ((a === '"' && b === '"') || (a === '`' && b === '`') || (a === '[' && b === ']')) {
      return s.slice(1, -1).replace(/""/g, '"');
    }
  }
  return s;
}

/** Blank out comments and string literals (same length), so a scan sees only SQL. */
function maskCommentsAndStrings(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (c === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j += 1;
      }
      const stop = Math.min(j + 1, sql.length);
      out += ' '.repeat(stop - i);
      i = stop;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** One identifier part at `at`: a quoted ("…", […], `…`) or bare word. */
function readIdentPart(sql: string, at: number): { name: string; end: number } | null {
  const c = sql[at];
  const close = c === '"' ? '"' : c === '[' ? ']' : c === '`' ? '`' : null;
  if (close) {
    const end = sql.indexOf(close, at + 1);
    if (end === -1) return null;
    return { name: sql.slice(at + 1, end), end: end + 1 };
  }
  if (!c || !/[A-Za-z_]/.test(c)) return null;
  let end = at + 1;
  while (end < sql.length && /[\w$]/.test(sql[end]!)) end += 1;
  return { name: sql.slice(at, end), end };
}

/**
 * CTE names: `<name> [(cols)] AS (` right after WITH [RECURSIVE] or a comma.
 * Walked backwards from each `AS (`, so no backtracking regex is involved.
 */
function cteNamesIn(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/\bAS\s*\(/gi)) {
    let j = m.index! - 1;
    const skipSpace = () => {
      while (j >= 0 && /\s/.test(text[j]!)) j -= 1;
    };
    skipSpace();
    if (text[j] === ')') {
      const open = text.lastIndexOf('(', j);
      if (open === -1) continue;
      j = open - 1;
      skipSpace();
    }
    const end = j + 1;
    if (text[j] === '"' || text[j] === ']') {
      const opener = text[j] === '"' ? '"' : '[';
      j = text.lastIndexOf(opener, j - 1) - 1;
    } else {
      while (j >= 0 && /[\w$]/.test(text[j]!)) j -= 1;
    }
    const name = stripSqlIdent(text.slice(j + 1, end));
    if (!name) continue;
    skipSpace();
    const before = text.slice(Math.max(0, j - 9), j + 1).toLowerCase();
    if (text[j] === ',' || /\b(?:with|recursive)$/.test(before)) names.add(name.toLowerCase());
  }
  return names;
}

const NOT_A_TABLE = new Set(['into', 'select', 'values', 'lateral', 'only', 'table', 'set', 'default']);

/**
 * Bare (unqualified) table names a statement reads or writes — the hint for
 * freeform SQL on an engine with no session schema.
 *
 * Token-aware enough for a hint: comments and string literals are ignored, and
 * so are names with a schema (`demo_b.t`, `[db].[s].[t]`), `#temp` / `##temp`
 * tables, `@table` variables, CTE names, subqueries and table functions
 * (`FROM STRING_SPLIT(…)`). The SQL itself is never rewritten.
 */
export function unqualifiedTableNames(sql: string): string[] {
  const text = maskCommentsAndStrings(sql);
  const ctes = cteNamesIn(text);
  const names: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\b(FROM|JOIN|UPDATE|INTO|USING|MERGE)\s+/gi)) {
    const keyword = m[1]!.toUpperCase();
    let at = m.index! + m[0].length;
    const parts: string[] = [];
    for (;;) {
      const part = readIdentPart(text, at);
      if (!part) break;
      parts.push(part.name);
      let j = part.end;
      while (/\s/.test(text[j] ?? '')) j += 1;
      if (text[j] !== '.') {
        at = j;
        break;
      }
      j += 1;
      while (/\s/.test(text[j] ?? '')) j += 1;
      at = j;
    }
    if (parts.length !== 1) continue;
    const name = parts[0]!;
    const key = name.toLowerCase();
    if (NOT_A_TABLE.has(key) || ctes.has(key) || seen.has(key)) continue;
    // `FROM fn(…)` is a table function; `INSERT INTO t (cols)` is still a table.
    if (keyword !== 'INTO' && text[at] === '(') continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/** Engines with no session schema: `setCurrentSchema` is a no-op, so a bare name ignores the connection's schema. */
const NO_SESSION_SCHEMA = new Set(['sqlserver', 'azuresql']);

/**
 * The non-blocking hint for freeform SQL on SQL Server / Azure SQL: the
 * connection names a schema other than `dbo`, and the statements use bare
 * table names, which resolve to the login's default schema instead. Null when
 * nothing applies. Fox-generated queries qualify themselves; this SQL is the
 * user's, so it is never rewritten.
 */
export function unqualifiedSchemaHint(
  connection: { dialect: string; schema?: string; name?: string },
  statements: readonly string[]
): string | null {
  if (!NO_SESSION_SCHEMA.has(connection.dialect.toLowerCase())) return null;
  const schema = stripSqlIdent(connection.schema?.trim() ?? '');
  if (!schema || schema.toLowerCase() === 'dbo') return null;
  const bare: string[] = [];
  for (const statement of statements) {
    for (const name of unqualifiedTableNames(statement)) {
      if (!bare.some((b) => b.toLowerCase() === name.toLowerCase())) bare.push(name);
    }
  }
  if (bare.length === 0) return null;
  const shown = bare.slice(0, 5).join(', ') + (bare.length > 5 ? ', …' : '');
  return (
    `${connection.name || connection.dialect}: unqualified table name${bare.length === 1 ? '' : 's'} (${shown}) ` +
    `resolve${bare.length === 1 ? 's' : ''} to the login's default schema, not "${schema}" — SQL Server has no session schema. ` +
    `Write ${schema}.${bare[0]} to read this connection's schema.`
  );
}

/**
 * Tables referenced in a statement, matched against the schema cache — used to
 * offer FK links on editor result grids.
 */
export function tablesFromSql(
  sql: string,
  tables: TableSchema[] | undefined
): TableSchema[] {
  if (!sql.trim() || !tables?.length) return [];
  const out: TableSchema[] = [];
  const seen = new Set<string>();
  for (const name of tableNamesFromSql(sql)) {
    const table = findCachedTable(tables, name);
    if (!table) continue;
    const key = table.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(table);
  }
  return out;
}

export type ResultEditTable =
  | { ok: true; table: TableSchema }
  | { ok: false; reason: string };

/**
 * True when the FROM clause lists more than one table (JOIN or comma-FROM),
 * including a self-join of the same table under two aliases.
 */
export function fromClauseIsMultiTable(sql: string): boolean {
  const m = sql.match(
    /\bFROM\b([\s\S]*?)(?=\bWHERE\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|\bHAVING\b|\bUNION\b|\bEXCEPT\b|\bINTERSECT\b|\bWINDOW\b|\bFETCH\b|;|$)/i
  );
  if (!m) return false;
  const fromBody = m[1] ?? '';
  if (/\bJOIN\b/i.test(fromBody)) return true;
  // Comma-separated table list: FROM a, b  (SELECT list commas are outside FROM).
  // The repeated group must consume a literal `.` each iteration and `[\w$]`
  // never matches `.`, so the two cannot overlap — there is no ambiguous split
  // for the engine to explore. Measured linear on `,` + `a.`xN up to n=8,000.
  // eslint-disable-next-line security/detect-unsafe-regex -- false positive: repeated group is `.`-delimited, no overlap
  return /,\s*(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)*)/.test(
    fromBody
  );
}

/**
 * True when the statement combines result sets (UNION / EXCEPT / INTERSECT).
 * Those grids must stay read-only — rows may not exist in the FROM table.
 */
export function sqlHasSetOperation(sql: string): boolean {
  return /\b(UNION|EXCEPT|INTERSECT)\b/i.test(sql);
}

/**
 * Drop a leading WITH [RECURSIVE] cte_list so callers can inspect the main
 * SELECT. Returns null when the CTE list is malformed.
 */
export function stripLeadingWithClause(sql: string, cteNames?: Set<string>): string | null {
  const t = sql.trim();
  // `\s+` followed by an optional group that starts with the literal word
  // RECURSIVE — the two cannot match the same character, so the `?` group adds
  // no ambiguity. Measured linear on `WITH` + N spaces up to n=8,000.
  // eslint-disable-next-line security/detect-unsafe-regex -- false positive: optional group starts with a literal
  const withHead = t.match(/^WITH\s+(RECURSIVE\s+)?/i);
  if (!withHead) return t;
  let i = withHead[0].length;
  const ident = /^(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)/;
  while (i < t.length) {
    while (i < t.length && /\s/.test(t[i]!)) i++;
    const name = t.slice(i).match(ident);
    if (!name) return null;
    cteNames?.add(stripSqlIdent(name[0]).toLowerCase());
    i += name[0].length;
    while (i < t.length && /\s/.test(t[i]!)) i++;
    // Optional column list: name (a, b) AS (...)
    if (t[i] === '(') {
      let depth = 0;
      for (; i < t.length; i++) {
        const ch = t[i]!;
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      while (i < t.length && /\s/.test(t[i]!)) i++;
    }
    if (!/^AS\b/i.test(t.slice(i))) return null;
    i += 2;
    while (i < t.length && /\s/.test(t[i]!)) i++;
    if (t[i] !== '(') return null;
    let depth = 0;
    for (; i < t.length; i++) {
      const ch = t[i]!;
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
    }
    while (i < t.length && /\s/.test(t[i]!)) i++;
    if (t[i] === ',') {
      i++;
      continue;
    }
    break;
  }
  const rest = t.slice(i).trim();
  return /^(SELECT)\b/i.test(rest) ? rest : null;
}

/**
 * Tables referenced by the main query, excluding references to its leading CTEs.
 * CTE bodies are ignored because their source tables do not imply that each
 * outer result row maps directly to one cached base-table row.
 */
export function outerTableNamesFromSql(sql: string): string[] {
  const cteNames = new Set<string>();
  const main = stripLeadingWithClause(sql, cteNames);
  if (!main) return [];
  const candidates = tableNamesFromSql(main);
  const names = candidates.filter(
    (name) => name.includes('.') || !cteNames.has(name.toLowerCase())
  );
  return names;
}

/** Outer SELECT list text (between SELECT and FROM), or null. */
export function outermostSelectList(sql: string): string | null {
  const main = stripLeadingWithClause(sql.trim());
  if (!main) return null;
  const m = main.match(/^\s*SELECT\b([\s\S]*?)\bFROM\b/i);
  return m ? (m[1] ?? '').trim() : null;
}

/**
 * SELECT lists safe for PK-keyed UPDATE/DELETE: `*`, `alias.*`, or simple
 * column refs (optional qualifier). Rejects expressions and renames like
 * `email AS id` that would bind WHERE to the wrong values.
 */
export function selectListSafeForResultEdit(sql: string): boolean {
  const list = outermostSelectList(sql);
  if (list == null || !list) return false;
  // DISTINCT / ALL prefixes are fine; strip them before inspecting items.
  const body = list.replace(/^(DISTINCT|ALL)\s+/i, '').trim();
  if (!body) return false;
  for (const raw of splitSelectItems(body)) {
    const item = raw.trim();
    if (!item) return false;
    if (/^(\*|[A-Za-z_][\w$]*\s*\.\s*\*|"[^"]+"\s*\.\s*\*|`[^`]+`\s*\.\s*\*|\[[^\]]+\]\s*\.\s*\*)$/.test(item)) {
      continue;
    }
    // optional qualifier.column [AS sameName]
    // Anchored at both ends, and each alternative is pinned to a distinct
    // opening delimiter (", `, [, or an identifier start), so at most one
    // branch can match at any position. The optional groups are never
    // repeated. Measured linear on `a`xN + ' AS ' + `b`xN up to n=8,000.
    const col =
      // eslint-disable-next-line security/detect-unsafe-regex -- false positive: anchored, alternatives disjoint by delimiter
      /^(?:((?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s*\.\s*))?("([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*))(?:\s+(?:AS\s+)?("([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*)))?$/i.exec(
        item
      );
    if (!col) return false;
    const base = (col[3] ?? col[4] ?? col[5] ?? col[6] ?? '').toLowerCase();
    const aliasRaw = col[7];
    if (!base) return false;
    if (aliasRaw) {
      const alias = (col[8] ?? col[9] ?? col[10] ?? col[11] ?? '').toLowerCase();
      if (!alias || alias !== base) return false;
    }
  }
  return true;
}

/** True when FROM opens a subquery — result rows are not base-table rows. */
export function fromClauseIsSubquery(sql: string): boolean {
  const main = stripLeadingWithClause(sql.trim()) ?? sql.trim();
  return /\bFROM\s*\(/i.test(main);
}

/**
 * Resolve the single base table for editing a query-result grid.
 * Only plain SELECT / WITH … SELECT against one table is editable — joins,
 * set operations, DML, and code-cell outputs stay read-only.
 *
 * @param connectionSchema Schema of the live connection — required to allow
 *   `schema.table` SQL when the cache stores a bare table name from that schema.
 */
export function singleTableForResultEdit(
  sql: string,
  tables: TableSchema[] | undefined,
  connectionSchema?: string
): ResultEditTable {
  const trimmed = sql.trim();
  if (!trimmed) {
    return { ok: false, reason: 'No statement to edit against.' };
  }
  // Drop a leading block comment so `/* … */ SELECT …` still qualifies.
  const head = trimmed.replace(/^\/\*[\s\S]*?\*\//, '').trim();
  if (!/^(WITH|SELECT)\b/i.test(head)) {
    return { ok: false, reason: 'Only SELECT result grids can be edited.' };
  }
  if (sqlHasSetOperation(trimmed)) {
    return {
      ok: false,
      reason: 'UNION / EXCEPT / INTERSECT results are read-only.',
    };
  }
  if (fromClauseIsSubquery(trimmed)) {
    return { ok: false, reason: 'Subquery FROM results are read-only.' };
  }
  if (fromClauseIsMultiTable(trimmed)) {
    return { ok: false, reason: 'Join / multi-table results are read-only.' };
  }
  if (!selectListSafeForResultEdit(trimmed)) {
    return {
      ok: false,
      reason: 'Computed or renamed columns make this result read-only.',
    };
  }
  const names = outerTableNamesFromSql(trimmed);
  if (names.length === 0) {
    return { ok: false, reason: 'No base table in this query.' };
  }
  if (names.length > 1) {
    return { ok: false, reason: 'Join / multi-table results are read-only.' };
  }
  const table = findCachedTableForEdit(tables, names[0]!, connectionSchema);
  if (!table) {
    return {
      ok: false,
      reason: 'Load the schema for this connection to enable row editing.',
    };
  }
  return { ok: true, table };
}

/**
 * FK links for a result set given the statement SQL + schema tables.
 * First table that claims a column wins when joins share FK column names.
 */
export function foreignKeyLinksForSql(
  sql: string,
  tables: TableSchema[] | undefined,
  resultColumns: string[]
): FkColumnLink[] {
  const matched = tablesFromSql(sql, tables);
  if (matched.length === 0) return [];
  const links: FkColumnLink[] = [];
  const claimed = new Set<number>();
  for (const table of matched) {
    for (const link of foreignKeyLinksFor(table, resultColumns)) {
      if (claimed.has(link.columnIndex)) continue;
      claimed.add(link.columnIndex);
      links.push(link);
    }
  }
  return links;
}

/**
 * Free-text WHERE / ORDER BY for Data Peek. Rejects multi-statement and
 * comment tricks so a filter box can't smuggle a second command.
 */
/**
 * Split a peek WHERE into predicates on top-level AND.
 * Quoted text and parentheses stay intact, so `name LIKE '%AND%'` is one piece.
 */
export function splitPeekWhere(clause: string): string[] {
  const parts = splitTopLevel(clause, 'AND').filter(Boolean);
  return parts.length > 0 ? parts : [''];
}

/** Join peek WHERE rows. Empty rows are dropped. */
export function joinPeekWhere(parts: readonly string[]): string {
  return parts.map((p) => p.trim()).filter(Boolean).join(' AND ');
}

export interface PeekSort {
  expr: string;
  dir: '' | 'ASC' | 'DESC';
}

/** Split `created_at DESC, id` into sort rows. Commas inside parentheses stay. */
export function splitPeekOrder(clause: string): PeekSort[] {
  const parts = splitTopLevel(clause, ',').filter(Boolean);
  if (parts.length === 0) return [{ expr: '', dir: '' }];
  return parts.map((part) => {
    const match = /^(.*?)(?:\s+(ASC|DESC))\s*$/i.exec(part.trim());
    if (!match) return { expr: part.trim(), dir: '' as const };
    const dir = match[2]!.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
    return { expr: match[1]!.trim(), dir };
  });
}

/** Join peek sort rows into an ORDER BY list. */
export function joinPeekOrder(parts: readonly PeekSort[]): string {
  return parts
    .map((part) => {
      const expr = part.expr.trim();
      if (!expr) return '';
      return part.dir ? `${expr} ${part.dir}` : expr;
    })
    .filter(Boolean)
    .join(', ');
}

export function isSafePeekClause(clause: string): boolean {
  const t = clause.trim();
  if (!t) return true;
  if (/[;]/.test(t)) return false;
  if (/--/.test(t)) return false;
  if (/\/\*|\*\//.test(t)) return false;
  return true;
}

export interface PeekFilterClauses {
  /** Predicate only — no leading WHERE. ANDed onto the base query. */
  where?: string;
  /** Sort list only — no leading ORDER BY. */
  orderBy?: string;
}

/**
 * Human label for an FK drill base filter (`ID = 33`), or null when the peek
 * is already an unfiltered table preview (no bound base params).
 */
export function peekBaseFilterLabel(
  title: string,
  tableName: string,
  baseParams: unknown[]
): string | null {
  if (!baseParams.length) return null;
  const prefix = `${tableName} · `;
  if (title.startsWith(prefix)) {
    const rest = title.slice(prefix.length).trim();
    return rest || 'filtered';
  }
  const sep = title.indexOf(' · ');
  if (sep >= 0) {
    const rest = title.slice(sep + 3).trim();
    return rest || 'filtered';
  }
  return 'filtered';
}

/**
 * Layer optional user filters onto a peek base query (`SELECT * FROM …`
 * or a bound FK drill). Params stay those of the base; the filter text is
 * not parameterized (same trust model as typing SQL in the editor).
 */
export function composePeekSql(
  baseSql: string,
  baseParams: unknown[],
  filters: PeekFilterClauses = {}
): PreviewQuery | { error: string } {
  const where = (filters.where ?? '').trim();
  const orderBy = (filters.orderBy ?? '').trim();
  if (!isSafePeekClause(where)) {
    return { error: 'WHERE cannot contain ; or comments. AND several conditions together.' };
  }
  if (!isSafePeekClause(orderBy)) {
    return { error: 'ORDER BY cannot contain ; or comments. Separate columns with a comma.' };
  }

  let sql = baseSql.trim().replace(/;+\s*$/, '');
  if (where) {
    // Simple detection is enough: peek bases are SELECT * FROM … [WHERE …].
    if (/\bWHERE\b/i.test(sql)) {
      sql = `${sql} AND (${where})`;
    } else {
      sql = `${sql} WHERE (${where})`;
    }
  }
  if (orderBy) {
    if (/\bORDER\s+BY\b/i.test(sql)) {
      return { error: 'Base peek already has ORDER BY — clear it before adding one' };
    }
    sql = `${sql} ORDER BY ${orderBy}`;
  }
  return { sql, params: baseParams };
}
