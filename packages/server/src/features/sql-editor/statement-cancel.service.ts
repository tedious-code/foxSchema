/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stop a statement that is running on `connection`.
 *
 * Closing the connection does not do it: PostgreSQL and MySQL carry on with
 * the statement, and an UPDATE then commits with nobody listening. So the
 * database is asked, from a second connection (Oracle takes the request on the
 * same one). The statement then fails on its own connection with the
 * database's "cancelled" error, and everything after it runs as for any other
 * failure: the transaction, the session and the connection stay usable.
 */
import { ConnectionFactory, type ConnectionOptions } from '@foxschema/db';
import { canCancelStatement } from '@foxschema/shared';
import { dialectFamily } from '@foxschema/sql';

/** CockroachDB has no backend pid to cancel by; a connection's session id never changes. */
const cockroachSessionIds = new WeakMap<object, string>();

/** The server's own number for this connection: pg's `processID`, mysql2's `threadId`. */
function backendNumber(connection: object, field: 'processID' | 'threadId'): number | null {
  const conn = connection as Record<string, unknown> & { connection?: Record<string, unknown> };
  const id = conn[field] ?? conn.connection?.[field];
  return typeof id === 'number' && Number.isSafeInteger(id) ? id : null;
}

async function cockroachSessionId(connection: object): Promise<string | null> {
  const known = cockroachSessionIds.get(connection);
  if (known) return known;
  const [row] = await ConnectionFactory.executeOnConnection<{ session_id?: unknown }>(
    'cockroachdb',
    connection,
    'SHOW session_id',
    [],
  ).catch(() => []);
  // Goes into the CANCEL statement as text, so take nothing but the hex it is.
  if (typeof row?.session_id !== 'string' || !/^[0-9a-f]+$/i.test(row.session_id)) return null;
  cockroachSessionIds.set(connection, row.session_id);
  return row.session_id;
}

/** What to run on a second connection to stop this one, or null when it cannot be named. */
async function cancelSqlFor(dialect: string, connection: object): Promise<string | null> {
  if (dialect === 'cockroachdb') {
    const id = await cockroachSessionId(connection);
    return id && `CANCEL QUERIES (SELECT query_id FROM [SHOW CLUSTER QUERIES] WHERE session_id = '${id}')`;
  }
  if (dialectFamily(dialect) === 'mysql') {
    const id = backendNumber(connection, 'threadId');
    return id === null ? null : `KILL QUERY ${id}`;
  }
  const id = backendNumber(connection, 'processID');
  return id === null ? null : `SELECT pg_cancel_backend(${id})`;
}

/**
 * A function that asks the database to stop what `connection` is running, or
 * null where Fox cannot. Get it before running anything: CockroachDB must be
 * asked for the connection's session id first. The function never throws; a
 * cancel that cannot be sent leaves the statement running.
 */
export async function cancellerFor(
  dialect: string,
  option: ConnectionOptions,
  connection: unknown,
): Promise<(() => Promise<void>) | null> {
  const d = dialect.trim().toLowerCase();
  if (!connection || typeof connection !== 'object' || !canCancelStatement(d)) return null;

  if (d === 'oracle') {
    const oracle = (connection as { conn?: { breakExecution?: () => Promise<void> } }).conn;
    if (typeof oracle?.breakExecution !== 'function') return null;
    return async () => {
      await oracle.breakExecution!().catch(() => undefined);
    };
  }

  const sql = await cancelSqlFor(d, connection);
  if (!sql) return null;
  return async () => {
    try {
      const second = await ConnectionFactory.create(dialect, option, { pooled: false });
      try {
        await ConnectionFactory.executeOnConnection(dialect, second, sql, []);
      } finally {
        await ConnectionFactory.close(dialect, second);
      }
    } catch {
      /* the database refused or could not be reached: the statement runs on */
    }
  };
}
