/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A read-only session for a caller who may only read (security audit 2026-12).
 *
 * The classifier (`@foxschema/sql` side-effects) prices what it can see in the
 * text. A write it cannot see — inside a function body, or a side-effect
 * function it has no name for — is the database's to refuse, so the caller's
 * statements run on a session the database keeps read-only. Shared by the
 * editor (`runStatements`) and code cells (`makeCellQueryRunner`).
 *
 * The connection is put back as it was before it goes back to a pool. When
 * that fails, the connection is discarded instead: a pooled connection left
 * read-only fails the next editor's UPDATE, and one left read-write by a
 * reset that overrode the server's own default hands the next Viewer a
 * writable session.
 */
import { ConnectionFactory, getAdapter } from '@foxschema/db';

export interface ReadOnlySession {
  /** Sent before the caller's statements (and again before each one, see runStatements). */
  enter: readonly string[];
  /** Steps sent afterwards; each step is alternatives, tried in order until one succeeds. */
  leave: readonly (readonly string[])[];
  /** Open the adapter's transaction first (Oracle): its SET TRANSACTION is then not autocommitted away. */
  transaction?: true;
}

/**
 * How a dialect keeps a session read-only for one run, or null where the
 * engine has no read-only mode Fox can switch on and off on a shared
 * connection.
 *
 * - PostgreSQL, CockroachDB, YugabyteDB: `default_transaction_read_only`, so
 *   every statement runs in its own READ ONLY transaction and one failure does
 *   not abort the next (as one READ ONLY transaction around the run would).
 *   RESET puts back the role's or database's own default.
 * - MySQL, MariaDB: the session's transaction access mode, then `= DEFAULT`
 *   (the server's global value) — not READ WRITE, which would override a
 *   server kept read-only by its global `transaction_read_only`. The variable
 *   is `transaction_read_only` on MySQL 5.7.20+ and MariaDB 11.1+, and
 *   `tx_read_only` before; both are tried.
 * - Oracle: one `SET TRANSACTION READ ONLY` transaction for the run (a failed
 *   statement does not end an Oracle transaction), rolled back after it.
 *
 * None: SQL Server, Azure SQL and Db2 (no read-only transaction mode); TiDB
 * (READ ONLY is a no-op function, refused unless `tidb_enable_noop_functions`
 * is on); Redshift (not verified); SQLite (`PRAGMA query_only` on the shared
 * handle would race between requests; SQLite reads cannot write, and the
 * SQLite guard refuses load_extension / ATTACH); DuckDB (enable_external_access
 * cannot be turned back on for the shared instance); ClickHouse (`readonly`
 * is a per-query setting the adapter does not pass); Redis, MongoDB.
 *
 * pg_terminate_backend, dblink, COPY … PROGRAM and friends still run in a
 * READ ONLY transaction: the classifier prices those.
 */
export function readOnlySessionSql(dialect: string): ReadOnlySession | null {
  switch (dialect.trim().toLowerCase()) {
    case 'postgres':
    case 'cockroachdb':
    case 'yugabytedb':
      return { enter: ['SET default_transaction_read_only = on'], leave: [['RESET default_transaction_read_only']] };
    case 'mysql':
      return {
        enter: ['SET SESSION TRANSACTION READ ONLY'],
        leave: [['SET SESSION transaction_read_only = DEFAULT', 'SET SESSION tx_read_only = DEFAULT']],
      };
    case 'mariadb':
      return {
        enter: ['SET SESSION TRANSACTION READ ONLY'],
        leave: [['SET SESSION tx_read_only = DEFAULT', 'SET SESSION transaction_read_only = DEFAULT']],
      };
    case 'oracle':
      return { enter: ['SET TRANSACTION READ ONLY'], leave: [], transaction: true };
    default:
      return null;
  }
}

/** Make the session read-only (throws when the database refuses). */
export async function enterReadOnly(dialect: string, connection: unknown, session: ReadOnlySession, opening = true): Promise<void> {
  if (opening && session.transaction) await getAdapter(dialect).beginTransaction(connection);
  for (const sql of session.enter) await ConnectionFactory.executeOnConnection(dialect, connection, sql, []);
}

/** Put the session back. False when it could not be: the connection must not be reused. */
export async function leaveReadOnly(dialect: string, connection: unknown, session: ReadOnlySession): Promise<boolean> {
  if (session.transaction) {
    try {
      await getAdapter(dialect).rollbackTransaction(connection);
    } catch {
      return false;
    }
  }
  for (const alternatives of session.leave) {
    let done = false;
    for (const sql of alternatives) {
      try {
        await ConnectionFactory.executeOnConnection(dialect, connection, sql, []);
        done = true;
        break;
      } catch {
        /* the next spelling, or give up */
      }
    }
    if (!done) return false;
  }
  return true;
}

/**
 * Close a connection for good rather than hand it back to its pool: pg's
 * PoolClient `release(true)`, mysql2's `destroy()`, an Oracle pooled
 * connection closed with `drop`. The same driver shapes the code-cell abort
 * path tears down; anything else is closed as usual.
 */
export async function discardConnection(dialect: string, connection: unknown): Promise<void> {
  const conn = (connection ?? {}) as Record<string, unknown> & { __dedicated?: boolean };
  const d = dialect.trim().toLowerCase();
  try {
    if ((d === 'postgres' || d === 'cockroachdb' || d === 'yugabytedb') && !conn.__dedicated && typeof conn.release === 'function') {
      (conn.release as (destroy?: boolean) => void)(true);
      return;
    }
    if ((d === 'mysql' || d === 'mariadb') && typeof conn.destroy === 'function') {
      (conn.destroy as () => void)();
      return;
    }
    if (d === 'oracle' && conn._type === 'pool' && typeof (conn.conn as { close?: unknown })?.close === 'function') {
      await (conn.conn as { close: (o: { drop: boolean }) => Promise<void> }).close({ drop: true });
      return;
    }
  } catch {
    /* already gone */
    return;
  }
  // A dedicated connection closes on release anyway.
  await ConnectionFactory.close(dialect, connection).catch(() => undefined);
}
