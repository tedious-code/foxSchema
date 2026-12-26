/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reads a migration script and says what would hurt in production: data it
 * destroys, statements that fail once a table has rows, locks that stop
 * writes, and renames that break the application still running.
 *
 * It reads text only and never connects, so it cannot know a table's size or
 * current types; messages say "may" where that decides. SQL inside a routine
 * body, a `DO` block or a string built at run time is not read.
 */
import { dialectFamily, isTrivia, splitSqlStatements, sqlReadingsFor, sqlTokens } from '@foxschema/sql';
import { foldIdent } from '../utilities/column-drop-text.js';

/** error: destroys data, or fails once the table has rows. warning: locks, rewrites, or breaks running code. */
export type LintSeverity = 'error' | 'warning';

export const LINT_RULES = {
  'drop-table': 'Drops a table, schema, database or partition and the rows in it',
  'drop-column': 'Drops a column and its values',
  truncate: 'Removes every row',
  'no-where': 'UPDATE or DELETE with no WHERE',
  'add-not-null': 'Adds a NOT NULL column with no default',
  'set-not-null': 'Makes an existing column NOT NULL',
  'change-type': 'Changes the type of an existing column',
  'table-rewrite': 'Rewrites the whole table under a lock',
  rename: 'Renames a table or column that running code may use',
  'blocking-index': 'Builds or drops an index in a way that blocks writes',
  'blocking-constraint': 'Checks every row, or builds an index, under a lock',
  'concurrently-in-transaction': 'CONCURRENTLY inside a transaction, which PostgreSQL refuses',
} as const;
export type LintRule = keyof typeof LINT_RULES;

export interface LintFinding {
  rule: LintRule;
  severity: LintSeverity;
  /** 1-based line of the statement. */
  line: number;
  message: string;
  /** What to do instead. */
  fix: string;
}

interface Tok {
  /** A bare word uppercased, or punctuation; '' for anything quoted. */
  v: string;
  /** The identifier as the engine compares it; '' when it is not one. */
  name: string;
  depth: number;
  start: number;
}

function read(sql: string, dialect: string): Tok[] {
  const out: Tok[] = [];
  let depth = 0;
  for (const t of sqlTokens(sql, sqlReadingsFor(sql, dialect)[0] ?? {})) {
    if (isTrivia(t)) continue;
    if (t.upper === ')') depth--;
    const quoted = t.kind === 'name' || (t.kind === 'string' && t.open === '"');
    const text = quoted ? sql.slice(t.start + t.open.length, t.end - t.close.length) : sql.slice(t.start, t.end);
    // SQL Server's `#t` is one name.
    const temp = t.kind === 'word' && out.at(-1)?.v === '#' ? out.pop()! : undefined;
    out.push({
      v: t.upper,
      name: quoted || t.kind === 'word' ? (temp ? '#' : '') + foldIdent(text, dialect, quoted) : '',
      depth,
      start: temp?.start ?? t.start,
    });
    if (t.upper === '(') depth++;
  }
  return out;
}

const is = (toks: Tok[], at: number, ...words: string[]) => words.every((w, i) => toks[at + i]?.v === w);
const has = (toks: Tok[], ...words: string[]) => toks.some((_, i) => is(toks, i, ...words));

/** Past any of these words, in any order. */
function skip(toks: Tok[], at: number, words: readonly string[]): number {
  while (words.includes(toks[at]?.v || ' ')) at++;
  return at;
}

/** `a.b.c` at `at`: its last part, and the index after it. */
function nameAt(toks: Tok[], at: number): { name: string; next: number } {
  let name = toks[at]?.name ?? '';
  let next = at + 1;
  while (toks[next]?.v === '.') {
    name = toks[next + 1]?.name ?? '';
    next += 2;
  }
  return { name, next };
}

/** Split at the commas of the list's own depth. */
function list(toks: Tok[]): Tok[][] {
  const depth = toks[0]?.depth ?? 0;
  const out: Tok[][] = [[]];
  for (const t of toks) {
    if (t.v === ',' && t.depth === depth) out.push([]);
    else out.at(-1)!.push(t);
  }
  return out.filter((part) => part.length > 0);
}

const TSQL_STARTS = new Set(['TRUNCATE', 'UPDATE', 'DELETE', 'INSERT', 'SELECT', 'MERGE', 'EXEC', 'EXECUTE', 'PRINT', 'DECLARE']);
const TSQL_OBJECTS = new Set(['TABLE', 'INDEX', 'SCHEMA', 'DATABASE', 'UNIQUE', 'CLUSTERED', 'NONCLUSTERED', 'COLUMNSTORE', 'VIEW', 'PROCEDURE', 'PROC', 'FUNCTION', 'TRIGGER', 'OR']);
const ROUTINES = new Set(['PROCEDURE', 'PROC', 'FUNCTION', 'TRIGGER']);

/**
 * SQL Server needs no `;`, and `GO` ends a batch: cut before each word that
 * starts a statement. A routine's body runs to the end of its batch and stays
 * in one piece.
 */
function cutTsql(toks: Tok[], sql: string): Tok[][] {
  const out: Tok[][] = [[]];
  let routine = false;
  toks.forEach((t, i) => {
    const prev = toks[i - 1]?.v ?? '';
    const next = toks[i + 1]?.v ?? '';
    if (t.v === 'GO' && isBatchEnd(lineAround(sql, t.start))) {
      routine = false;
      out.push([]);
      return;
    }
    const starts =
      !routine &&
      t.depth === 0 &&
      (['CREATE', 'ALTER', 'DROP'].includes(t.v)
        ? TSQL_OBJECTS.has(next) && prev !== 'OR'
        : TSQL_STARTS.has(t.v) && !['THEN', 'ON', 'FOR', '.', 'AS', 'GRANT', 'DENY', 'REVOKE', ','].includes(prev) && next !== 'STATISTICS');
    if (starts) {
      out.push([]);
      routine = [toks[i + 1], toks[i + 3]].some((w) => ROUTINES.has(w?.v ?? '')) && t.v !== 'DROP';
    }
    out.at(-1)!.push(t);
  });
  return out.filter((part) => part.length > 0);
}

/** `GO`, or `GO 5`, alone on its line. */
function isBatchEnd(line: string): boolean {
  const words = line.split('--')[0]!.trim().split(/\s+/);
  return words[0]!.toUpperCase() === 'GO' && words.length <= 2 && /^\d*$/.test(words[1] ?? '');
}

/** The whole line `at` is on. */
function lineAround(sql: string, at: number): string {
  const end = sql.indexOf('\n', at);
  return sql.slice(sql.lastIndexOf('\n', at - 1) + 1, end === -1 ? undefined : end).trimEnd();
}

const ACTIONS = new Set(['ADD', 'DROP', 'ALTER', 'MODIFY', 'CHANGE', 'RENAME', 'SET', 'VALIDATE', 'CONVERT', 'ENGINE', 'ATTACH', 'DETACH', 'OWNER', 'ENABLE', 'DISABLE', 'WITH', 'CHECK', 'NOCHECK', 'SWITCH', 'TRUNCATE', 'RESET', 'REPLICA', 'CLUSTER', 'INHERIT', 'NO', 'FORCE', 'ORDER', 'COMMENT', 'ALGORITHM', 'LOCK', 'AUTO_INCREMENT']);

/**
 * The changes one ALTER TABLE makes, each starting with its verb. `ADD (a int,
 * b int)` (Oracle, MySQL) and `ADD a int, b int` (SQL Server) are two each.
 */
function actions(toks: Tok[]): Tok[][] {
  const out: Tok[][] = [];
  /** What an item with no verb of its own continues: `DROP COLUMN a, b`. */
  let carried: Tok[] = [];
  for (const part of list(toks)) {
    const starts = ACTIONS.has(part[0]!.v);
    const head = starts ? skip(part, 1, ['COLUMN']) : 0;
    if (starts) carried = part.slice(0, head);
    if (starts && ['ADD', 'MODIFY', 'DROP'].includes(part[0]!.v) && part[head]?.v === '(') {
      const inner = part.slice(head + 1, part.at(-1)!.v === ')' ? -1 : undefined);
      for (const item of list(inner)) out.push([...carried, ...item]);
    } else out.push(starts ? part : [...carried, ...part]);
  }
  return out;
}

const NOT_A_COLUMN = new Set(['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK', 'INDEX', 'KEY', 'FULLTEXT', 'SPATIAL', 'EXCLUDE', 'PARTITION', 'DEFAULT', 'PERIOD', 'SYSTEM', 'PROJECTION', 'SUBPARTITION']);
const FILLS_ITSELF = ['DEFAULT', 'GENERATED', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'IDENTITY', 'SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'AS', 'ROWVERSION'];
/** PostgreSQL works these out per row, so adding the column writes every row. */
const PER_ROW = ['RANDOM', 'GEN_RANDOM_UUID', 'UUID_GENERATE_V4', 'UUIDV4', 'UUIDV7', 'CLOCK_TIMESTAMP', 'NEXTVAL', 'TIMEOFDAY', 'SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'STORED', 'IDENTITY'];

const IGNORE = /--[ \t]*fox-lint-ignore(-file)?(?=[\s:]|$)[ \t:]*([^\n]*)/g;

/** Rules the `-- fox-lint-ignore` comments in `sql` turn off; '*' is every rule. */
function ignored(sql: string, wholeFile: boolean): Set<string> {
  const out = new Set<string>();
  for (const [, file, rules] of sql.matchAll(IGNORE)) {
    if (!!file !== wholeFile) continue;
    // Anything after ` -- ` is the reason, for people.
    const names = rules!.split(/\s--\s/)[0]!.split(/[\s,]+/).filter(Boolean);
    for (const name of names.length ? names : ['*']) out.add(name);
  }
  return out;
}

export function lintMigration(sql: string, dialect: string): LintFinding[] {
  const d = dialect.trim().toLowerCase();
  const family = dialectFamily(d);
  const mysql = family === 'mysql';
  const mssql = family === 'sqlserver';
  // CockroachDB, YugabyteDB and Redshift share the syntax, not the locking.
  const postgres = d === 'postgres';

  const findings: LintFinding[] = [];
  const offInFile = ignored(sql, true);
  /** Tables this script creates: empty, and unknown to running code. */
  const fresh = new Set<string>();
  /** Tables with a constraint validated earlier: PostgreSQL then sets NOT NULL without a scan. */
  const validated = new Set<string>();
  let inTransaction = false;

  for (const { toks, line, off } of statements()) {
    const report = (rule: LintRule, severity: LintSeverity, message: string, fix: string) => {
      if ([rule, '*'].some((r) => off.has(r) || offInFile.has(r))) return;
      findings.push({ rule, severity, line, message, fix });
    };

    const verb = toks[0]!.v;
    if (verb === 'BEGIN' || is(toks, 0, 'START', 'TRANSACTION')) inTransaction = true;
    else if (verb === 'COMMIT' || verb === 'ROLLBACK' || verb === 'END') inTransaction = false;
    else if (verb === 'CREATE') create();
    else if (verb === 'DROP') drop();
    else if (verb === 'TRUNCATE') {
      const table = nameAt(toks, skip(toks, 1, ['TABLE', 'ONLY'])).name;
      if (!fresh.has(table)) report('truncate', 'error', `TRUNCATE removes every row of ${table}.`, 'Keep a copy of the rows first, or delete only the rows you mean.');
    } else if (verb === 'UPDATE' || verb === 'DELETE' || verb === 'WITH') withoutWhere();
    else if (is(toks, 0, 'ALTER', 'TABLE')) alterTable();
    else if (is(toks, 0, 'RENAME', 'TABLE')) rename(nameAt(toks, skip(toks, 2, ['IF', 'EXISTS'])).name);
    else if (toks.some((t) => t.v === 'SP_RENAME')) rename('an object');
    else if (postgres && (verb === 'CLUSTER' || is(toks, 0, 'VACUUM', 'FULL') || (verb === 'VACUUM' && has(toks, 'FULL')))) {
      report('table-rewrite', 'warning', `${verb === 'VACUUM' ? 'VACUUM FULL' : verb} rewrites the table and blocks reads and writes until it ends.`, 'Run it in a maintenance window, or use pg_repack.');
    } else if (postgres && verb === 'REINDEX' && !has(toks, 'CONCURRENTLY')) {
      report('blocking-index', 'warning', 'REINDEX blocks writes to the table until it ends.', 'Use REINDEX … CONCURRENTLY.');
    }
    if (inTransaction && postgres && ['CREATE', 'DROP', 'REINDEX'].includes(verb) && has(toks, 'CONCURRENTLY')) {
      report('concurrently-in-transaction', 'error', 'PostgreSQL refuses CONCURRENTLY inside a transaction.', 'Move this statement to a migration that runs outside a transaction.');
    }

    function create() {
      let at = skip(toks, 1, ['OR', 'REPLACE', 'GLOBAL', 'LOCAL', 'TEMP', 'TEMPORARY', 'UNLOGGED', 'COLUMN', 'ROW']);
      if (toks[at]?.v === 'TABLE') {
        fresh.add(nameAt(toks, skip(toks, at + 1, ['IF', 'NOT', 'EXISTS'])).name);
        return;
      }
      at = skip(toks, at, ['UNIQUE', 'CLUSTERED', 'NONCLUSTERED', 'COLUMNSTORE', 'BITMAP']);
      if (toks[at]?.v !== 'INDEX') return;
      const on = toks.findIndex((t, i) => i > at && t.v === 'ON');
      const table = nameAt(toks, skip(toks, on + 1, ['ONLY'])).name;
      if (on === -1 || fresh.has(table)) return;
      if (postgres && !has(toks, 'CONCURRENTLY')) {
        report('blocking-index', 'warning', `Building this index blocks writes to ${table} until it ends.`, 'Use CREATE INDEX CONCURRENTLY, outside a transaction.');
      } else if (mssql && !has(toks, 'ONLINE', '=', 'ON')) {
        report('blocking-index', 'warning', `Building this index blocks writes to ${table} until it ends.`, 'Add WITH (ONLINE = ON) where the edition has it (Enterprise, Azure SQL).');
      } else if (family === 'oracle' && !has(toks, 'ONLINE')) {
        report('blocking-index', 'warning', `Building this index blocks writes to ${table} until it ends.`, 'Add ONLINE where the edition has it (Enterprise).');
      }
    }

    function drop() {
      const what = toks[1]?.v;
      const { name } = nameAt(toks, skip(toks, 2, ['IF', 'EXISTS']));
      if (what === 'TABLE' || what === 'SCHEMA' || what === 'DATABASE') {
        if (what !== 'TABLE' || !fresh.has(name)) {
          report('drop-table', 'error', `DROP ${what} removes ${name} and every row in it.`, 'Back it up first, and drop it only after nothing reads it.');
        }
      } else if (what === 'INDEX' && postgres && !has(toks, 'CONCURRENTLY')) {
        report('blocking-index', 'warning', 'DROP INDEX blocks reads and writes on its table while it waits for its lock.', 'Use DROP INDEX CONCURRENTLY, outside a transaction.');
      }
    }

    function withoutWhere() {
      const at = toks.findIndex((t) => t.depth === 0 && (t.v === 'UPDATE' || t.v === 'DELETE'));
      // `SELECT … FOR UPDATE` after a WITH changes nothing.
      if (at === -1 || toks[at - 1]?.v === 'FOR') return;
      if (toks.some((t, i) => i > at && t.depth === 0 && t.v === 'WHERE')) return;
      const { name } = nameAt(toks, skip(toks, at + 1, ['FROM', 'ONLY', 'LOW_PRIORITY', 'IGNORE', 'QUICK']));
      if (fresh.has(name)) return;
      // A join picks its rows with ON.
      if (toks.some((t, i) => i > at && t.depth === 0 && t.v === 'JOIN')) return;
      report('no-where', 'error', `${toks[at]!.v} with no WHERE changes every row of ${name}.`, 'Add a WHERE. For a backfill, update in batches.');
    }

    function rename(what: string) {
      if (fresh.has(what)) return;
      report('rename', 'warning', `Renaming ${what} breaks code that still uses the old name.`, 'Add the new name, move the code over, then drop the old one.');
    }

    function alterTable() {
      const { name: table, next } = nameAt(toks, skip(toks, 2, ['IF', 'EXISTS', 'ONLY']));
      const parts = actions(toks.slice(next));
      if (parts.some((a) => a[0]!.v === 'VALIDATE')) validated.add(table);
      if (parts.some((a) => is(a, 0, 'RENAME', 'TO')) && fresh.has(table)) fresh.add(parts[0]!.at(-1)!.name);
      if (fresh.has(table)) return;
      for (const action of parts) alter(table, action);
    }

    function alter(table: string, a: Tok[]) {
      const at = skip(a, 1, ['COLUMN', 'IF', 'NOT', 'EXISTS']);
      const column = a[at]?.name ?? '';
      const saysColumn = a[1]?.v === 'COLUMN';
      const isColumn = saysColumn || !NOT_A_COLUMN.has(a[at]?.v ?? '');
      switch (a[0]!.v) {
        case 'DROP':
          if (a[at]?.v === 'PARTITION') {
            report('drop-table', 'error', `Dropping a partition of ${table} removes its rows.`, 'Back the partition up, or detach it first.');
          } else if (isColumn && (saysColumn || !mssql)) {
            // SQL Server's `DROP name` is a constraint.
            report('drop-column', 'error', `Dropping ${table}.${column} removes its values, and code that still reads it fails.`, 'Stop using the column first, then drop it in a later release.');
          }
          return;
        case 'ADD':
        case 'WITH': {
          if (!isColumn || a[0]!.v === 'WITH') return addConstraint(table, a);
          if (has(a, 'NOT', 'NULL') && !FILLS_ITSELF.some((w) => has(a, w)) && family !== 'clickhouse') {
            if (mysql) {
              report('add-not-null', 'warning', `Rows already in ${table} get an empty ${column} ('' or 0), without an error.`, 'Give it a DEFAULT, or add it as NULL, fill it, then make it NOT NULL.');
            } else {
              report('add-not-null', 'error', `Adding ${column} fails if ${table} has rows: they would have no value for it.`, 'Give it a DEFAULT, or add it as NULL, fill it, then make it NOT NULL.');
            }
          }
          if (postgres && PER_ROW.some((w) => has(a.slice(at + 1), w))) {
            report('table-rewrite', 'warning', `Adding ${column} writes every row of ${table} and blocks reads and writes until it ends.`, 'Add the column empty, set the default in a second statement, then fill old rows in batches.');
          }
          if (postgres && (has(a, 'UNIQUE') || has(a, 'PRIMARY', 'KEY'))) buildsIndex(table);
          return;
        }
        case 'MODIFY':
        case 'CHANGE':
          if (a[0]!.v === 'CHANGE' && a[at + 1]?.name !== column) rename(`${table}.${column}`);
          return changesType(table, column);
        case 'ALTER':
          if (!isColumn) return;
          if (has(a, 'SET', 'NOT', 'NULL')) return setNotNull(table, column);
          if (a[at + 1]?.v === 'TYPE' || has(a, 'SET', 'DATA', 'TYPE') || (mssql && !['ADD', 'DROP'].includes(a[at + 1]?.v ?? ''))) changesType(table, column);
          return;
        case 'RENAME':
          if (['CONSTRAINT', 'INDEX', 'KEY', 'PARTITION'].includes(a[1]?.v ?? '')) return;
          return rename(a[1]?.v === 'TO' || a[1]?.v === 'AS' ? table : `${table}.${column}`);
        case 'SET':
          if (postgres && ['TABLESPACE', 'LOGGED', 'UNLOGGED'].includes(a[1]?.v ?? '')) {
            report('table-rewrite', 'warning', `SET ${a[1]!.v} rewrites ${table} and blocks reads and writes until it ends.`, 'Run it in a maintenance window.');
          }
          return;
        case 'TRUNCATE':
          report('truncate', 'error', `This removes every row of a partition of ${table}.`, 'Back the partition up first.');
      }
    }

    function changesType(table: string, column: string) {
      const lock = family === 'clickhouse' || family === 'sqlite' ? '' : ` It may also rewrite ${table} and block writes.`;
      report('change-type', 'warning', `Changing the definition of ${table}.${column} fails, or loses data, for values that do not fit it.${lock}`, 'Check the current values, or add a new column, copy in batches, and switch over.');
    }

    function setNotNull(table: string, column: string) {
      if (postgres && validated.has(table)) return;
      report(
        'set-not-null',
        'warning',
        `Making ${table}.${column} NOT NULL fails if any row has none${postgres ? ', and scans the whole table while blocking reads and writes' : ''}.`,
        postgres
          ? 'Add CHECK (… IS NOT NULL) NOT VALID, VALIDATE it in a later statement, then SET NOT NULL.'
          : 'Fill the empty values first.',
      );
    }

    function buildsIndex(table: string) {
      report('blocking-constraint', 'warning', `This builds an index on ${table} and blocks reads and writes until it ends.`, 'Build it with CREATE UNIQUE INDEX CONCURRENTLY, then add the constraint USING INDEX.');
    }

    function addConstraint(table: string, a: Tok[]) {
      if (!postgres) return;
      if ((has(a, 'UNIQUE') || has(a, 'PRIMARY', 'KEY') || has(a, 'EXCLUDE')) && !has(a, 'USING', 'INDEX')) return buildsIndex(table);
      if ((has(a, 'FOREIGN', 'KEY') || has(a, 'CHECK')) && !has(a, 'NOT', 'VALID')) {
        report('blocking-constraint', 'warning', `This checks every row of ${table} while blocking writes.`, 'Add it NOT VALID, then VALIDATE CONSTRAINT in a separate transaction.');
      }
    }
  }
  return findings;

  function* statements(): Generator<{ toks: Tok[]; line: number; off: Set<string> }> {
    let from = 0;
    for (const statement of splitSqlStatements(sql, d)) {
      const { start, end } = statement;
      // Comments above a statement speak for it; one after the last `;` on the
      // same line does not.
      const rest = from === 0 ? -1 : sql.indexOf('\n', from);
      let above = Math.min(from === 0 ? 0 : rest === -1 ? start : rest, start);
      from = end;
      if (statement.kind !== 'sql') continue;
      const toks = read(sql.slice(start, end), d);
      for (const part of toks.length === 0 ? [] : mssql ? cutTsql(toks, sql.slice(start, end)) : [toks]) {
        const last = start + part.at(-1)!.start;
        const off = ignored(sql.slice(above, last), false);
        above = last;
        if (part.at(-1)!.v === ';') part.pop();
        if (part.length > 0) yield { toks: part, line: sql.slice(0, start + part[0]!.start).split('\n').length, off };
      }
    }
  }
}
