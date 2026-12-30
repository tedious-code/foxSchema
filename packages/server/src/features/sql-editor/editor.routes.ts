/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SQL Editor routes: statement execution and code cells.
 */
import { scopeOf } from '../../platform/http/scope';
import type { ConnectionResolver } from '../../platform/connections/resolve';
import type { FastifyReply } from 'fastify';
import type { AppRequest } from '../../platform/http/types';
import { Router, reads } from '../../platform/http/router';
import { denyUnless } from '../../platform/authorization/rbac.guard';
import { rateLimit } from '../../platform/guards/rate-limit';
import { idempotency } from '../../platform/guards/idempotency';
import type { AuthedRequest } from '../../platform/http/types';
import type { ConnectionRef } from '../../platform/connections/resolve';
import {
  CATEGORY_PERMISSION,
  DATAGRID_ACTION_PERMISSION,
  isDatagridAction,
  permissionSatisfied,
  type Permission,
} from '@foxschema/shared';
import { dialectHasTransactions, errorMessage, firstKeyword, isTransactionControl, sqlStatementCategories, statementsSentByAnyReading, sqlStatementCount, statementVerb } from '@foxschema/sql';
import { implicitCommitReason } from '@foxschema/db';
import { dialectFeatureReason } from '@foxschema/features';
import { isSingleSqlStatement } from '../../platform/statements/single-statement';
import { clampOffset, parseSqlOrderBy, parseSqlSeek } from './sql-page-wrap.service';
import { makeBeamCellQueryRunner, makeCellQueryRunner } from './code-cell-query.service';
import type { CellQueryRunner } from './code-cell-execute.service';
import { parseBeamEndpoints } from '@foxschema/shared';
import { actorOf } from '../../platform/http/actor-of';
import type { CodeCellRequestBody } from './code-cell-execute.service';
import { validateCodeCellRequest } from './code-cell-execute.service';
import { clampMaxRows, type StatementResult } from './sql-execute.service';
import {
  isSqlServerExplainDialect,
  runSqlServerExplain,
  validateExplainSql,
} from './sql-explain.service';
import {
  EditorSessionError,
  executeEditorStatements,
  SESSION_ID,
  type EditorSessionRegistry,
} from './editor-session.service';
import { SHARED_LOGIN_BUSY, SharedLoginRuns, sharedLoginQuerySeconds, withTimeout } from './shared-login-limits.service';
import type { SqlActivityFeed } from '../../platform/sql-activity/sql-activity';
import { MAX_CODE_CELL_LENGTH, runCodeCellOnServer, transpileTs } from './code-cell-execute.service';
import { sendConnectionRefError, sendError, sendThrown } from '../../platform/http/respond';

export interface EditorRouteDeps {
  resolveRef: ConnectionResolver['resolveRef'];
  MAX_STATEMENTS: number;
  MAX_STATEMENT_LENGTH: number;
  isRunnableStatement: (s: unknown) => boolean;
  /**
   * Prove an endpoint is reachable before a Server Beam cell runs.
   *
   * Optional so a caller that has no probe simply keeps the old behaviour of
   * finding out mid-cell.
   */
  testConnection?: (
    dialect: string,
    option: unknown
  ) => Promise<{ success: boolean; version?: string }>;
  /** Where the statements run on a saved connection are reported, for the SQL Tracer. */
  sqlActivity?: SqlActivityFeed;
  /**
   * Pinned editor sessions (one connection per user, tab and destination).
   * Without it a request that names a session is refused rather than run on a
   * pooled connection.
   */
  editorSessions?: EditorSessionRegistry;
}

/**
 * True when the caller may only read in the editor: no permission to change
 * data, schema or privileges. Their statements then run in a read-only
 * session (sql-execute.service `readOnlySessionSql`), so a write the
 * classifier cannot see — inside a function body — is refused by the
 * database too.
 *
 * Mirrors rbac.guard's admin bypass: an admin acting without a narrower
 * workspace role passes every check, so is not read-only.
 */
export function mayOnlyRead(req: AuthedRequest): boolean {
  if (req.appRole === 'admin' && (!req.workspaceRole || req.workspaceRole === 'owner')) return false;
  const have = req.permissions ?? new Set<Permission>();
  return !(['editor.dml', 'editor.ddl', 'editor.grant'] as const).some((p) => permissionSatisfied(have, p));
}

/** The `session` field of POST /sql/execute, or an error sentence. */
export function parseEditorSession(
  value: unknown,
): { ok: true; value?: { id: string; expectTransaction?: boolean } } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'session must be an object: { id, expectTransaction? }.' };
  }
  const { id, expectTransaction } = value as { id?: unknown; expectTransaction?: unknown };
  if (typeof id !== 'string' || !SESSION_ID.test(id)) {
    return { ok: false, error: 'session.id must be 1-128 letters, digits, or . _ : -' };
  }
  if (expectTransaction !== undefined && typeof expectTransaction !== 'boolean') {
    return { ok: false, error: 'session.expectTransaction must be true or false.' };
  }
  return { ok: true, value: { id, ...(expectTransaction === undefined ? {} : { expectTransaction }) } };
}

/** Hand each statement that ran to a SQL Tracer watching this saved connection. */
function reportActivity(
  feed: SqlActivityFeed | undefined,
  connectionId: string | undefined,
  option: Record<string, unknown>,
  statements: readonly string[],
  results: readonly StatementResult[]
): void {
  if (!feed || !connectionId || !feed.watching(connectionId)) return;
  const user = typeof option.username === 'string' && option.username ? option.username : null;
  const database = typeof option.database === 'string' && option.database ? option.database : null;
  const at = new Date();
  results.forEach((result, i) => {
    feed.report({
      connectionId,
      text: statements[i] ?? '',
      user,
      database,
      durationMs: result.durationMs,
      rows: result.ok ? result.rowCount : null,
      error: result.ok ? null : result.error,
      at,
    });
  });
}

/**
 * `host:port/database` for an error message.
 *
 * Built field by field rather than from the connection string, which carries
 * the password — this text reaches the browser and the toast.
 */
function describeEndpoint(resolved: { option?: Record<string, unknown> }): string {
  const o = (resolved.option ?? {}) as Record<string, unknown>;
  const host = typeof o.host === 'string' && o.host ? o.host : 'the configured host';
  const port = typeof o.port === 'number' && o.port ? `:${o.port}` : '';
  const db = typeof o.database === 'string' && o.database ? `/${o.database}` : '';
  return `${host}${port}${db}`;
}

/**
 * Why `statements` cannot run as one transaction on `dialect`, or null.
 *
 * Assumes the engine has transactions at all — that refusal comes first and
 * has its own sentence. A single statement passes: it is its own transaction.
 */
export function oneTransactionRefusal(dialect: string, statements: readonly string[]): string | null {
  const total = statements.reduce((n, sql) => n + Math.max(1, sqlStatementCount(sql, dialect)), 0);
  if (total < 2) return null;
  for (const [index, sql] of statements.entries()) {
    const reason = implicitCommitReason(dialect, sql);
    if (!reason) continue;
    const verb = statementVerb(sql, dialect)?.toUpperCase();
    // `SET autocommit = 0` commits nothing; it leaves what follows open past
    // the run. Its reason says so, and "would commit the statements before
    // it" would be false.
    const effect = turnsAutocommitOff(sql)
      ? 'changes how the session commits'
      : 'would commit the statements before it';
    return (
      `${reason} This batch can't run as one transaction: statement ${index + 1}${verb ? ` (${verb})` : ''} ` +
      `${effect}. Run it without One transaction, or run that statement on its own.`
    );
  }
  return null;
}

/** MySQL-family `SET autocommit = 0 | OFF | FALSE` (also `SET @@autocommit`, `SET SESSION autocommit`). */
function turnsAutocommitOff(sql: string): boolean {
  if (firstKeyword(sql) !== 'set') return false;
  const words = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/[=:;]/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const at = words.findIndex((w) => w.replace(/^@@(?:session\.)?/, '') === 'autocommit');
  return at > 0 && ['0', 'off', 'false'].includes(words[at + 1] ?? '');
}

/** Engines that read a cell as a T-SQL batch, where BEGIN … END is a control-of-flow block. */
const TSQL_DIALECTS = new Set(['sqlserver', 'azuresql']);

/**
 * BEGIN / COMMIT / ROLLBACK that steer the transaction. On SQL Server a bare
 * `BEGIN` or `END` is an IF / WHILE block, not a transaction (that is
 * `BEGIN TRAN`); a bare `END` is COMMIT only where the engine says so
 * (PostgreSQL family, SQLite, DuckDB).
 */
function steersOwnTransaction(piece: string, dialect: string): boolean {
  if (!isTransactionControl(piece)) return false;
  if (!TSQL_DIALECTS.has(dialect.toLowerCase())) return true;
  const words = piece.replace(/;/g, ' ').trim().toLowerCase().split(/\s+/);
  return !(words.length === 1 && (words[0] === 'begin' || words[0] === 'end'));
}

const OWN_TRANSACTION_REFUSAL =
  'One transaction cannot include BEGIN, COMMIT or ROLLBACK: this batch has its own. Turn One transaction off and run it again. Nothing was run.';

export function createEditorRoutes(deps: EditorRouteDeps): Router {
  const router = Router();
  // Per user, per minute. The editor batches a script's plain statements into
  // one request (up to MAX_STATEMENTS), so this counts requests, not
  // statements; 120 leaves room for several destinations, paging and Peek.
  const sqlExecuteLimiter = rateLimit({ windowMs: 60 * 1000, max: 120 });
  const codeCellLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
  const sharedLoginRuns = new SharedLoginRuns();
  // `idempotency` is a factory, not the middleware. Passing the factory itself
  // made Express call it with (req, res, next); it returned a handler and never
  // called next(), so the request hung with no error and no response.
  const writeIdempotency = idempotency();
  router.post('/sql/execute', reads, sqlExecuteLimiter, writeIdempotency, async (req: AppRequest, res: FastifyReply) => {
    const { statements, maxRows, offset, params, datagridAction, seek, orderBy, stopOnError, transaction, session, cancelOnClose, ...ref } = req.body as ConnectionRef & {
      /**
       * The editor tab's session: every statement sent with the same id runs
       * on one dedicated connection, so a BEGIN, the statements after it and
       * the COMMIT or ROLLBACK share it. `expectTransaction` is true when the
       * tab saw a transaction open there.
       */
      session?: unknown;
      statements?: unknown;
      maxRows?: unknown;
      offset?: unknown;
      params?: unknown;
      seek?: unknown;
      /** Order each page by these columns (a compare run). */
      orderBy?: unknown;
      /** Leave the statements after a failure unrun (results end at it). */
      stopOnError?: unknown;
      /** Wrap the batch in one transaction and roll it back on the first failure. */
      transaction?: unknown;
      /** Data Peek / query-result grid CRUD — requires editor.datagrid.*. */
      datagridAction?: unknown;
      /**
       * The caller has a Stop button: closing the request cancels what runs.
       * Opt-in, so a dropped connection does not cut short anyone else's write.
       */
      cancelOnClose?: unknown;
    };
    if (!Array.isArray(statements) || statements.length === 0) {
      sendError(res, 'invalid_input', 'statements[] is required.');
      return;
    }
    const authed = req as AuthedRequest;
    if (denyUnless(authed, res, 'editor.run')) return;
    if (statements.length > deps.MAX_STATEMENTS) {
      sendError(res, 'invalid_input', `At most ${deps.MAX_STATEMENTS} statements per request.`);
      return;
    }
    if (!statements.every(deps.isRunnableStatement)) {
      sendError(res, 'invalid_input', `Every statement must be a non-empty string under ${deps.MAX_STATEMENT_LENGTH} characters.`);
      return;
    }
    // A batch run as one transaction cannot steer the transaction itself: a
    // COMMIT inside it made the statements before it permanent, and a later
    // failure then rolled back nothing while the editor said it had.
    // Resolve the connection before classifying: what a statement does depends
    // on how its database reads the text (a backslash, a `#`, a `$$` mean
    // different things to MySQL and PostgreSQL), so the gate needs the dialect.
    let resolved;
    try {
      resolved = await deps.resolveRef(scopeOf(authed), ref);
    } catch (error: unknown) {
      // A refusal (inline details from a caller who may not send them) stays a 403.
      sendConnectionRefError(res, error);
      return;
    }
    const { dialect } = resolved;
    // The same check on every statement inside each string, read as its
    // database reads it: a T-SQL batch or `UPDATE …; ROLLBACK` sent as one
    // string slipped past the first-keyword check above, and on SQL Server
    // ended in "Transaction has been aborted." with nothing said up front.
    if (
      transaction === true &&
      (statements as string[]).some((sql) =>
        statementsSentByAnyReading(sql, dialect).some((piece) => steersOwnTransaction(piece, dialect)),
      )
    ) {
      sendError(res, 'invalid_input', OWN_TRANSACTION_REFUSAL);
      return;
    }
    // On an engine with no transaction, BEGIN and ROLLBACK do nothing: each
    // statement commits as it runs, and a failure would leave the earlier ones
    // in place while the editor said the batch had rolled back. The sentence
    // is the one Data migrate shows: "X has no transactions" was wrong for
    // MongoDB, which has them on a replica set and is simply not given one.
    if (transaction === true && !dialectHasTransactions(dialect)) {
      sendError(
        res,
        'invalid_input',
        `${dialectFeatureReason(dialect, 'transactions')} One transaction cannot roll this batch back, so run it without One transaction.`,
      );
      return;
    }
    // Where a statement commits as it runs — DDL on MySQL, MariaDB, TiDB,
    // Oracle and CockroachDB, Db2's ADMIN_CMD — it makes everything before it
    // permanent (and on MySQL the statements after it autocommit), so ROLLBACK
    // could not undo the batch while the editor said "1-Tx (atomic)". Refuse
    // before anything runs. One statement on its own is still atomic.
    if (transaction === true) {
      const refusal = oneTransactionRefusal(dialect, statements as string[]);
      if (refusal) {
        sendError(res, 'invalid_input', refusal);
        return;
      }
    }
    // Scan for writes only once the statements are known to be bounded strings.
    // Fail-closed: anything not provably a read needs `editor.write`, so a verb
    // the classifier doesn't recognize is denied instead of executed.
    // Ask for exactly the power each statement needs — data changes, schema
    // changes, or privilege changes — rather than one blanket write bit.
    // Fail-closed: an unrecognized verb classifies as ddl.
    const needed = new Set<Permission>();
    for (const sql of statements as string[]) {
      // Batches inside one string need every category's permission — not just
      // the "broadest" label (CREATE + GRANT is both ddl and grant).
      for (const category of sqlStatementCategories(sql, dialect)) {
        const permission = CATEGORY_PERMISSION[category];
        if (permission) needed.add(permission);
      }
    }
    // Grid CRUD also needs the matching Data grid permission so Access control
    // can allow SQL DML without exposing Add/Edit/Delete on Peek / results.
    // Require the SQL verb to match the claimed action so a client cannot label
    // datagridAction=insert while sending UPDATE/DELETE (or DDL).
    if (datagridAction !== undefined) {
      if (!isDatagridAction(datagridAction)) {
        sendError(res, 'invalid_input', 'datagridAction must be insert, update, or delete.');
        return;
      }
      for (const sql of statements as string[]) {
        // A batch would smuggle a second verb past the per-action permission
        // below — see isSingleSqlStatement.
        if (!isSingleSqlStatement(sql, dialect)) {
          sendError(res, 'invalid_input', 'A Data grid write must be a single statement.');
          return;
        }
        const verb = statementVerb(sql, dialect);
        if (verb !== datagridAction) {
          sendError(res, 'invalid_input', `datagridAction (${datagridAction}) must match SQL verb (${verb ?? 'unknown'}).`);
          return;
        }
      }
      needed.add(DATAGRID_ACTION_PERMISSION[datagridAction]);
    }
    if (needed.size > 0 && denyUnless(authed, res, ...needed)) return;
    // Optional bind parameters, one array per statement. Anything else is a
    // client bug — reject rather than silently dropping the values, which would
    // send a statement whose placeholders have nothing to bind to.
    if (params !== undefined && (!Array.isArray(params) || params.some((p) => !Array.isArray(p)))) {
      sendError(res, 'invalid_input', 'params must be an array of arrays (one per statement).');
      return;
    }
    const parsedSeek = parseSqlSeek(seek);
    if (!parsedSeek.ok) {
      sendError(res, 'invalid_input', parsedSeek.error);
      return;
    }
    const parsedOrder = parseSqlOrderBy(orderBy);
    if (!parsedOrder.ok) {
      sendError(res, 'invalid_input', parsedOrder.error);
      return;
    }
    const parsedSession = parseEditorSession(session);
    if (!parsedSession.ok) {
      sendError(res, 'invalid_input', parsedSession.error);
      return;
    }
    if (parsedSession.value && !deps.editorSessions) {
      sendError(res, 'unavailable', 'Editor sessions are not available on this server. Nothing was run.');
      return;
    }
    // A shared login's visitors must not hold each other up: few runs at once,
    // and each one short.
    const shared = authed.sharedLogin === true && authed.userId !== undefined;
    const leave = shared ? sharedLoginRuns.enter(authed.userId!, authed.ip) : undefined;
    if (leave === null) {
      sendError(res, 'rate_limited', SHARED_LOGIN_BUSY);
      return;
    }
    // `close` also fires after a normal reply; only an unfinished one is a Stop.
    const stop = new AbortController();
    const limitSeconds = sharedLoginQuerySeconds();
    let timedOut = false;
    const timer = shared
      ? setTimeout(() => {
          timedOut = true;
          stop.abort();
        }, limitSeconds * 1000)
      : undefined;
    const onClose = () => {
      if (!res.raw.writableFinished) stop.abort();
    };
    if (cancelOnClose === true) {
      if (res.raw.destroyed) stop.abort();
      else res.raw.once('close', onClose);
    }
    try {
      // Apply the saved connection's schema (CURRENT SCHEMA / search_path) so
      // unqualified names like ORDERS resolve to DEMO.ORDERS, not USER.ORDERS.
      const outcome = await executeEditorStatements(deps.editorSessions, {
        owner: authed.userId,
        session: parsedSession.value,
        dialect: resolved.dialect,
        option: resolved.option,
        schema: resolved.schema,
        statements: statements as string[],
        maxRows: clampMaxRows(maxRows),
        offset: clampOffset(offset),
        params: (params as unknown[][] | undefined) ?? [],
        seek: parsedSeek.value,
        stopOnError: stopOnError === true,
        transaction: transaction === true,
        orderBy: parsedOrder.value,
        readOnly: mayOnlyRead(authed),
        ...(cancelOnClose === true || shared ? { signal: stop.signal } : {}),
      });
      if (timedOut) outcome.results = withTimeout(outcome.results, statements.length, limitSeconds);
      reportActivity(deps.sqlActivity, ref.connectionId, resolved.option, statements as string[], outcome.results);
      res.send(outcome.session ? { results: outcome.results, session: outcome.session } : { results: outcome.results });
    } catch (error: unknown) {
      if (error instanceof EditorSessionError) {
        sendError(res, error.code, error.message);
        return;
      }
      sendThrown(res, error, 'Query execution failed');
    } finally {
      clearTimeout(timer);
      leave?.();
      if (cancelOnClose === true) res.raw.off('close', onClose);
    }
  });

  // Safe, read-only EXPLAIN execution for SQL Server / Azure SQL using an
  // isolated dedicated connection (SET SHOWPLAN_XML ON / SET STATISTICS XML ON).
  router.post('/sql/explain', reads, sqlExecuteLimiter, async (req: AppRequest, res: FastifyReply) => {
    const authed = req as AuthedRequest;
    if (denyUnless(authed, res, 'editor.run')) return;
    const { sql, analyze, ...ref } = (req.body ?? {}) as ConnectionRef & {
      sql?: unknown;
      analyze?: unknown;
    };
    if (typeof sql !== 'string' || !deps.isRunnableStatement(sql)) {
      sendError(res, 'invalid_input', `sql must be a non-empty string under ${deps.MAX_STATEMENT_LENGTH} characters.`);
      return;
    }
    if (analyze !== undefined && typeof analyze !== 'boolean') {
      sendError(res, 'invalid_input', 'analyze must be true or false.');
      return;
    }
    let resolved;
    try {
      resolved = await deps.resolveRef(scopeOf(authed), ref);
    } catch (error: unknown) {
      sendConnectionRefError(res, error);
      return;
    }
    const { dialect } = resolved;
    if (!isSqlServerExplainDialect(dialect)) {
      sendError(res, 'invalid_input', `EXPLAIN endpoint only supports SQL Server and Azure SQL (got ${dialect}).`);
      return;
    }
    const refusal = validateExplainSql(sql, dialect);
    if (refusal) {
      sendError(res, 'invalid_input', refusal);
      return;
    }
    try {
      const result = await runSqlServerExplain(dialect, resolved.option, sql, {
        analyze: analyze === true,
        schema: resolved.schema,
      });
      res.send({ results: [result] });
    } catch (error: unknown) {
      sendThrown(res, error, 'Query explain failed');
    }
  });

  // End a tab's editor sessions (every destination): roll back what is open
  // and close the connections. The editor calls it when a tab closes, the
  // page unloads, or the user resets the tab. Only the caller's own sessions.
  router.post('/sql/session/release', reads, sqlExecuteLimiter, async (req: AppRequest, res: FastifyReply) => {
    const authed = req as AuthedRequest;
    if (denyUnless(authed, res, 'editor.run')) return;
    const parsed = parseEditorSession((req.body as { session?: unknown } | undefined)?.session);
    if (!parsed.ok || !parsed.value) {
      sendError(res, 'invalid_input', parsed.ok ? 'session.id is required.' : parsed.error);
      return;
    }
    if (!deps.editorSessions || !authed.userId) {
      res.send({ released: 0, rolledBack: 0 });
      return;
    }
    try {
      res.send(await deps.editorSessions.release(authed.userId, parsed.value.id));
    } catch (error: unknown) {
      sendThrown(res, error, 'Releasing the editor session failed');
    }
  });

  // TypeScript cells run in the browser, but stripping their types took the
  // whole TypeScript compiler there (3.4 MB, the largest download in the app).
  // The server already has it for Node cells, so the browser sends the source
  // here. It is compiled, never run: the same permission as opening the editor.
  const transpileLimiter = rateLimit({ windowMs: 60 * 1000, max: 120 });
  router.post('/sql/code-cell/transpile', reads, transpileLimiter, async (req: AppRequest, res: FastifyReply) => {
    if (denyUnless(req as AuthedRequest, res, 'editor.access')) return;
    const source = (req.body as { source?: unknown } | undefined)?.source;
    if (typeof source !== 'string' || !source.trim()) {
      sendError(res, 'invalid_input', 'source must be the TypeScript to compile.');
      return;
    }
    if (source.length > MAX_CODE_CELL_LENGTH) {
      sendError(res, 'invalid_input', `source must be under ${MAX_CODE_CELL_LENGTH} characters`);
      return;
    }
    try {
      res.send({ js: await transpileTs(source) });
    } catch (error: unknown) {
      // A type error in the cell, worded by the compiler.
      sendError(res, 'invalid_input', errorMessage(error));
    }
  });

  router.post('/sql/code-cell', codeCellLimiter, async (req: AppRequest, res: FastifyReply) => {
    const body = req.body as CodeCellRequestBody &
      ConnectionRef & { allowWrites?: boolean; beam?: unknown };
    const authed = req as AuthedRequest;
    if (denyUnless(authed, res, 'editor.advanced')) return;
    // A cell builds its SQL at runtime, so "may write" means it could do either
    // kind of change; require both rather than guessing.
    if (body.allowWrites === true && denyUnless(authed, res, 'editor.dml', 'editor.ddl')) return;
    const validated = validateCodeCellRequest(body);
    if (!validated.ok) {
      sendError(res, 'invalid_input', validated.error);
      return;
    }
    const beamParsed = parseBeamEndpoints(body.beam);
    if (!beamParsed.ok) {
      sendError(res, 'invalid_input', beamParsed.error);
      return;
    }
    try {
      // A cell only gets a `sql` bridge when it was run against a credential
      // (or Server Beam endpoints). Without one it still executes — it just
      // cannot reach a database.
      let dialect: string | undefined;
      let runQuery: CellQueryRunner | undefined;
      let beamDialects: Record<string, string> | undefined;
      let defaultBeamAlias: string | undefined;
      let enforceBeamSqlOnCap = false;
      const policy = {
        allowWrites: body.allowWrites === true,
        // The one definition of "can this caller do X" (platform/http/actor-of).
        can: actorOf(req).can,
        // A caller who may only read runs the cell's SQL in a read-only session too.
        readOnly: mayOnlyRead(authed),
      };

      if (beamParsed.value.length > 0) {
        const userId = (req as AuthedRequest).userId;
        const byAlias = new Map<string, CellQueryRunner>();
        beamDialects = {};
        for (const ep of beamParsed.value) {
          const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), {
            connectionId: ep.connectionId,
            password: ep.password,
          });
          // Reach every endpoint before running anything.
          //
          // A Beam cell is usually a copy: `sql.on('source')` reads and
          // `sql.on('target')` writes. Discovering the target is unreachable
          // only when the write is attempted means the read side has already
          // run — and on a cell that also deletes or stages rows, half the work
          // is done with no way to finish it. Failing here costs one round trip
          // and leaves nothing half-applied.
          if (deps.testConnection) {
            let reachable = false;
            let why = '';
            try {
              const probe = await deps.testConnection(resolved.dialect, resolved.option);
              reachable = probe.success;
              if (!reachable) why = 'the server refused the connection';
            } catch (error: unknown) {
              why = errorMessage(error);
            }
            if (!reachable) {
              sendError(
                res,
                'unavailable',
                `Server Beam cannot reach sql.on('${ep.alias}') — ${resolved.dialect} ` +
                  `at ${describeEndpoint(resolved)}. ${why || 'Connection failed.'} ` +
                  'Nothing was run.'
              );
              return;
            }
          }
          byAlias.set(ep.alias, makeCellQueryRunner(resolved, policy));
          beamDialects[ep.alias] = resolved.dialect;
        }
        defaultBeamAlias = beamParsed.value[0]!.alias;
        dialect = beamDialects[defaultBeamAlias];
        runQuery = makeBeamCellQueryRunner(byAlias, defaultBeamAlias);
        enforceBeamSqlOnCap = true;
      } else if (body.connectionId || (body.dialect && body.option)) {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        dialect = resolved.dialect;
        // Per-statement permission check: a cell's SQL is unknown until it
        // runs, so `allowWrites` alone must not be a blanket pass — GRANT still
        // needs `editor.grant`, admin still bypasses as everywhere else.
        runQuery = makeCellQueryRunner(resolved, policy);
      }
      // A caller that goes away (tab closed, request cancelled) gets its
      // sandbox killed rather than left running to its deadline. 'close' on
      // the response also fires after a normal reply; only an unfinished one
      // is an abort.
      const abort = new AbortController();
      const onClose = () => {
        if (!res.raw.writableFinished) abort.abort();
      };
      res.raw.once('close', onClose);
      let result: Awaited<ReturnType<typeof runCodeCellOnServer>>;
      try {
        result = await runCodeCellOnServer(validated.value, {
          dialect,
          allowWrites: body.allowWrites === true,
          runQuery,
          beamDialects,
          defaultBeamAlias,
          enforceBeamSqlOnCap,
          signal: abort.signal,
        });
      } finally {
        res.raw.off('close', onClose);
      }
      res.send(result);
    } catch (error: unknown) {
      sendThrown(res, error, 'Code cell execution failed');
    }
  });

  return router;
}
