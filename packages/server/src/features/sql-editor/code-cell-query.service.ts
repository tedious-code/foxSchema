/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Executes the statements a `-- @node` cell sends over the bridge.
 *
 * This is the trust boundary for `sql` inside a cell: the write policy, the
 * caller's permissions, and the row cap live here, in the API process, not in
 * the worker that runs user code.
 */

import {
  ConnectionFactory,
  isTransactionControl,
  splitSqlStatements,
  sqlStatementCategories,
  type ConnectionOptions,
} from '@foxschema/db';
import { MAX_CELL_QUERY_ROWS } from './code-cell-bridge.service';
import { RESULT_LIMIT_MB, resultBudget } from './sql-execute.service';
import { withRowLimit } from './sql-page-wrap.service';
import { discardConnection, enterReadOnly, leaveReadOnly, readOnlySessionSql } from './read-only-session.service';
import type { CellQueryRunner } from './code-cell-execute.service';
import { CATEGORY_PERMISSION, type Permission } from '@foxschema/shared';

export interface CellQueryPolicy {
  /** Mirrors the editor's Safe mode: false blocks every non-read statement. */
  allowWrites: boolean;
  /**
   * The caller's effective permissions. Checked per statement because a cell
   * builds its SQL at runtime — the route cannot know up front whether a cell
   * will INSERT a row or GRANT a privilege.
   */
  can: (permission: Permission) => boolean;
  /**
   * The caller may only read: run each statement in a read-only session
   * (read-only-session.service), as POST /sql/execute does.
   */
  readOnly?: boolean;
}

/**
 * Turn positional driver rows into the object shape cells already consume.
 *
 * Cells (and Server Beam copies) read `row.id`, `row.name`, … — one key per
 * name. When a join selects `id` from two tables the driver can still hand
 * both values back as arrays, but packing them into an object would keep only
 * the last one. `/sql/execute` already prefers positional rows for that
 * reason; the bridge used to stay on the name-keyed path, so a Beam cell that
 * `SELECT *`'d a join and wrote the objects elsewhere silently persisted the
 * wrong table's values.
 *
 * Fail closed when names collide: inventing `id_2` would still surprise a
 * write that expected `id`, and blanking the duplicate would drop data. Alias
 * in the SELECT list instead so every value reaches the cell under a unique key.
 */
export function objectRowsFromPositional(
  columns: readonly string[],
  rows: readonly (readonly unknown[])[]
): Record<string, unknown>[] {
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const name of columns) {
    if (seen.has(name)) {
      if (!dupes.includes(name)) dupes.push(name);
    } else {
      seen.add(name);
    }
  }
  if (dupes.length > 0) {
    throw new Error(
      `sql\`…\` returned duplicate column names (${dupes.join(', ')}). ` +
        `Alias them in the SELECT list (e.g. orders.id AS order_id) so every ` +
        `value reaches the cell — object rows cannot keep two columns with the same name.`
    );
  }
  return rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i]!] = row[i];
    }
    return obj;
  });
}

function abortErrorFor(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === 'string' && reason) return new Error(reason);
  return new Error('Code cell query cancelled');
}

/**
 * Race `promise` against `signal`. When aborted, swallows any late rejection
 * from `promise` so driver teardown errors cannot surface as unhandledRejection.
 */
function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortErrorFor(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(abortErrorFor(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

const MYSQL_FAMILY_DIALECTS = new Set(['mysql', 'mariadb', 'tidb']);
const POSTGRES_FAMILY_DIALECTS = new Set([
  'postgres',
  'postgresql',
  'cockroachdb',
  'yugabyte',
  'yugabytedb',
  'redshift',
]);

/**
 * Best-effort cancellation/teardown of an in-flight DB connection when a code
 * cell is aborted or times out. Returns `true` when teardown owns closing or
 * discarding the connection so the `finally` block does not double-release
 * (which throws in pg-pool) or race `close()` against an active Oracle call.
 */
function abortInFlightConnection(
  dialect: string,
  connection: unknown,
  inFlightQuery?: Promise<unknown>
): boolean {
  if (!connection || typeof connection !== 'object') return false;
  const conn = connection as Record<string, unknown>;
  const normalizedDialect = dialect.toLowerCase();

  // Oracle handle: { _type: 'pool' | 'tx', conn }. Break execution and defer
  // ConnectionFactory.close() until both breakExecution() and the in-flight
  // execute() promise settle so oracledb does not fail with NJS-030.
  if (normalizedDialect === 'oracle') {
    if (!inFlightQuery) return false;
    const oracleConn = conn.conn as { breakExecution?: () => Promise<void> | void } | undefined;
    if (typeof oracleConn?.breakExecution === 'function') {
      let breakPromise: Promise<unknown> = Promise.resolve();
      try {
        breakPromise = Promise.resolve(oracleConn.breakExecution()).catch(() => undefined);
      } catch {
        /* already closed */
      }
      const settleQuery = inFlightQuery.then(
        () => undefined,
        () => undefined
      );
      void Promise.allSettled([breakPromise, settleQuery]).then(() =>
        ConnectionFactory.close(dialect, connection).catch(() => undefined)
      );
      return true;
    }
    return false;
  }

  // mysql2 PoolConnection / dedicated PromiseConnection: strictly gated to
  // MySQL-family dialects so we never call .destroy() on shared cached clients
  // such as node-redis.
  if (MYSQL_FAMILY_DIALECTS.has(normalizedDialect)) {
    if (typeof conn.destroy === 'function') {
      try {
        (conn.destroy as () => void)();
      } catch {
        /* already closed */
      }
      return true;
    }
    const innerDestroy = (conn.connection as { destroy?: unknown } | undefined)?.destroy;
    if (typeof innerDestroy === 'function') {
      try {
        (innerDestroy as () => void).call(conn.connection);
      } catch {
        /* already closed */
      }
      return true;
    }
    return false;
  }

  // pg / redshift PoolClient: destroy the socket so an in-flight query fails
  // immediately instead of holding a backend slot, then release(true) so
  // pg-pool discards the dead client instead of returning it to the idle pool.
  if (POSTGRES_FAMILY_DIALECTS.has(normalizedDialect)) {
    const stream = (conn.connection as { stream?: { destroy?: () => void } } | undefined)?.stream;
    if (typeof stream?.destroy === 'function') {
      try {
        stream.destroy();
      } catch {
        /* already destroyed */
      }
    }
    if (typeof conn.release === 'function') {
      try {
        (conn.release as (destroy?: boolean) => void)(true);
      } catch {
        /* already released */
      }
      return true;
    }
    return false;
  }

  // Generic/other driver: let `finally` close via ConnectionFactory.close().
  return false;
}

/**
 * Fail closed: silently returning a prefix lets a cell treat a partial SELECT
 * as complete (e.g. DELETE … WHERE id IN (…ids…)) and corrupt data.
 */
/** The cell must see a complete result, so one past the size limit is refused, not cut. */
class CellResultTooLarge extends Error {
  constructor() {
    super(`sql\`…\` returned more than ${RESULT_LIMIT_MB} MB. Read fewer rows or columns.`);
  }
}

function refuseTooMany(count: number): void {
  if (count <= MAX_CELL_QUERY_ROWS) return;
  throw new Error(
    `sql\`…\` returned too many rows; the bridge refuses more than ${MAX_CELL_QUERY_ROWS}. ` +
      'Add LIMIT / chunk the query so the cell sees a complete result.'
  );
}

/**
 * Build the bridge runner for one resolved connection.
 *
 * Both checks matter and neither replaces the other: Safe mode is the user's
 * own guard rail, while the permission check is what the role system promises.
 * Without the second, `allowWrites` would be a blanket pass and an editor could
 * run `GRANT` from a cell — escalating past the `editor.grant` boundary that
 * exists precisely to stop that.
 */
export function makeCellQueryRunner(
  resolved: { dialect: string; option: ConnectionOptions },
  policy: CellQueryPolicy
): CellQueryRunner {
  return async (text: string, params: unknown[], _alias?: string, signal?: AbortSignal) => {
    const sql = text.trim();
    if (!sql) throw new Error('Empty statement');

    // Each call borrows a pooled connection and hands it back. A BEGIN would
    // go back to the pool with its transaction (and locks) open for whoever
    // borrows it next, and the COMMIT would run on some other connection.
    if (splitSqlStatements(sql).some(({ text: piece }) => isTransactionControl(piece))) {
      throw new Error(
        'A code cell cannot run BEGIN, COMMIT or ROLLBACK: each sql`…` call runs on its own connection, so a ' +
          'transaction cannot span them. Run the transaction as plain SQL in the editor.'
      );
    }

    // Fail-closed, same classifier as the /sql/execute gate: an unrecognized
    // verb lands in `ddl` rather than slipping through as a read. Batches are
    // classified per statement so a leading SELECT cannot hide a write/GRANT,
    // and read as this connection's database reads them.
    const categories = sqlStatementCategories(sql, resolved.dialect);
    for (const category of categories) {
      if (category === 'read') continue;
      if (!policy.allowWrites) {
        throw new Error(
          'Safe mode is on — this cell tried to run a write/DDL statement. ' +
            'Turn Safe mode off (or confirm the run) to allow writes from code cells.'
        );
      }
      const permission = CATEGORY_PERMISSION[category];
      if (permission && !policy.can(permission)) {
        throw new Error(
          `Permission denied: this cell tried to run a statement requiring "${permission}".`
        );
      }
    }

    if (signal?.aborted) {
      throw abortErrorFor(signal);
    }

    // Prefer positional when the driver offers it: that is the only path that
    // can see a join's duplicate column names before they collapse into an
    // object. Drivers without it (SQLite, Oracle, Db2, …) keep the name-keyed
    // path — same residual as the SQL Editor grid on those engines.
    const connectionPromise = ConnectionFactory.create(resolved.dialect, resolved.option);
    let connection: unknown;
    try {
      connection = await raceWithAbort(connectionPromise, signal);
    } catch (error) {
      // If aborted while ConnectionFactory.create was still pending, close the
      // late-arriving connection immediately so it cannot leak from the pool.
      if (signal?.aborted) {
        void connectionPromise.then(
          (lateConnection) =>
            ConnectionFactory.close(resolved.dialect, lateConnection).catch(() => undefined),
          () => undefined
        );
      }
      throw error;
    }

    let closed = false;
    let inFlightQuery: Promise<unknown> | undefined;
    const readOnly = policy.readOnly ? readOnlySessionSql(resolved.dialect) : null;
    let readOnlyOn = false;
    const closeOnce = async () => {
      if (closed) return;
      closed = true;
      // Put the read-only session back; a connection that cannot be is discarded, never pooled.
      if (readOnly && readOnlyOn && !(await leaveReadOnly(resolved.dialect, connection, readOnly))) {
        await discardConnection(resolved.dialect, connection);
        return;
      }
      await ConnectionFactory.close(resolved.dialect, connection);
    };

    const onAbort = () => {
      if (closed) return;
      if (abortInFlightConnection(resolved.dialect, connection, inFlightQuery)) {
        closed = true;
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      if (signal?.aborted) {
        onAbort();
        throw abortErrorFor(signal);
      }
      if (readOnly) {
        readOnlyOn = true;
        await enterReadOnly(resolved.dialect, connection, readOnly);
      }
      const run = async (statement: string) => {
        const budget = resultBudget();
        const positional = ConnectionFactory.executePositional(resolved.dialect, connection, statement, params, undefined, budget);
        const query =
          positional ??
          ConnectionFactory.executeOnConnection<Record<string, unknown>>(
            resolved.dialect, connection, statement, params, undefined, budget
          );
        inFlightQuery = query;
        const read = await raceWithAbort<unknown>(query, signal);
        if (budget.cut) throw new CellResultTooLarge();
        return read;
      };
      // The database stops one row past the cap: a forgotten LIMIT on a big
      // table would otherwise fill the server's memory before it is refused.
      const limited = withRowLimit(sql, resolved.dialect, MAX_CELL_QUERY_ROWS + 1);
      const result = await run(limited ?? sql).catch((error: unknown) => {
        const canRetry = limited && !(error instanceof CellResultTooLarge) && !signal?.aborted && ConnectionFactory.transactionState(resolved.dialect, connection) !== 'failed';
        if (!canRetry) throw error;
        // The limit may not fit this statement. If the statement itself is wrong, this gives its own error.
        return run(sql);
      });
      if (Array.isArray(result)) {
        refuseTooMany(result.length);
        return result as Record<string, unknown>[];
      }
      const { columns, rows } = (result ?? {}) as { columns?: string[]; rows?: unknown[][] };
      if (!Array.isArray(rows)) return [];
      refuseTooMany(rows.length);
      return objectRowsFromPositional(Array.isArray(columns) ? columns : [], rows);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      await closeOnce();
    }
  };
}

/**
 * Server Beam router: pick a per-alias runner. Unknown aliases fail closed.
 */
export function makeBeamCellQueryRunner(
  byAlias: Map<string, CellQueryRunner>,
  defaultAlias?: string
): CellQueryRunner {
  return async (text, params, alias, signal) => {
    const key = alias ?? defaultAlias;
    if (!key) {
      throw new Error('Server Beam query missing alias — use sql.on("source") or sql.on("target")');
    }
    const runner = byAlias.get(key);
    if (!runner) {
      const known = [...byAlias.keys()].join(', ') || '(none)';
      throw new Error(`Unknown Server Beam alias "${key}". Known: ${known}`);
    }
    return runner(text, params, key, signal);
  };
}
