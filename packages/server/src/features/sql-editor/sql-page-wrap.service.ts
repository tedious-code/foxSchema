/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One page of a statement. The page goes onto the statement itself, so its
 * column names stay as they are: a derived table (`SELECT * FROM (…)`) refuses
 * two columns of one name on most engines, and an unnamed one on SQL Server.
 * Fetches `limit + 1` rows so the caller can detect `hasNext` without a COUNT.
 *
 * Alias must not start with `_` — DB2 treats `_…` as a conditional-compilation
 * directive (SQL20521N). Keep a plain letter-led name for all dialects.
 */

import { isPageableStatement as isPageableSql, sqlStatementCount } from '@foxschema/db';
import { dialectFamily, errorMessage, isSubsetDialect, isTsqlDialect, pageSubsetSelect, placeholderStyleFor, quoteSqlIdentifier, renderPlaceholder } from '@foxschema/sql';
import { isSafeSeekColumn, parseTopLevelOrderBy } from '@foxschema/features';
import { clauseAt, nameSelectColumns, orderByAt, statementBody, statementReadings, type StatementClauses } from './statement-clauses';

/**
 * True when `sql` is one statement the wrappers below can page: a plain
 * SELECT / VALUES (or WITH … SELECT) that writes nothing.
 *
 * One statement as the database splits it, not as `;` does. SQL Server needs
 * no `;` between statements, so `SELECT 1 AS a DELETE FROM dbo.t SELECT 2 AS b
 * ORDER BY 1` is three; appending OFFSET … FETCH to its ORDER BY ran all three
 * — the DELETE included — for a role that may only read. The classifier
 * refuses that too; this keeps the wrapper's own gate from depending on it.
 */
function startsWithExplain(sql: string): boolean {
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    break;
  }
  return /^EXPLAIN\b/i.test(sql.slice(i, i + 16));
}

export function isPageableStatement(sql: string, dialect?: string): boolean {
  // EXPLAIN statements (including EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) and
  // EXPLAIN ANALYZE) can never be wrapped inside `SELECT * FROM (...) AS fox_page`.
  if (startsWithExplain(sql)) return false;
  return sqlStatementCount(sql, dialect) <= 1 && isPageableSql(sql, dialect);
}

/** Derived-table alias for page wraps (no leading underscore — see file header). */
const PAGE_ALIAS = 'fox_page';

export function clampOffset(v: unknown): number {
  const n = typeof v === 'number' ? Math.floor(v) : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, 1_000_000);
}

/** Dialects whose plain `EXPLAIN` parses and plans a statement without running it. */
const EXPLAIN_PROBE_DIALECTS = new Set([
  'mysql',
  'mariadb',
  'tidb',
  'postgres',
  'postgresql',
  'sqlite',
  'duckdb',
  'clickhouse',
  'cockroach',
  'cockroachdb',
  'yugabyte',
  'yugabytedb',
  'redshift',
]);

/**
 * A probe of the reader's statement that never runs it, used only after a
 * page wrap fails: plain `EXPLAIN`, which parses and plans — and so reports a
 * missing table or column in the statement's own words, rather than as a
 * failure of `SELECT * FROM (…) AS fox_page` — without fetching a row.
 *
 * It used to append `LIMIT 1` and run the statement. That ran it unbounded
 * whenever the limit did not take: a trailing `-- comment` swallowed it, and
 * a `limit` anywhere in the text (a subquery, a string) skipped it. On MySQL
 * the wrapper also fails for valid joins — two `id` columns in a derived
 * table — so that was a whole join materialised to report an error the
 * wrapper had already given. Paging fails closed so nothing is ever read
 * unbounded; a probe must not reopen that.
 */
export function syntaxProbeSql(sql: string, dialect: string): string | null {
  if (!EXPLAIN_PROBE_DIALECTS.has(dialect.toLowerCase())) return null;
  const trimmed = statementBody(sql, dialect);
  if (!trimmed) return null;
  return `EXPLAIN ${trimmed}`;
}

/** How to read one page of a statement. */
export interface PagePlan {
  /** What to send. */
  sql: string;
  /**
   * Set when `sql` returns the rows before the page too: read no more than
   * `keep` of them and drop the first `skip`.
   */
  read?: { skip: number; keep: number };
  /** Set when the page is on the statement itself, so an error is about the statement and not about a wrapper. */
  own?: boolean;
  /** Set when the result is one text, cut one character past this many. */
  maxText?: number;
}

/** Rows the server may read and drop to reach a page of a statement it cannot page any other way. */
const MAX_SKIPPED_ROWS = 50_000;

/** Characters of a `FOR JSON` / `FOR XML` result the server will hold. */
const MAX_TEXT = 5_000_000;

/**
 * The statement in a derived table, for a clause the page cannot go beside.
 * Its column names have to be different. On a new line, so a trailing comment
 * cannot swallow the parenthesis.
 */
function derivedPage(statement: StatementClauses, dialect: string, offset: number, fetch: number): PagePlan {
  if (isTsqlDialect(dialect)) {
    const sql = `SELECT * FROM (${nameSelectColumns(statement)}\n) AS ${PAGE_ALIAS} ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT ${fetch} ROWS ONLY`;
    return { sql };
  }
  const family = dialectFamily(dialect);
  if (family === 'oracle') return { sql: `SELECT * FROM (${statement.body}\n) ${PAGE_ALIAS} ${rowsClause(offset, fetch)}` };
  if (family === 'db2') return { sql: `SELECT * FROM (${statement.body}\n) AS ${PAGE_ALIAS} ${rowsClause(offset, fetch)}` };
  return { sql: `SELECT * FROM (${statement.body}\n) AS ${PAGE_ALIAS} LIMIT ${fetch} OFFSET ${offset}` };
}

const rowsClause = (offset: number, fetch: number) => `OFFSET ${offset} ROWS FETCH NEXT ${fetch} ROWS ONLY`;

/**
 * The statement as it was written, for a driver that stops reading at
 * `maxRows` instead of fetching the rest. Null when the page is too deep.
 */
function asWritten(sql: string, offset: number, fetch: number): PagePlan | null {
  if (offset > MAX_SKIPPED_ROWS) return null;
  return { sql, read: { skip: offset, keep: offset + fetch }, own: true };
}

/** SQL Server's page: OFFSET … FETCH, which needs an ORDER BY and bears no TOP, OPTION or FOR beside it. */
function tsqlPage(statement: StatementClauses, dialect: string, offset: number, fetch: number, bound: boolean): PagePlan {
  const { body, top } = statement;
  const forAt = clauseAt(top, 'FOR');
  if (['JSON', 'XML'].includes(top[forAt + 1]?.upper ?? '') && forAt >= 0) {
    // One text made of every row, so no row limit bounds it (SET ROWCOUNT
    // would cut the document short). Cut the text instead, and say so.
    const select = top[clauseAt(top, 'SELECT')]?.start ?? 0;
    const kind = top[forAt + 1]!.upper;
    return {
      sql: `${body.slice(0, select)}SELECT LEFT(CONVERT(nvarchar(max), (${body.slice(select)}\n)), ${MAX_TEXT + 1}) AS [${kind}]`,
      read: { skip: offset, keep: offset + fetch },
      own: true,
      maxText: MAX_TEXT,
    };
  }
  const ordered = orderByAt(top) >= 0;
  const blocked =
    forAt >= 0 ||
    clauseAt(top, 'TOP', 'OFFSET', 'OPTION') >= 0 ||
    // ORDER BY (SELECT NULL) is not in the SELECT list, which these require.
    (!ordered && clauseAt(top, 'DISTINCT', 'UNION', 'EXCEPT', 'INTERSECT') >= 0);
  if (!blocked) {
    return { sql: `${body}\n${ordered ? '' : 'ORDER BY (SELECT NULL) '}${rowsClause(offset, fetch)}`, own: true };
  }
  const plan = asWritten(body, offset, fetch);
  if (!plan) return derivedPage(statement, dialect, offset, fetch);
  // ROWCOUNT stops the statement at that many rows whatever its clauses. Inside
  // sp_executesql it ends with the call; a session that kept it would cut every
  // later UPDATE short. A statement with parameters is sent that way already.
  const counted = `SET ROWCOUNT ${plan.read!.keep};\n${body}`;
  return { ...plan, sql: bound ? counted : `EXEC sys.sp_executesql N'${counted.replaceAll("'", "''")}'` };
}

/** Oracle and Db2: the page goes at the end unless the statement limits or locks its rows. */
function fetchFirstPage(statement: StatementClauses, dialect: string, offset: number, fetch: number): PagePlan {
  const { body, top } = statement;
  const isolationAt = clauseAt(top.slice(1), 'WITH');
  if (clauseAt(top, 'FETCH', 'OFFSET', 'LIMIT', 'FOR', 'OPTIMIZE') === -1 && isolationAt === -1) {
    return { sql: `${body}\n${rowsClause(offset, fetch)}`, own: true };
  }
  return asWritten(body, offset, fetch) ?? derivedPage(statement, dialect, offset, fetch);
}

const integer = (text: string | undefined) => (text && /^\d{1,15}$/.test(text) ? Number(text) : null);

/** The page inside the statement's own `LIMIT n`, `LIMIT n OFFSET m` or `LIMIT m, n` at its end; null for any other limit. */
function pageWithinLimit({ body, top }: StatementClauses, offset: number, fetch: number): string | null {
  const at = clauseAt(top, 'LIMIT');
  const tail = top.slice(at + 1).map((token) => token.upper);
  const [first, word, second] = tail;
  const numbers = [integer(first), tail.length === 1 ? 0 : integer(second)] as const;
  if (at === -1 || clauseAt(top.slice(0, at), 'OFFSET', 'FETCH') >= 0 || numbers.includes(null)) return null;
  if (tail.length !== 1 && !(tail.length === 3 && (word === 'OFFSET' || word === ','))) return null;
  const [count, start] = (word === ',' ? [numbers[1], numbers[0]] : numbers) as [number, number];
  const rows = Math.max(0, Math.min(count - offset, fetch));
  return `${body.slice(0, top[at]!.start)}LIMIT ${rows} OFFSET ${start + offset}`;
}

/** Everyone else: LIMIT … OFFSET. */
function limitPage(statement: StatementClauses, dialect: string, offset: number, fetch: number): PagePlan {
  const { body, top } = statement;
  const family = dialectFamily(dialect);
  // These two stop at the rows they are asked for, so they need no wrapper.
  const wrapped = () =>
    (family === 'sqlite' || family === 'duckdb' ? asWritten(body, offset, fetch) : null) ??
    derivedPage(statement, dialect, offset, fetch);
  // `(SELECT … LIMIT 5) LIMIT 9` is two limits, and ClickHouse gives a UNION's limit to its last SELECT.
  if (top[0]?.upper === '(' || clauseAt(top, 'VALUES') === 0) return wrapped();
  if (family === 'clickhouse' && clauseAt(top, 'UNION', 'EXCEPT', 'INTERSECT') >= 0) return wrapped();
  if (clauseAt(top, 'LIMIT') >= 0) {
    const sql = pageWithinLimit(statement, offset, fetch);
    return sql ? { sql, own: true } : wrapped();
  }
  if (clauseAt(top, 'OFFSET', 'FETCH', 'INTO', 'PROCEDURE') >= 0) return wrapped();
  // Clauses that come after a LIMIT.
  const after =
    family === 'clickhouse'
      ? top.findIndex((t, i) => (t.upper === 'SETTINGS' && top[i + 2]?.upper === '=') || t.upper === 'FORMAT')
      : top.findIndex(
          (t, i) =>
            (t.upper === 'FOR' && ['UPDATE', 'SHARE', 'NO', 'KEY'].includes(top[i + 1]?.upper ?? '')) ||
            (t.upper === 'LOCK' && top[i + 1]?.upper === 'IN')
        );
  const limit = `LIMIT ${fetch} OFFSET ${offset}`;
  if (after === -1) return { sql: `${body}\n${limit}`, own: true };
  const start = top[after]!.start;
  return { sql: `${body.slice(0, start)}${limit}\n${body.slice(start)}`, own: true };
}

/**
 * How to read `limit` rows of `sql` from `offset`, and one more to know
 * whether others follow. `bound` says the statement has parameters. Where the
 * dialect's lexings of the text lead to different pages, the statement is
 * nested whole, which does not depend on what its clauses are.
 */
export function planPage(sql: string, dialect: string, offset: number, limit: number, bound = false): PagePlan {
  const fetch = limit + 1; // +1 probe row
  // Redis and MongoDB read SQL through a small parser with no subqueries: the
  // page goes onto the statement itself (query-subset.ts).
  if (isSubsetDialect(dialect)) return { sql: pageSubsetSelect(statementBody(sql, dialect), offset, fetch), own: true };
  const plan = (statement: StatementClauses) => {
    if (isTsqlDialect(dialect)) return tsqlPage(statement, dialect, offset, fetch, bound);
    if (['oracle', 'db2'].includes(dialectFamily(dialect))) return fetchFirstPage(statement, dialect, offset, fetch);
    return limitPage(statement, dialect, offset, fetch);
  };
  const [first, ...others] = statementReadings(sql, dialect).map(plan);
  if (first && others.every((other) => other.sql === first.sql)) return first;
  return derivedPage({ body: statementBody(sql, dialect), top: [] }, dialect, offset, fetch);
}

/**
 * Another way to read a page that failed, or null. Oracle before 23ai refuses
 * FETCH beside two columns of one name (ORA-00918), which a join often has:
 * its driver can stop at the page instead. The statement was refused before it
 * ran, and one that is ambiguous itself gets the same error again.
 */
export function replanPage(
  plan: PagePlan,
  error: unknown,
  sql: string,
  dialect: string,
  offset: number,
  limit: number
): PagePlan | null {
  if (dialectFamily(dialect) !== 'oracle' || !plan.own || plan.read || !/\bORA-00918\b/.test(errorMessage(error))) return null;
  return asWritten(statementBody(sql, dialect), offset, limit + 1);
}

/**
 * The statement with a row limit added at its end, or null when it is not one
 * SELECT or limits itself. Unlike a page wrap it leaves the column names alone.
 * A few statements refuse it (a T-SQL UNION, a trailing OPTION): run those as
 * they were written.
 */
export function withRowLimit(sql: string, dialect: string, limit: number): string | null {
  if (!isPageableStatement(sql, dialect) || /\b(limit|fetch|top)\b/i.test(sql)) return null;
  const d = dialect.toLowerCase();
  const statement = statementBody(sql, dialect);
  if (isSubsetDialect(d)) return pageSubsetSelect(statement, 0, limit);
  // On a new line, so a trailing comment cannot swallow it.
  if (isTsqlDialect(d)) {
    const order = isOrdered(sql, dialect) ? '' : 'ORDER BY (SELECT NULL) ';
    return `${statement}\n${order}OFFSET 0 ROWS FETCH NEXT ${limit} ROWS ONLY`;
  }
  if (d === 'oracle' || d === 'db2') return `${statement}\nFETCH FIRST ${limit} ROWS ONLY`;
  return `${statement}\nLIMIT ${limit}`;
}

const isOrdered = (sql: string, dialect: string) => statementReadings(sql, dialect).some(({ top }) => orderByAt(top) >= 0);

/** Longest key a compare run orders by: more columns than this is not a key. */
const MAX_ORDER_COLUMNS = 8;

/**
 * `orderBy` from a request: plain column names, or nothing. Anything else is
 * refused, never quoted into SQL as given.
 */
export function parseSqlOrderBy(raw: unknown): { ok: true; value?: string[] } | { ok: false; error: string } {
  if (raw == null) return { ok: true, value: undefined };
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ORDER_COLUMNS) {
    return { ok: false, error: `orderBy must be 1 to ${MAX_ORDER_COLUMNS} column names` };
  }
  if (!raw.every((c) => typeof c === 'string' && isSafeSeekColumn(c))) {
    return { ok: false, error: 'orderBy must be plain column names' };
  }
  return { ok: true, value: raw as string[] };
}

/**
 * One page of `sql` in `orderBy` order: the order goes on the outer query,
 * where every engine honours it (an ORDER BY inside a derived table is not
 * guaranteed to survive, and SQL Server refuses one without TOP or OFFSET —
 * so on SQL Server a plain top-level ORDER BY of the statement is dropped;
 * the outer one decides anyway). Fetches `limit + 1` so the caller learns
 * whether more rows follow. A compare run reads both sides this way.
 */
export function wrapSqlForOrderedPage(
  sql: string,
  dialect: string,
  orderBy: readonly string[],
  offset: number,
  limit: number
): string {
  const d = dialect.toLowerCase();
  const inner = statementBody(sql, dialect);
  const fetchLimit = limit + 1;
  const orderSql = orderBy.map((c) => quoteSqlIdentifier(c, dialect)).join(', ');
  if (isTsqlDialect(d)) {
    return `SELECT * FROM (${tsqlDerived(sql, dialect)}) AS ${PAGE_ALIAS} ORDER BY ${orderSql} OFFSET ${offset} ROWS FETCH NEXT ${fetchLimit} ROWS ONLY`;
  }
  if (d === 'oracle') {
    return `SELECT * FROM (${inner}) ${PAGE_ALIAS} ORDER BY ${orderSql} OFFSET ${offset} ROWS FETCH NEXT ${fetchLimit} ROWS ONLY`;
  }
  if (d === 'db2') {
    return `SELECT * FROM (${inner}) AS ${PAGE_ALIAS} ORDER BY ${orderSql} OFFSET ${offset} ROWS FETCH FIRST ${fetchLimit} ROWS ONLY`;
  }
  return `SELECT * FROM (${inner}) AS ${PAGE_ALIAS} ORDER BY ${orderSql} LIMIT ${fetchLimit} OFFSET ${offset}`;
}

/** A T-SQL statement fit for a derived table: every column named, and no ORDER BY unless its own TOP or OFFSET needs it. */
function tsqlDerived(sql: string, dialect: string): string {
  const statement = statementReadings(sql, dialect)[0];
  if (!statement) return statementBody(sql, dialect);
  const { body, top } = statement;
  const at = clauseAt(top, 'TOP', 'OFFSET') === -1 ? orderByAt(top) : -1;
  if (at === -1) return nameSelectColumns(statement);
  return nameSelectColumns({ body: body.slice(0, top[at]!.start).trimEnd(), top: top.slice(0, at) });
}

export interface SqlSeek {
  columns: string[];
  values: unknown[];
  descending?: boolean | boolean[];
}

export function parseSqlSeek(raw: unknown): { ok: true; value?: SqlSeek } | { ok: false; error: string } {
  if (raw == null) return { ok: true, value: undefined };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'seek must be an object with columns and values' };
  }
  const o = raw as { columns?: unknown; values?: unknown; descending?: unknown };
  if (!Array.isArray(o.columns) || !Array.isArray(o.values)) {
    return { ok: false, error: 'seek.columns and seek.values must be arrays' };
  }
  if (o.columns.some((c) => typeof c !== 'string')) {
    return { ok: false, error: 'seek.columns must be strings' };
  }
  let descending: boolean | boolean[] | undefined;
  if (typeof o.descending === 'boolean') descending = o.descending;
  else if (Array.isArray(o.descending) && o.descending.every((d) => typeof d === 'boolean')) {
    descending = o.descending;
  } else if (o.descending != null) {
    return { ok: false, error: 'seek.descending must be a boolean or boolean[]' };
  }
  return {
    ok: true,
    value: { columns: o.columns as string[], values: o.values, descending },
  };
}

function descAt(seek: SqlSeek, i: number): boolean {
  if (Array.isArray(seek.descending)) return Boolean(seek.descending[i]);
  return Boolean(seek.descending);
}

/** Last-Id / keyset wrap. OFFSET is not used; +1 probe row still applies. */
export function wrapSqlForSeek(
  sql: string,
  dialect: string,
  seek: SqlSeek,
  limit: number,
  existingParamCount: number
): { sql: string; seekParams: unknown[] } | { error: string } {
  if (!seek.columns.length || seek.columns.length !== seek.values.length) {
    return { error: 'seek.columns and seek.values must be the same non-empty length' };
  }
  if (!seek.columns.every(isSafeSeekColumn)) {
    return { error: 'seek.columns must be plain identifiers' };
  }
  const parsed = parseTopLevelOrderBy(sql);
  if (!parsed) {
    return { error: 'Last Id paging requires a top-level ORDER BY on columns' };
  }
  const orderCols = parsed.terms.map((t) => t.column.toLowerCase());
  const seekCols = seek.columns.map((c) => c.toLowerCase());
  if (seekCols.length > orderCols.length || seekCols.some((c, i) => c !== orderCols[i])) {
    return { error: 'seek.columns must match the ORDER BY prefix' };
  }
  const d = dialect.toLowerCase();
  const style = placeholderStyleFor(d);
  const inner = isTsqlDialect(d) ? tsqlDerived(sql, dialect) : statementBody(sql, dialect);
  const fetchLimit = limit + 1;
  const clauses: string[] = [];
  const seekParams: unknown[] = [];
  const nextPh = (): string => {
    const idx = existingParamCount + seekParams.length;
    return renderPlaceholder(style, idx + 1);
  };
  for (let i = 0; i < seek.columns.length; i++) {
    const parts: string[] = [];
    for (let j = 0; j < i; j++) {
      parts.push(`${quoteSqlIdentifier(seek.columns[j]!, dialect)} = ${nextPh()}`);
      seekParams.push(seek.values[j]);
    }
    const cmp = descAt(seek, i) ? '<' : '>';
    parts.push(`${quoteSqlIdentifier(seek.columns[i]!, dialect)} ${cmp} ${nextPh()}`);
    seekParams.push(seek.values[i]);
    clauses.push(`(${parts.join(' AND ')})`);
  }
  const pred = clauses.join(' OR ');
  const orderSql = parsed.terms
    .map((t) => `${quoteSqlIdentifier(t.column, dialect)}${t.descending ? ' DESC' : ''}`)
    .join(', ');
  let wrapped: string;
  if (isTsqlDialect(d)) {
    wrapped = `SELECT * FROM (${inner}) AS ${PAGE_ALIAS} WHERE ${pred} ORDER BY ${orderSql} OFFSET 0 ROWS FETCH NEXT ${fetchLimit} ROWS ONLY`;
  } else if (d === 'oracle') {
    wrapped = `SELECT * FROM (${inner}) ${PAGE_ALIAS} WHERE ${pred} ORDER BY ${orderSql} OFFSET 0 ROWS FETCH NEXT ${fetchLimit} ROWS ONLY`;
  } else if (d === 'db2') {
    wrapped = `SELECT * FROM (${inner}) AS ${PAGE_ALIAS} WHERE ${pred} ORDER BY ${orderSql} OFFSET 0 ROWS FETCH FIRST ${fetchLimit} ROWS ONLY`;
  } else {
    wrapped = `SELECT * FROM (${inner}) AS ${PAGE_ALIAS} WHERE ${pred} ORDER BY ${orderSql} LIMIT ${fetchLimit}`;
  }
  return { sql: wrapped, seekParams };
}

/** After shaping, drop the probe row and set truncated/hasNext. */
export function trimPageProbe<T extends { rows: unknown[][]; rowCount: number; truncated: boolean }>(
  shaped: T,
  pageSize: number
): T & { hasNext: boolean } {
  const hasNext = shaped.rows.length > pageSize;
  const rows = hasNext ? shaped.rows.slice(0, pageSize) : shaped.rows;
  return {
    ...shaped,
    rows,
    rowCount: rows.length,
    truncated: hasNext || shaped.truncated,
    hasNext,
  };
}
