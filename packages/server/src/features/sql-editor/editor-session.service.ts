/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SQL editor sessions: one connection per user, editor tab and destination,
 * held while the tab needs one.
 *
 * The editor sends each statement as its own request. Borrowing a pooled
 * connection per request meant a `BEGIN` ran on one connection and went back
 * to the pool with its transaction and locks open; the UPDATE after it ran on
 * another, ROLLBACK on a third, and Utilities or schema load later borrowed
 * the orphan (P0-9, 2026-12-07: MariaDB, SQL Server, TiDB, Db2, CockroachDB,
 * Oracle). A tab that opens a transaction, or runs a statement that leaves
 * state on its session (SET, USE, ALTER SESSION, a temporary table —
 * {@link isSessionScoped}), is pinned to a dedicated connection
 * (`pooled: false`):
 *
 * - every statement of the tab runs on it, request after request, one at a time;
 * - it is never in a pool, so no other tab or feature can run on it;
 * - it closes when the tab releases it, or after sitting idle — rolled back
 *   first, and the tab is told on its next request;
 * - when its connection is lost, the statement that found out says so, and so
 *   does the tab's next request, instead of quietly starting a fresh session
 *   with the transaction gone.
 *
 * The pin is let go once nothing is open on it and it holds no session state:
 * a tab that only reads and autocommits runs on the pool, like a request
 * without a session, and holds no connection (S4, 2026-12-13: ten users with
 * ten tabs each held a hundred connections). Pins per destination are capped.
 *
 * Requests without a session still borrow from the pool, so they may not
 * leave a transaction open ({@link sessionlessRefusal}).
 */
import {
  ConnectionFactory,
  getAdapter,
  implicitCommitEndsTransaction,
  statementCommitsImplicitly,
  type ConnectionOptions,
  type TransactionState,
} from '@foxschema/db';
import {
  dialectFamily,
  dialectHasTransactions,
  errorMessage,
  firstKeyword,
  isSubsetDialect,
  isTransactionControl,
  nonSecretFingerprint,
  splitSqlStatements,
  statementsSentByAnyReading,
} from '@foxschema/sql';
import { runStatements, type StatementResult, type StatementSession } from './sql-execute.service';
import { readOnlySessionSql } from './read-only-session.service';
import type { SqlSeek } from './sql-page-wrap.service';

/** What a statement does to the session's transaction. */
export type TransactionEffect = 'begin' | 'commit' | 'rollback';

/**
 * Engines whose SQL has no BEGIN: a transaction starts with `SET TRANSACTION`
 * (or implicitly with DML). Their adapter commits each statement unless told a
 * transaction is open, so the session tells it.
 */
const SET_TRANSACTION_BEGINS: ReadonlySet<string> = new Set(['oracle']);

const withoutComments = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

/**
 * The statements `sql` sends, in order, split as the database splits them —
 * as `implicitCommitReason` reads them. On SQL Server a batch with no `;` is
 * still several statements: `UPDATE t SET a = 1 COMMIT` ends the transaction.
 */
function statementsOf(dialect: string, sql: string): string[] {
  const cells = splitSqlStatements(sql).map((s) => s.text);
  return isTsql(dialect) ? cells.flatMap((cell) => statementsSentByAnyReading(cell, dialect)) : cells;
}

/** SQL Server and Azure SQL: T-SQL. */
const isTsql = (dialect: string) => dialectFamily(dialect) === 'sqlserver';

/** `BEGIN TRAN`, `BEGIN TRANSACTION`, `BEGIN DISTRIBUTED TRAN` — not a block's BEGIN. */
const TSQL_BEGIN_TRAN = /^\s*begin\s+(?:tran|transaction|distributed)\b/i;

/**
 * True when `sql` leaves state on its session that later statements of the
 * tab rely on: a setting (SET, USE, ALTER SESSION, PRAGMA), a temporary table,
 * a prepared statement, session locks (LOCK TABLES, XA). The tab is then
 * pinned to its connection until it closes or sits idle.
 *
 * `SET TRANSACTION` and PostgreSQL's `SET LOCAL` last only for the
 * transaction (tracked as a transaction) — except in T-SQL, where `SET
 * TRANSACTION ISOLATION LEVEL` is a session setting. Redis and MongoDB have
 * no such statements here (their SET is a write).
 */
export function isSessionScoped(dialect: string, sql: string): boolean {
  const key = dialect.trim().toLowerCase();
  if (isSubsetDialect(key)) return false;
  const keyword = firstKeyword(sql);
  if (!keyword) return false;
  const text = withoutComments(sql).trim().toLowerCase();
  const tsql = isTsql(key);
  switch (keyword) {
    case 'set':
      return tsql || !/^set\s+(?:transaction|local)\b/.test(text);
    case 'use':
    case 'pragma':
    case 'attach':
    case 'detach':
    case 'load':
    case 'prepare':
    case 'lock':
    case 'xa':
      return true;
    case 'alter':
      return /^alter\s+session\b/.test(text);
    case 'declare':
      return /^declare\s+global\s+temporary\b/.test(text);
    case 'create': {
      // CREATE [OR REPLACE] [GLOBAL | LOCAL] {TEMPORARY | TEMP} …, or T-SQL's CREATE TABLE #t.
      const words = text.split(/\s+/);
      let at = 1;
      if (words[at] === 'or' && words[at + 1] === 'replace') at += 2;
      if (words[at] === 'global' || words[at] === 'local') at += 1;
      if (words[at] === 'temporary' || words[at] === 'temp') return true;
      return tsql && ['table', 'proc', 'procedure'].includes(words[1] ?? '') && (words[2] ?? '').startsWith('#');
    }
    case 'select':
      return tsql && /\binto\s+#/.test(text);
    case 'exec':
    case 'execute':
      return tsql && /\bsp_(?:set_session_context|setapprole)\b/.test(text);
    default:
      return false;
  }
}

/**
 * Why a run on a tab with no pinned connection needs one, or null: it leaves
 * a transaction open, or session state behind.
 */
export function pinReason(dialect: string, statements: readonly string[]): 'transaction' | 'session' | null {
  if (statements.some((sql) => isSessionScoped(dialect, sql))) return 'session';
  const tracker = new TransactionTracker(dialect.trim().toLowerCase());
  for (const sql of statements) tracker.ran(sql);
  return tracker.open ? 'transaction' : null;
}

/** True when `sql` is a COMMIT or ROLLBACK (not ROLLBACK TO SAVEPOINT) — what has nothing to end when no transaction is open. */
function endsTransaction(dialect: string, sql: string): 'commit' | 'rollback' | null {
  const keyword = firstKeyword(sql);
  if (keyword !== 'commit' && keyword !== 'rollback' && keyword !== 'end') return null;
  if (!isTransactionControl(sql)) return null;
  const effect = transactionEffect(dialect, sql);
  return effect === 'commit' || effect === 'rollback' ? effect : null;
}

/** S7: what a COMMIT or ROLLBACK run with no transaction open is told. */
export function nothingOpenNotice(dialect: string, end: 'commit' | 'rollback'): string {
  const key = dialect.trim().toLowerCase();
  const what = end === 'commit' ? 'COMMIT had nothing to commit' : 'ROLLBACK had nothing to undo';
  if (SET_TRANSACTION_BEGINS.has(key)) {
    return (
      `No transaction was open, so ${what}: on Oracle each statement here commits on its own as it runs. ` +
      'To group statements, start with SET TRANSACTION … (for example SET TRANSACTION READ WRITE); ' +
      'COMMIT or ROLLBACK then ends them together.'
    );
  }
  const begin =
    isTsql(key) ? 'BEGIN TRAN' : ['mysql', 'mariadb', 'tidb'].includes(key) ? 'START TRANSACTION' : key === 'db2' ? null : 'BEGIN';
  return (
    `No transaction was open, so ${what}: each statement before it committed as it ran. ` +
    (begin
      ? `To group statements, start with ${begin} and end with COMMIT or ROLLBACK.`
      : 'To run statements as a unit, use One transaction.')
  );
}

/**
 * What `sql`, as written, does to an open transaction — or null.
 *
 * Read from the text, so it misses what the text does not say: MySQL's
 * `SET autocommit = 0` and SQL Server's `SET IMPLICIT_TRANSACTIONS ON` start a
 * mode, not a transaction, and are not tracked here. PostgreSQL-family,
 * SQLite, MySQL-family, SQL Server and Db2 session connections report their
 * real state where the driver knows it, which overrides this
 * (`ConnectionFactory.transactionState`).
 *
 * In T-SQL a bare BEGIN opens a block and END closes it: `IF … BEGIN UPDATE
 * …; END` splits at the `;` into a piece that is only `END`, which is not a
 * COMMIT there. Its transaction statements are BEGIN TRAN and COMMIT.
 */
export function transactionEffect(dialect: string, sql: string): TransactionEffect | null {
  const key = dialect.trim().toLowerCase();
  if (!dialectHasTransactions(key)) return null;
  const tsql = isTsql(key);
  let effect: TransactionEffect | null = null;
  for (const text of statementsOf(key, sql)) {
    const keyword = firstKeyword(text);
    if (!keyword) continue;
    if (tsql && (keyword === 'end' || (keyword === 'begin' && !TSQL_BEGIN_TRAN.test(withoutComments(text))))) continue;
    if (isTransactionControl(text)) {
      effect = keyword === 'commit' || keyword === 'end' ? 'commit' : keyword === 'rollback' ? 'rollback' : 'begin';
    } else if (SET_TRANSACTION_BEGINS.has(key) && /^\s*set\s+transaction\b/i.test(withoutComments(text))) {
      effect = 'begin';
    } else if (implicitCommitEndsTransaction(key) && statementCommitsImplicitly(key, text)) {
      // MySQL, MariaDB, TiDB, CockroachDB: DDL commits the open transaction
      // and ends it — what follows autocommits.
      effect = 'commit';
    }
  }
  return effect;
}

/** The open/closed state of one session's transaction, as far as Fox can tell. */
export class TransactionTracker {
  open = false;
  /** PostgreSQL family: a statement failed and only ROLLBACK is accepted. */
  aborted = false;
  /** Opened with the adapter's beginTransaction (SET TRANSACTION on Oracle). */
  viaAdapter = false;

  constructor(readonly dialect: string) {}

  /** After `sql` succeeded. Returns a sentence when it ended the transaction behind the user's back. */
  ran(sql: string): string | undefined {
    const effect = transactionEffect(this.dialect, sql);
    if (!effect) return undefined;
    const wasOpen = this.open;
    const explicit = isTransactionControl(sql) || (effect === 'begin' && SET_TRANSACTION_BEGINS.has(this.dialect));
    this.open = effect === 'begin';
    this.aborted = false;
    if (!this.open) this.viaAdapter = false;
    if (wasOpen && !this.open && !explicit) {
      return 'That statement committed the open transaction (this database commits DDL immediately). ' +
        'Statements after it commit as they run.';
    }
    return undefined;
  }

  /** After `sql` failed. An implicit commit happens before the statement runs, so it counts even then. */
  failed(sql: string): void {
    const effect = transactionEffect(this.dialect, sql);
    if (effect === 'commit' && !isTransactionControl(sql)) {
      this.open = false;
      this.aborted = false;
      this.viaAdapter = false;
    }
  }

  /** What the driver knows beats what the text said. */
  sync(state: TransactionState): void {
    if (state === 'unknown') return;
    this.open = state !== 'idle';
    this.aborted = state === 'failed';
  }
}

/** Driver error messages that mean the connection itself is gone — read only when the error has no code. */
const CONNECTION_LOST =
  /ECONNRESET|EPIPE|ENOTCONN|ECONNREFUSED|socket hang up|Connection terminated|terminating connection|Connection lost|PROTOCOL_CONNECTION_LOST|closed state|connection is closed|connection has been closed|ECONNCLOSED|ESOCKET|not queryable|server closed the connection|server has gone away|Lost connection to|connection was lost|database connection is not open|NJS-003|NJS-500|NJS-521|DPI-1010|DPI-1080|ORA-03113|ORA-03114|ORA-00028|ORA-01012|SQL30081N|SQL1224N/i;

/**
 * Driver error codes for a connection that is gone: socket errors (Node), the
 * mysql2 / mssql / tedious / node-oracledb client codes, and server codes for
 * a killed or shut-down session.
 */
const LOST_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET', 'EPIPE', 'ENOTCONN', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  // mysql2; MySQL/MariaDB server: shutdown, killed connection, idle disconnect
  'PROTOCOL_CONNECTION_LOST', 'ER_SERVER_SHUTDOWN', 'ER_CONNECTION_KILLED', 'ER_CLIENT_INTERACTION_TIMEOUT',
  // mssql / tedious
  'ESOCKET', 'ECONNCLOSED', 'ENOCONN', 'ECLOSE',
  // node-oracledb / ODPI-C; Oracle server: end-of-file, not connected, session killed, not logged on, idle limit
  'NJS-003', 'NJS-500', 'NJS-521', 'DPI-1010', 'DPI-1080',
  'ORA-03113', 'ORA-03114', 'ORA-03135', 'ORA-00028', 'ORA-01012', 'ORA-02396',
]);

/** PostgreSQL-protocol SQLSTATEs: class 08 (connection exception), 57P01-57P03 (shutdown, crash, cannot connect now). */
const LOST_SQLSTATE = /^(?:08[0-9A-Z]{3}|57P0[123])$/;

/** Db2 (ibm_db) SQLCODEs: communication error, database shut down, client reroute. */
const LOST_DB2_SQLCODES: ReadonlySet<number> = new Set([-30081, -1224, -30108, -1032]);

/**
 * True when `error` says the connection dropped. A lock-wait timeout, a
 * deadlock or a query timeout is a failed statement on a live connection: the
 * session, and its transaction, stay.
 *
 * The driver's error code decides when there is one: the message of a failed
 * statement can carry the user's own text (`SELECT 'Connection lost'::int`
 * fails with `invalid input syntax for type integer: "Connection lost"`), and
 * that must not end the session. The message is read only for errors with no
 * code (node-postgres' own "Connection terminated", DuckDB, Fox's own).
 */
export function isConnectionLost(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const e = error as { code?: unknown; sqlcode?: unknown; state?: unknown; message?: unknown };
    const code = typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code).toUpperCase() : '';
    if (code) return LOST_CODES.has(code) || LOST_SQLSTATE.test(code);
    if (typeof e.sqlcode === 'number') {
      return LOST_DB2_SQLCODES.has(e.sqlcode) || (typeof e.state === 'string' && /^08/.test(e.state));
    }
    return CONNECTION_LOST.test(typeof e.message === 'string' ? e.message : '');
  }
  return CONNECTION_LOST.test(String(error ?? ''));
}

/** A refusal with the API error code it is sent with. */
export class EditorSessionError extends Error {
  constructor(
    readonly code: 'conflict' | 'invalid_input',
    message: string,
  ) {
    super(message);
    this.name = 'EditorSessionError';
  }
}

/** What the tab is told about its session with every response. */
export interface EditorSessionInfo {
  id: string;
  /** A transaction is open on the session: COMMIT or ROLLBACK ends it. */
  inTransaction: boolean;
  /** PostgreSQL family: the transaction failed and accepts only ROLLBACK. */
  aborted?: boolean;
  /** The connection was lost during this request; the next request opens a new session. */
  lost?: boolean;
  /** Something the user should know about the session (an implicit commit). */
  notice?: string;
}

const UNSAFE_CLOSE =
  'A database rolls back a transaction when its connection closes; if the connection was cut rather than closed, ' +
  'the transaction can stay open on the server, holding its locks, until the server notices.';

const lostDuringRun = (reason: string) =>
  `Your open transaction was lost: ${reason} Nothing after this statement ran, and nothing will run on a new ` +
  `connection until you run again. ${UNSAFE_CLOSE}`;

const NO_LONGER_KNOWN =
  'This tab\'s open transaction is gone: the server has no session for it any more (the server restarted, or ' +
  'the session was released). Nothing in this run was executed. ' +
  UNSAFE_CLOSE +
  ' Run again to start a new session.';

const NEEDS_SESSION =
  'This batch leaves a transaction open, and this request has no editor session to keep it on, so its connection ' +
  'would go back to the shared pool mid-transaction. Nothing was run. Send BEGIN … COMMIT in one run, or update ' +
  'Fox so the editor keeps a session per tab.';

/** Session ids are client-chosen: bounded, and safe in a map key and a log. */
export const SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

interface Pinned {
  key: string;
  owner: string;
  id: string;
  /** The destination (dialect and resolved connection), for the per-destination cap. */
  dest: string;
  dialect: string;
  /** A statement left session state (SET, USE, a temporary table): keep the pin when no transaction is open. */
  sessionState: boolean;
  connection: unknown;
  tracker: TransactionTracker;
  schemaApplied: boolean;
  lastUsed: number;
  /** Requests on one session run one at a time, in arrival order. */
  tail: Promise<void>;
  busy: number;
  /** Set when the session is closed; a request still queued on it fails with this. */
  closed?: string;
}

export interface EditorSessionDeps {
  /** A dedicated connection: never from a pool. */
  open(dialect: string, option: ConnectionOptions): Promise<unknown>;
  close(dialect: string, connection: unknown): Promise<void>;
  adapter(dialect: string): {
    beginTransaction(connection: unknown): Promise<void>;
    commitTransaction(connection: unknown): Promise<void>;
    rollbackTransaction(connection: unknown): Promise<void>;
  };
  transactionState(dialect: string, connection: unknown): TransactionState;
  now(): number;
}

export interface EditorSessionLimits {
  /** A session with no open transaction closes after this long unused. */
  idleMs: number;
  /** A session with an open transaction is rolled back and closed after this long unused. */
  transactionIdleMs: number;
  /** Sessions one user may hold at once. */
  maxPerOwner: number;
  /** Sessions all users together may hold on one destination (database and credentials). */
  maxPerDestination: number;
}

const DEFAULT_LIMITS: EditorSessionLimits = {
  idleMs: Number(process.env.FOX_EDITOR_SESSION_IDLE_MS) || 10 * 60_000,
  transactionIdleMs: Number(process.env.FOX_EDITOR_TRANSACTION_IDLE_MS) || 30 * 60_000,
  maxPerOwner: 24,
  // Below a default max_connections of 100 with the shared pools beside it.
  maxPerDestination: Number(process.env.FOX_EDITOR_MAX_SESSIONS_PER_DATABASE) || 20,
};

const defaultDeps: EditorSessionDeps = {
  open: (dialect, option) => ConnectionFactory.create(dialect, option, { pooled: false }),
  close: (dialect, connection) => ConnectionFactory.close(dialect, connection),
  adapter: (dialect) => getAdapter(dialect),
  transactionState: (dialect, connection) => ConnectionFactory.transactionState(dialect, connection),
  now: () => Date.now(),
};

/** Settle within `ms` either way: a dead connection must not hang a close. */
function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    work.then(
      () => { clearTimeout(timer); resolve(); },
      () => { clearTimeout(timer); resolve(); },
    );
  });
}

export class EditorSessionRegistry {
  private readonly sessions = new Map<string, Pinned>();
  /** Sessions that ended with a transaction open, told to the tab once. */
  private readonly tombstones = new Map<string, { message: string; at: number }>();
  private readonly deps: EditorSessionDeps;
  private readonly limits: EditorSessionLimits;
  private sweeper?: ReturnType<typeof setInterval>;
  /** The sweep in progress: one at a time, and no request waits for it. */
  private sweeping?: Promise<void>;

  constructor(deps: Partial<EditorSessionDeps> = {}, limits: Partial<EditorSessionLimits> = {}) {
    this.deps = { ...defaultDeps, ...deps };
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /**
   * One session per user, tab and destination. The destination is the
   * resolved connection — a password change or another database is another
   * session — fingerprinted so no secret sits in the key.
   */
  private keyOf(owner: string, id: string, dialect: string, option: ConnectionOptions): string {
    return `${owner}\u0000${id}\u0000${this.destOf(dialect, option)}`;
  }

  private destOf(dialect: string, option: ConnectionOptions): string {
    return `${dialect}\u0000${nonSecretFingerprint(JSON.stringify(option))}`;
  }

  /** Open sessions, for tests and diagnostics. */
  size(): number {
    return this.sessions.size;
  }

  /**
   * Run `work` on the tab's pinned session — or, when the tab has none and
   * `statements` need none ({@link pinReason}), run `unpinned` instead, on a
   * connection that is not kept.
   *
   * Without `statements` or `unpinned` the session is always pinned.
   *
   * `expectTransaction` is what the tab believes: true after it saw a
   * transaction open. A tab that believes one is open and finds no session
   * gets {@link NO_LONGER_KNOWN} rather than a fresh connection, where its
   * ROLLBACK would quietly undo nothing.
   */
  async run(
    ref: {
      owner: string;
      id: string;
      dialect: string;
      option: ConnectionOptions;
      expectTransaction?: boolean;
      statements?: readonly string[];
    },
    work: (session: StatementSession, tracker: TransactionTracker) => Promise<StatementResult[]>,
    unpinned?: () => Promise<StatementResult[]>,
  ): Promise<{ results: StatementResult[]; session: EditorSessionInfo }> {
    this.startSweeper();
    // Never awaited: a sweep closing a dead peer can take seconds per session.
    void this.sweep();
    const key = this.keyOf(ref.owner, ref.id, ref.dialect, ref.option);

    // This tab's own session past its idle limit is closed now, as the sweep
    // would have, rather than used.
    const own = this.sessions.get(key);
    const expired = own && this.expiry(own, this.deps.now());
    if (own && expired) void this.discard(own, expired.reason, { tellTab: expired.open });

    const tomb = this.tombstones.get(key);
    if (tomb) {
      this.tombstones.delete(key);
      // `false` is a tab that already knows its transaction is gone.
      if (ref.expectTransaction !== false) throw new EditorSessionError('conflict', tomb.message);
    }

    let pinned = this.sessions.get(key);
    if (!pinned) {
      if (ref.expectTransaction === true) throw new EditorSessionError('conflict', NO_LONGER_KNOWN);
      if (unpinned && ref.statements && !pinReason(ref.dialect, ref.statements)) {
        const results = await unpinned();
        const notice = this.unpinnedNotice(ref.dialect, ref.statements, results);
        return { results, session: { id: ref.id, inTransaction: false, ...(notice ? { notice } : {}) } };
      }
      pinned = await this.openSession(key, ref);
    }

    const session = pinned;
    const previous = session.tail;
    let done!: () => void;
    session.tail = new Promise<void>((resolve) => (done = resolve));
    session.busy++;
    try {
      await previous;
      if (session.closed) throw new EditorSessionError('conflict', session.closed);
      return await this.runOn(session, work);
    } finally {
      session.busy--;
      session.lastUsed = this.deps.now();
      done();
      // Nothing open and no session state: let the connection go. The next
      // statement that needs one pins a new one.
      if (session.busy === 0 && !session.closed && !session.tracker.open && !session.sessionState) {
        void this.discard(session, 'This tab\'s session was let go: nothing was open on it.', { rollback: false });
      }
    }
  }

  /** S7 for a run on no pinned connection: a COMMIT or ROLLBACK before any BEGIN of the run had nothing open. */
  private unpinnedNotice(dialect: string, statements: readonly string[], results: readonly StatementResult[]): string | undefined {
    const tracker = new TransactionTracker(dialect.trim().toLowerCase());
    for (const [index, sql] of statements.entries()) {
      const end = endsTransaction(dialect, sql);
      if (end && !tracker.open && results[index]?.ok) return nothingOpenNotice(dialect, end);
      tracker.ran(sql);
    }
    return undefined;
  }

  private async openSession(
    key: string,
    ref: { owner: string; id: string; dialect: string; option: ConnectionOptions },
  ): Promise<Pinned> {
    const dest = this.destOf(ref.dialect, ref.option);
    const here = [...this.sessions.values()].filter((s) => s.dest === dest).length;
    if (here >= this.limits.maxPerDestination) {
      throw new EditorSessionError(
        'conflict',
        `There are already ${here} editor sessions holding a transaction or session settings open on this database ` +
          `(the limit is ${this.limits.maxPerDestination}; FOX_EDITOR_MAX_SESSIONS_PER_DATABASE). Nothing was run. ` +
          'Commit or roll back an open transaction in another tab, or wait for one to end, and run again. ' +
          'Statements that open no transaction and change no session setting still run.',
      );
    }
    const mine = [...this.sessions.values()].filter((s) => s.owner === ref.owner);
    if (mine.length >= this.limits.maxPerOwner) {
      // Make room by closing the longest-idle session that holds nothing.
      const idle = mine
        .filter((s) => s.busy === 0 && !s.tracker.open)
        .sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!idle) {
        throw new EditorSessionError(
          'conflict',
          `You already have ${mine.length} editor sessions with open transactions or running statements. ` +
            'Commit or roll back in another tab, or close it, and run again.',
        );
      }
      await this.discard(idle, 'This tab\'s session was closed to make room for another tab.');
    }
    const connection = await this.deps.open(ref.dialect, ref.option);
    const raced = this.sessions.get(key);
    if (raced) {
      // Two first requests for one tab at once: keep the first session.
      await settleWithin(this.deps.close(ref.dialect, connection), 5_000);
      return raced;
    }
    const pinned: Pinned = {
      key,
      owner: ref.owner,
      id: ref.id,
      dest,
      dialect: ref.dialect,
      sessionState: false,
      connection,
      tracker: new TransactionTracker(ref.dialect.trim().toLowerCase()),
      schemaApplied: false,
      lastUsed: this.deps.now(),
      tail: Promise.resolve(),
      busy: 0,
    };
    this.sessions.set(key, pinned);
    return pinned;
  }

  private async runOn(
    pinned: Pinned,
    work: (session: StatementSession, tracker: TransactionTracker) => Promise<StatementResult[]>,
  ): Promise<{ results: StatementResult[]; session: EditorSessionInfo }> {
    const { dialect, connection, tracker } = pinned;
    const adapter = this.deps.adapter(dialect);
    let lost: string | undefined;
    let notice: string | undefined;
    /** The statement that just told the adapter a transaction began (Oracle SET TRANSACTION). */
    let begunBy: string | undefined;
    /** No transaction was open, as far as Fox and the driver know, before the statement now running. */
    let idleBefore = false;
    const knownIdle = () =>
      !tracker.open &&
      (SET_TRANSACTION_BEGINS.has(tracker.dialect)
        ? !tracker.viaAdapter
        : this.deps.transactionState(dialect, connection) === 'idle');
    const session: StatementSession = {
      connection,
      get schemaApplied() {
        return pinned.schemaApplied;
      },
      set schemaApplied(value: boolean) {
        pinned.schemaApplied = value;
      },
      before: async (sql) => {
        idleBefore = knownIdle();
        if (!SET_TRANSACTION_BEGINS.has(tracker.dialect)) return null;
        // Oracle commits each statement unless its adapter is told a
        // transaction is open; `SET TRANSACTION` is the user saying so, and
        // their COMMIT / ROLLBACK then go through the adapter, which clears it.
        const effect = transactionEffect(dialect, sql);
        if (effect === 'begin' && !tracker.viaAdapter) {
          // Before the statement: SET TRANSACTION run with autocommit on would
          // be committed — and its transaction ended — as soon as it returned.
          await adapter.beginTransaction(connection);
          tracker.viaAdapter = true;
          begunBy = sql;
          return null;
        }
        if ((effect === 'commit' || effect === 'rollback') && tracker.viaAdapter && isTransactionControl(sql)) {
          const started = this.deps.now();
          try {
            if (effect === 'commit') await adapter.commitTransaction(connection);
            else await adapter.rollbackTransaction(connection);
          } catch (error) {
            return { ok: false, error: errorMessage(error), durationMs: this.deps.now() - started };
          }
          tracker.ran(sql);
          return { ok: true, columns: [], rows: [], rowCount: 0, truncated: false, hasNext: false, durationMs: this.deps.now() - started };
        }
        return null;
      },
      after: async (sql, result, error) => {
        const began = begunBy === sql;
        begunBy = undefined;
        if (isSessionScoped(dialect, sql)) pinned.sessionState = true;
        const lostNow = !result.ok && isConnectionLost(error ?? result.error);
        if (began && !result.ok && !lostNow) {
          // The SET TRANSACTION failed, so no transaction began: put the
          // adapter back to committing each statement. Left as it was, every
          // later write would stay uncommitted while the tab shows none open,
          // and be rolled back when the session closes.
          await settleWithin(adapter.rollbackTransaction(connection), 5_000);
          tracker.viaAdapter = false;
        }
        if (!result.ok && lostNow) {
          lost = tracker.open
            ? lostDuringRun(`the connection to the database broke (${result.error}).`)
            : `The connection to the database broke (${result.error}). The next run opens a new session; ` +
              'settings made with SET in this tab are gone.';
          return { lost };
        }
        if (result.ok) {
          const end = idleBefore ? endsTransaction(dialect, sql) : null;
          notice = tracker.ran(sql) ?? (end ? nothingOpenNotice(dialect, end) : undefined) ?? notice;
        } else tracker.failed(sql);
        tracker.sync(this.deps.transactionState(dialect, connection));
        return undefined;
      },
    };

    let results: StatementResult[];
    try {
      results = await work(session, tracker);
    } catch (error) {
      const message = errorMessage(error);
      if (isConnectionLost(error)) {
        const wasOpen = tracker.open;
        await this.discard(pinned, lostDuringRun(`the connection to the database broke (${message}).`), { tellTab: wasOpen });
        throw new EditorSessionError(
          'conflict',
          wasOpen
            ? lostDuringRun(`the connection to the database broke (${message}).`)
            : `The connection to the database broke (${message}). Run again to open a new session.`,
        );
      }
      throw error;
    }
    tracker.sync(this.deps.transactionState(dialect, connection));

    if (lost) {
      const wasOpen = tracker.open;
      // Told now, in the statement's result; the tab's next request is told
      // again unless it says it already knows (expectTransaction: false).
      await this.discard(pinned, lost, { tellTab: wasOpen });
      return { results, session: { id: pinned.id, inTransaction: false, lost: true } };
    }
    return { results, session: this.info(pinned, notice) };
  }

  private info(pinned: Pinned, notice?: string): EditorSessionInfo {
    return {
      id: pinned.id,
      inTransaction: pinned.tracker.open,
      ...(pinned.tracker.aborted ? { aborted: true } : {}),
      ...(notice ? { notice } : {}),
    };
  }

  /**
   * Close a session: roll back whatever is open, then close the connection —
   * never back to a pool. With `tellTab`, the tab's next request hears why.
   * Once only: a session the sweep, a release and a lost connection all reach
   * is rolled back and closed by the first. False when it was already closed.
   */
  private async discard(
    pinned: Pinned,
    reason: string,
    opts: { tellTab?: boolean; rollback?: boolean } = {},
  ): Promise<boolean> {
    if (pinned.closed) return false;
    if (this.sessions.get(pinned.key) === pinned) this.sessions.delete(pinned.key);
    pinned.closed = reason;
    if (opts.tellTab) this.tombstones.set(pinned.key, { message: reason, at: this.deps.now() });
    // Roll back even when Fox saw no BEGIN: the text cannot see every
    // transaction (Oracle DML, Db2 without autocommit), and a rollback of
    // nothing is harmless. Not when letting go of a session known to be idle.
    if (opts.rollback !== false) {
      const adapter = this.deps.adapter(pinned.dialect);
      await settleWithin(adapter.rollbackTransaction(pinned.connection), 5_000);
    }
    await settleWithin(this.deps.close(pinned.dialect, pinned.connection), 5_000);
    return true;
  }

  /**
   * End every session of one tab (all its destinations): roll back, close.
   * Called when the tab closes, the page unloads, or the user resets it.
   */
  async release(owner: string, id: string): Promise<{ released: number; rolledBack: number }> {
    let released = 0;
    let rolledBack = 0;
    for (const pinned of [...this.sessions.values()]) {
      if (pinned.owner !== owner || pinned.id !== id) continue;
      // Wait for a running request on it to finish first.
      await pinned.tail;
      const open = pinned.tracker.open;
      if (!(await this.discard(pinned, 'This tab\'s session was released.'))) continue;
      if (open) rolledBack++;
      released++;
    }
    for (const key of [...this.tombstones.keys()]) {
      if (key.startsWith(`${owner}\u0000${id}\u0000`)) this.tombstones.delete(key);
    }
    return { released, rolledBack };
  }

  /** Why `pinned` must close now — idle past its limit — or null. */
  private expiry(pinned: Pinned, now: number): { reason: string; open: boolean } | null {
    if (pinned.busy > 0 || pinned.closed) return null;
    const open = pinned.tracker.open;
    const limit = open ? this.limits.transactionIdleMs : this.limits.idleMs;
    if (now - pinned.lastUsed < limit) return null;
    const minutes = Math.round(limit / 60_000);
    return {
      open,
      reason: open
        ? `This tab's open transaction was rolled back: it sat unused for ${minutes} minutes, and Fox closed the ` +
          'session so its locks would not block everyone else. Nothing in this run was executed. ' +
          'Run again to start a new session.'
        : 'This tab\'s session was closed after sitting unused.',
    };
  }

  /**
   * Close sessions left idle past their limit; one with an open transaction
   * is rolled back and its tab told. One sweep at a time: a call while one
   * runs gets that one. The sessions are closed side by side, so one dead
   * peer does not hold up the others.
   */
  sweep(): Promise<void> {
    this.sweeping ??= this.sweepOnce().finally(() => {
      this.sweeping = undefined;
    });
    return this.sweeping;
  }

  private async sweepOnce(): Promise<void> {
    const now = this.deps.now();
    const closing: Promise<boolean>[] = [];
    for (const pinned of [...this.sessions.values()]) {
      const expired = this.expiry(pinned, now);
      if (expired) closing.push(this.discard(pinned, expired.reason, { tellTab: expired.open }));
    }
    // Forget what no tab came back for within a day.
    for (const [key, tomb] of this.tombstones) {
      if (now - tomb.at > 24 * 60 * 60_000) this.tombstones.delete(key);
    }
    await Promise.all(closing);
  }

  /** Roll back and close everything: server shutdown. */
  async closeAll(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = undefined;
    await Promise.all([...this.sessions.values()].map((pinned) => this.discard(pinned, 'The server is shutting down.')));
    this.tombstones.clear();
  }

  private startSweeper(): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => void this.sweep().catch(() => undefined), 30_000);
    this.sweeper.unref?.();
  }
}

/**
 * Why a request without a session may not run `statements`, or null.
 *
 * It borrows a pooled connection and returns it afterwards, so it must not
 * leave a transaction open on it. BEGIN … COMMIT inside one request is fine.
 */
export function sessionlessRefusal(dialect: string, statements: readonly string[]): string | null {
  const tracker = new TransactionTracker(dialect.trim().toLowerCase());
  for (const sql of statements) tracker.ran(sql);
  return tracker.open ? NEEDS_SESSION : null;
}

/** True when any statement steers a transaction: such a batch gets a connection of its own. */
export function steersTransaction(dialect: string, statements: readonly string[]): boolean {
  return statements.some((sql) => transactionEffect(dialect, sql) !== null && isTransactionControl(sql));
}

export interface EditorExecuteInput {
  owner?: string;
  session?: { id: string; expectTransaction?: boolean };
  dialect: string;
  option: ConnectionOptions;
  schema?: string;
  statements: string[];
  maxRows: number;
  offset: number;
  params: readonly (readonly unknown[])[];
  seek?: SqlSeek;
  stopOnError: boolean;
  transaction: boolean;
  orderBy?: readonly string[];
  /** The caller may only read: run in a read-only session (RunConnection.readOnly). */
  readOnly?: boolean;
  /** The user pressed Stop (RunConnection.signal). */
  signal?: AbortSignal;
}

const READ_ONLY_IN_TRANSACTION =
  'This tab has an open transaction, and your role may only read, so Fox cannot run this in a read-only session. ' +
  'Nothing was run. Ask someone who can to COMMIT or ROLLBACK it, or reset the tab.';

/**
 * POST /sql/execute's work: on the tab's session when it sent one, on a
 * borrowed (or, for a batch that steers a transaction, dedicated) connection
 * otherwise.
 */
export async function executeEditorStatements(
  registry: EditorSessionRegistry | undefined,
  input: EditorExecuteInput,
): Promise<{ results: StatementResult[]; session?: EditorSessionInfo }> {
  const run = (connection: NonNullable<Parameters<typeof runStatements>[11]>) =>
    runStatements(
      input.dialect,
      input.option,
      input.statements,
      input.maxRows,
      input.schema,
      input.offset,
      input.params,
      input.seek,
      input.stopOnError,
      input.transaction,
      input.orderBy,
      {
        ...connection,
        ...(input.readOnly ? { readOnly: true } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      },
    );

  if (input.session && registry && input.owner) {
    return registry.run(
      {
        owner: input.owner,
        id: input.session.id,
        dialect: input.dialect,
        option: input.option,
        expectTransaction: input.session.expectTransaction,
        statements: input.statements,
      },
      async (session, tracker) => {
        // A read-only session cannot start inside a transaction already open
        // (a role lowered while its tab held one): refuse rather than run
        // unguarded — only where a read-only session would be used at all.
        if (input.readOnly && tracker.open && readOnlySessionSql(input.dialect)) {
          throw new EditorSessionError('invalid_input', READ_ONLY_IN_TRANSACTION);
        }
        if (input.transaction && tracker.open) {
          throw new EditorSessionError(
            'invalid_input',
            'This tab already has an open transaction, so One transaction cannot start another inside it. ' +
              'COMMIT or ROLLBACK first. Nothing was run.',
          );
        }
        return run({ session });
      },
      // The tab holds no connection and this run leaves nothing open on one:
      // the pool, or a connection of its own for BEGIN … COMMIT sent together.
      () => run(input.transaction || steersTransaction(input.dialect, input.statements) ? { dedicated: true } : {}),
    );
  }

  const refusal = input.transaction ? null : sessionlessRefusal(input.dialect, input.statements);
  if (refusal) throw new EditorSessionError('invalid_input', refusal);
  const dedicated = input.transaction || steersTransaction(input.dialect, input.statements);
  return { results: await run(dedicated ? { dedicated: true } : {}) };
}
