import { ConnectionFactory, getAdapter, ReadBudget, type ConnectionOptions } from '@foxschema/db';
import { errorMessage, isSubsetDialect } from '@foxschema/sql';
import { redactCredentials } from '../../platform/http/redact';
import { cancellerFor } from './statement-cancel.service';
import { discardConnection, enterReadOnly, leaveReadOnly, readOnlySessionSql } from './read-only-session.service';
import {
  isPageableStatement,
  planPage,
  replanPage,
  syntaxProbeSql,
  trimPageProbe,
  wrapSqlForOrderedPage,
  wrapSqlForSeek,
  type PagePlan,
  type SqlSeek,
} from './sql-page-wrap.service';
import { unnamedColumn } from './statement-clauses';

/**
 * Helpers behind POST /api/sql/execute (SQL Editor). One request = one
 * credential + N statements; the frontend fans out across credentials with
 * parallel requests. Statements run sequentially on one connection (so
 * SET CURRENT SCHEMA / search_path sticks); each result is isolated so one
 * broken statement doesn't hide the others.
 */

export interface StatementResultOk {
  ok: true;
  columns: string[];
  /** Rows as arrays in `columns` order, cells JSON-safe (BigInt→string, Date→ISO). */
  rows: unknown[][];
  rowCount: number;
  /** True when the driver returned more rows than maxRows and the tail was dropped. */
  truncated: boolean;
  /** True when another page is available (page probe). */
  hasNext?: boolean;
  /**
   * The run reached RESULT_LIMIT_MB here, so rows are missing: `truncated` is
   * true, and the next page would skip them, so `hasNext` is not.
   */
  sizeLimitMb?: number;
  durationMs: number;
}
export interface StatementResultErr {
  ok: false;
  error: string;
  durationMs: number;
}
export type StatementResult = StatementResultOk | StatementResultErr;

/**
 * A connection pinned to one editor tab and destination (editor-session.service).
 *
 * `runStatements` runs on it as is — it never acquires, releases or closes it —
 * and reports each statement through the hooks, which track the session's
 * transaction and notice a lost connection.
 */
export interface StatementSession {
  readonly connection: unknown;
  /** The saved schema is applied once, when the session opens — not on every request. */
  schemaApplied: boolean;
  /** Before a statement runs. A result returned here stands in for running it. */
  before(sql: string): Promise<StatementResult | null>;
  /**
   * After a statement ran. `lost` replaces the statement's error, and nothing
   * after it runs: the connection, and any transaction on it, is gone.
   * `error` is what the driver threw, when it failed — its code says whether
   * the connection was lost better than the message does.
   */
  after(sql: string, result: StatementResult, error?: unknown): Promise<{ lost?: string } | void>;
}

/** How `runStatements` gets its connection when the caller does not pass one. */
export interface RunConnection {
  /** Run on this pinned editor session. */
  session?: StatementSession;
  /**
   * Open a connection of its own (`pooled: false`) and close it afterwards,
   * rather than borrowing one from the shared pool: the batch steers a
   * transaction, and a pooled connection must never go back mid-transaction.
   */
  dedicated?: boolean;
  /**
   * The caller may only read: run the statements in a session the database
   * keeps read-only (`readOnlySessionSql`, read-only-session.service), so a write the classifier
   * did not see — inside a function body, or a side-effect function it has no
   * name for — is refused by the database. The session is put back as it was
   * before the connection is released. Engines with no such session run as
   * before; the classifier is their only gate.
   */
  readOnly?: boolean;
  /**
   * The user pressed Stop: the running statement is cancelled in the database
   * (statement-cancel.service), nothing after it runs, and One transaction
   * rolls back.
   */
  signal?: AbortSignal;
}


export const MAX_STATEMENTS = 25;
export const MAX_STATEMENT_LENGTH = 100_000;

/** A statement `runStatements` will accept: a non-blank, length-capped string. */
export function isRunnableStatement(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_STATEMENT_LENGTH;
}
const MAX_ROWS_CAP = 5000;
/**
 * The most one run may return, all its statements together. A result past the
 * process's memory ends the server for everyone, and one past about 500 MB
 * cannot be sent as JSON, which can take six bytes for one character.
 */
export const RESULT_LIMIT_MB = 64;
/** Bytes of a binary cell the grid shows. */
const BINARY_SHOWN = 32;

export function resultBudget(): ReadBudget {
  // One byte more than is shown says that there were more.
  return new ReadBudget(RESULT_LIMIT_MB * 1024 * 1024, BINARY_SHOWN + 1);
}

/** Mark a result the budget cut short. */
function noteSizeLimit(result: StatementResultOk, budget: ReadBudget): StatementResultOk {
  return budget.cut ? { ...result, truncated: true, hasNext: false, sizeLimitMb: RESULT_LIMIT_MB } : result;
}
const DEFAULT_MAX_ROWS = 200;

export function clampMaxRows(v: unknown): number {
  const n = typeof v === 'number' ? Math.floor(v) : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_MAX_ROWS;
  return Math.min(Math.max(n, 1), MAX_ROWS_CAP);
}

/** One JSON-safe cell. Drivers hand back BigInt/Date/Buffer/objects that JSON.stringify either rejects or mangles. */
function serializeCell(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) {
    // Display-only hex. Long values are truncated for payload size — Peek / result
    // grid CRUD refuses tables with binary columns so this string is never written
    // back (see assessPeekEditability / columnTypeIsBinary).
    // Cut before converting: the hex of a large file would take twice its size.
    const head = Buffer.from(v.buffer, v.byteOffset, Math.min(v.byteLength, BINARY_SHOWN)).toString('hex');
    return `0x${head}${v.byteLength > BINARY_SHOWN ? '…' : ''}`;
  }
  if (typeof v === 'object' && v !== null) {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return v;
}

/**
 * Shape raw driver rows into {columns, rows} for the grid. Column names are the
 * union of keys over the first 50 kept rows (empty result ⇒ no column names —
 * accepted v1 limitation, the UI shows "0 rows"). Non-array driver results
 * (e.g. a mysql2 OkPacket from a write) are treated as an empty result set.
 */
export function shapeRows(raw: unknown, maxRows: number): Omit<StatementResultOk, 'ok' | 'durationMs'> {
  const all: Record<string, unknown>[] = Array.isArray(raw) ? raw : [];
  const truncated = all.length > maxRows;
  const kept = truncated ? all.slice(0, maxRows) : all;

  const colSet = new Set<string>();
  for (const row of kept.slice(0, 50)) {
    if (row && typeof row === 'object') for (const k of Object.keys(row)) colSet.add(k);
  }
  const columns = [...colSet];
  const rows = kept.map((r) => columns.map((c) => serializeCell(r?.[c])));
  return { columns, rows, rowCount: kept.length, truncated };
}

/**
 * Shape positional driver rows for the grid.
 *
 * The counterpart to {@link shapeRows} for drivers that can return rows as
 * arrays. Duplicate column names survive here, which is the whole point: a
 * join selecting `id` from four tables keeps four `id` columns instead of one.
 */
export function shapePositional(
  raw: { columns: string[]; rows: unknown[][] },
  maxRows: number
): Omit<StatementResultOk, 'ok' | 'durationMs'> {
  const all = Array.isArray(raw.rows) ? raw.rows : [];
  const truncated = all.length > maxRows;
  const kept = truncated ? all.slice(0, maxRows) : all;
  const columns = Array.isArray(raw.columns) ? raw.columns : [];
  return {
    // SQL Server leaves an expression without an alias unnamed.
    columns: columns.map((name, i) => name || unnamedColumn(i)),
    rows: kept.map((r) => columns.map((_, i) => serializeCell(r?.[i]))),
    rowCount: kept.length,
    truncated,
  };
}

/**
 * Run statements in order against one credential, isolating failures per statement.
 * Applies `schema` the same way migration does (connection option + adapter
 * setCurrentSchema) so unqualified names resolve — e.g. DB2 CURRENT SCHEMA
 * instead of the auth-id default (CARTER.ORDERS).
 */
export async function runStatements(
  dialect: string,
  option: ConnectionOptions,
  statements: string[],
  maxRows: number,
  schema?: string,
  offset = 0,
  /** Bind parameters per statement, aligned by index. Missing = no params. */
  paramsList: readonly (readonly unknown[])[] = [],
  seek?: SqlSeek,
  /**
   * Stop at the first failed statement and leave the rest unrun. The results
   * then end at that failure. A sequence whose later steps assume the earlier
   * ones (Clone Table renames, then recreates) needs this; the editor runs
   * every statement and reports each.
   */
  stopOnError = false,
  /**
   * BEGIN before the first statement and COMMIT only when every one succeeds.
   * A failure rolls the whole batch back and leaves later statements unrun.
   * The route refuses a batch with a statement that commits implicitly (DDL on
   * MySQL/Oracle/CockroachDB, Db2's ADMIN_CMD — `oneTransactionRefusal`), so
   * what reaches here can be rolled back as a whole.
   */
  transaction = false,
  /**
   * Order each page by these columns (outer ORDER BY, `wrapSqlForOrderedPage`).
   * A compare run reads both sides this way, so the same keys line up.
   * Ignored with `seek`, and by the SQL-subset stores (Redis, MongoDB).
   */
  orderBy?: readonly string[],
  /** A pinned editor session, or a dedicated connection; the shared pool otherwise. */
  run: RunConnection = {}
): Promise<StatementResult[]> {
  const schemaName = (schema ?? option.schema)?.trim() || '';
  const optionWithSchema: ConnectionOptions = schemaName
    ? { ...option, schema: schemaName }
    : option;

  const adapter = getAdapter(dialect);
  const { session, signal } = run;
  // Stopped while it waited its turn: nothing has run, and nothing will.
  if (signal?.aborted) return [];
  const connection = session
    ? session.connection
    : run.dedicated
      ? await ConnectionFactory.create(dialect, optionWithSchema, { pooled: false })
      : await ConnectionFactory.create(dialect, optionWithSchema);
  let inTransaction = false;
  const budget = resultBudget();
  const readOnly = run.readOnly ? readOnlySessionSql(dialect) : null;
  /** The read-only session is on, and must be put back before the connection goes. */
  let readOnlyOn = false;
  /** Set once Stop asked the database to cancel; settled before the connection is used for anything else. */
  let cancelling: Promise<void> | undefined;
  let onStop: (() => void) | undefined;
  const settleCancel = async () => {
    if (onStop) signal?.removeEventListener('abort', onStop);
    onStop = undefined;
    await cancelling;
  };
  try {
    if (signal) {
      const cancel = await cancellerFor(dialect, optionWithSchema, connection);
      if (cancel) {
        onStop = () => void (cancelling = cancel());
        signal.addEventListener('abort', onStop, { once: true });
      }
    }
    if (schemaName && !session?.schemaApplied) {
      await adapter.setCurrentSchema(connection, schemaName);
      if (session) session.schemaApplied = true;
    }
    if (readOnly) {
      readOnlyOn = true;
      await enterReadOnly(dialect, connection, readOnly);
    }
    /**
     * Said again before every statement after the first: a function the
     * previous statement called can turn the session default back off
     * (PostgreSQL `set_config('default_transaction_read_only', 'off', false)`
     * runs fine inside a READ ONLY transaction), and the next statement would
     * then run read-write. Not needed inside one transaction, whose access
     * mode is fixed once it starts.
     */
    const reassertReadOnly = readOnly !== null && !readOnly.transaction && !transaction;
    if (transaction) {
      await adapter.beginTransaction(connection);
      inTransaction = true;
    }

    const results: StatementResult[] = [];
    /** What the driver threw for a failed result. */
    const thrown = new WeakMap<StatementResult, unknown>();
    for (const [index, original] of statements.entries()) {
      if (signal?.aborted) break;
      if ((stopOnError || transaction) && results.at(-1)?.ok === false) break;
      if (session) {
        const stood = await session.before(original);
        if (stood) {
          results.push(stood);
          continue;
        }
      }
      if (reassertReadOnly && index > 0) {
        const started = Date.now();
        try {
          await enterReadOnly(dialect, connection, readOnly!, false);
        } catch (error: unknown) {
          // Never run it read-write: stop here.
          results.push({ ok: false, error: redactCredentials(errorMessage(error)), durationMs: Date.now() - started });
          break;
        }
      }
      const before = results.length;
      await runOne(index, original);
      if (session && results.length > before) {
        const verdict = await session.after(original, results.at(-1)!, thrown.get(results.at(-1)!));
        if (verdict?.lost) {
          const last = results.at(-1)!;
          results[results.length - 1] = { ok: false, error: verdict.lost, durationMs: last.durationMs };
          break;
        }
      }
    }
    // Before COMMIT or ROLLBACK, so a late cancel cannot hit that instead.
    await settleCancel();
    if (inTransaction) {
      if (signal?.aborted || results.some((result) => !result.ok)) await adapter.rollbackTransaction(connection);
      else await adapter.commitTransaction(connection);
      inTransaction = false;
    }
    return results;

    async function runOne(index: number, sql: string): Promise<void> {
      const started = Date.now();
      // Placeholders survive paging (it only adds text around the SQL), so the
      // same positional params apply on either path.
      const params = [...(paramsList[index] ?? [])];
      const pushErr = (message: string, error?: unknown) => {
        const result: StatementResult = { ok: false, error: redactCredentials(message), durationMs: Date.now() - started };
        if (error !== undefined) thrown.set(result, error);
        results.push(result);
      };
      const pushUnwrappedOk = async () => {
        // Positional first: it is the only path that survives a join whose
        // tables share a column name. Drivers without it keep the old one.
        // It cannot be paged, so the driver is told to keep no more rows than
        // the grid shows, and one to know there were more. The statement still
        // runs to its end.
        const keep = maxRows + 1;
        budget.start();
        const positional = ConnectionFactory.executePositional(dialect, connection, sql, params, keep, budget);
        const shaped = positional
          ? shapePositional(await positional, maxRows)
          : shapeRows(
              await ConnectionFactory.executeOnConnection<Record<string, unknown>>(
                dialect,
                connection,
                sql,
                params,
                keep,
                budget
              ),
              maxRows
            );
        // A write returns no result set; its rowCount is what the driver says
        // it changed (pg rowCount, mysql2 affectedRows, mssql / oracledb
        // rowsAffected, better-sqlite3 changes), not the empty set's 0.
        // Optional call: ConnectionFactory doubles in the session tests predate it.
        if (shaped.columns.length === 0 && shaped.rows.length === 0) {
          const affected = ConnectionFactory.affectedRows?.(dialect, connection);
          if (affected !== undefined) shaped.rowCount = affected;
        }
        results.push(noteSizeLimit({ ok: true, ...shaped, hasNext: false, durationMs: Date.now() - started }, budget));
      };

      // Non-SELECT/DDL/utility: never wrap (avoids a failed subquery attempt).
      // Paging requires a wrap — fail closed when offset > 0.
      if (!isPageableStatement(sql, dialect)) {
        if (offset > 0) {
          pushErr('Cannot page a non-SELECT statement');
          return;
        }
        try {
          await pushUnwrappedOk();
        } catch (error: unknown) {
          pushErr(errorMessage(error), error);
        }
        return;
      }

      let paged: PagePlan =
        orderBy?.length && !seek && !isSubsetDialect(dialect)
          ? { sql: wrapSqlForOrderedPage(sql, dialect, orderBy, offset, maxRows) }
          : planPage(sql, dialect, offset, maxRows, params.length > 0);
      if (seek && offset === 0) {
        const keyed = wrapSqlForSeek(sql, dialect, seek, maxRows, params.length);
        if ('error' in keyed) {
          pushErr(keyed.error);
          return;
        }
        paged = { sql: keyed.sql };
        params.push(...keyed.seekParams);
      } else if (seek && offset > 0) {
        pushErr('Last Id paging cannot skip to an unvisited page; walk Next or use OFFSET when ORDER BY is not unique');
        return;
      }
      const readPage = async (plan: PagePlan) => {
        const { skip = 0, keep } = plan.read ?? {};
        budget.start(skip);
        const positional = ConnectionFactory.executePositional(dialect, connection, plan.sql, params, keep, budget);
        if (positional) {
          const { columns, rows } = await positional;
          return shapePositional({ columns, rows: skip > 0 ? rows.slice(skip) : rows }, maxRows + 1);
        }
        const rows = await ConnectionFactory.executeOnConnection<Record<string, unknown>>(
          dialect,
          connection,
          plan.sql,
          params,
          keep,
          budget
        );
        return shapeRows(skip > 0 ? rows.slice(skip) : rows, maxRows + 1);
      };
      try {
        const shaped = await readPage(paged).catch((error: unknown) => {
          const other = signal?.aborted ? null : replanPage(paged, error, sql, dialect, offset, maxRows);
          if (!other) throw error;
          return readPage((paged = other));
        });
        const text = shaped.rows[0]?.[0];
        if (paged.maxText && typeof text === 'string' && text.length > paged.maxText) {
          pushErr(`The result is longer than ${paged.maxText.toLocaleString('en-US')} characters. Read fewer rows, for example with TOP.`);
          return;
        }
        const page = trimPageProbe(shaped, maxRows);
        results.push(
          noteSizeLimit(
            {
              ok: true,
              columns: page.columns,
              rows: page.rows,
              rowCount: page.rowCount,
              truncated: page.truncated,
              hasNext: page.hasNext,
              durationMs: Date.now() - started,
            },
            budget
          )
        );
      } catch (error: unknown) {
        const wrapMsg = errorMessage(error);
        // Redis and MongoDB page with LIMIT/OFFSET on the statement itself, not
        // a wrapper, so their error is the statement's: "Paging failed" plus a
        // "Wrapped SQL" line would blame a page that never failed.
        if (isSubsetDialect(dialect)) {
          pushErr(wrapMsg, error);
          return;
        }
        // The error may quote the page's own LIMIT or wrapper. EXPLAIN the statement itself so the error is the one the
        // reader can act on — planned, never run, so it reads no rows. Only
        // after the wrap fails, and only at the first page.
        // Not inside an aborted transaction (PostgreSQL family): the probe
        // would fail with "current transaction is aborted" and hide the real error.
        const probe =
          !signal?.aborted && !seek && offset === 0 && ConnectionFactory.transactionState(dialect, connection) !== 'failed'
            ? syntaxProbeSql(sql, dialect)
            : null;
        if (probe) {
          try {
            const positional = ConnectionFactory.executePositional(dialect, connection, probe, params);
            if (positional) await positional;
            else {
              await ConnectionFactory.executeOnConnection<Record<string, unknown>>(
                dialect,
                connection,
                probe,
                params
              );
            }
          } catch (probeError: unknown) {
            pushErr(errorMessage(probeError), probeError);
            return;
          }
        }
        // The page was on the statement itself and the statement plans, so it
        // failed while running: a division by zero, a timeout.
        if (paged.own) {
          pushErr(wrapMsg, error);
          return;
        }
        // Fail closed for all pageable statements: raw fallback can materialize
        // an unbounded result set before shapeRows truncates, and ignores OFFSET.
        // Include the wrapped SQL so DB2 alias / dialect issues are diagnosable.
        const preview = paged.sql.length > 240 ? `${paged.sql.slice(0, 240)}…` : paged.sql;
        pushErr(`Paging failed: ${wrapMsg}\nWrapped SQL: ${preview}`, error);
      }
    }
  } catch (error) {
    await settleCancel();
    if (inTransaction) await adapter.rollbackTransaction(connection).catch(() => undefined);
    throw error;
  } finally {
    await settleCancel();
    // Put the read-only session back. A pooled connection that cannot be put
    // back is discarded, never pooled. A pinned session's connection is the
    // registry's; the next run on it sets the mode again.
    const clean = readOnly && readOnlyOn ? await leaveReadOnly(dialect, connection, readOnly) : true;
    // A pinned session outlives the request; its registry closes it.
    // One that was cancelled is not pooled either.
    if (!session) {
      if (clean && !cancelling) await ConnectionFactory.close(dialect, connection);
      else await discardConnection(dialect, connection);
    }
  }
}

export { readOnlySessionSql } from './read-only-session.service';
