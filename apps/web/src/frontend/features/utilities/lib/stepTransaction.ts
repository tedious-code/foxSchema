/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A step a planner writes as `BEGIN; …; COMMIT;` (PostgreSQL), turned into
 * the statements between, run inside the server's own transaction.
 *
 * Sent as text with stop-on-error, a failing statement left COMMIT unrun and
 * the connection went back to the pool inside an aborted transaction: pg's
 * pool does not roll back on release, so the next queries on that connection
 * failed with "current transaction is aborted". With `transaction: true` the
 * server begins, rolls back on a failure, commits otherwise, and releases a
 * clean connection. A step that is one batch (SQL Server's `SET XACT_ABORT ON
 * … COMMIT TRANSACTION`) or has no transaction of its own is left as it is.
 *
 * Where the engine cannot hold the statements in one transaction —
 * CockroachDB, MySQL and Oracle commit DDL as it runs — the server refuses
 * `transaction: true` for them (a 400), so the step runs statement by
 * statement instead, with a note that says so. The SQL editor asks the same
 * question (`oneTransactionVerdict`) before it wraps a batch.
 */
import { oneTransactionVerdict } from '@/features/sql-editor/state';

const OPENERS = new Set(['BEGIN', 'BEGIN TRANSACTION', 'BEGIN WORK', 'START TRANSACTION']);
const CLOSERS = new Set(['COMMIT', 'COMMIT TRANSACTION', 'COMMIT WORK', 'END', 'END TRANSACTION']);

const keyword = (statement: string) =>
  statement
    .trim()
    .replace(/;$/, '')
    .trim()
    .split(/\s+/)
    .join(' ')
    .toUpperCase();

export interface StepRun {
  statements: string[];
  /** Ask the server to run `statements` in one transaction. */
  transaction: boolean;
  /** Set when the step asked for a transaction the engine cannot give: why it runs statement by statement. */
  note?: string;
}

export function stepStatements(statements: string[], dialect: string): StepRun {
  const first = statements[0];
  const last = statements[statements.length - 1];
  if (statements.length >= 2 && first && last && OPENERS.has(keyword(first)) && CLOSERS.has(keyword(last))) {
    const inner = statements.slice(1, -1);
    const verdict = oneTransactionVerdict(inner, [dialect]);
    if (verdict.atomic) return { statements: inner, transaction: true };
    return {
      statements: inner,
      transaction: false,
      note:
        `${verdict.cause ?? verdict.reason} This step runs statement by statement, not as one transaction: ` +
        'if one fails, the ones before it stay applied.',
    };
  }
  return { statements, transaction: false };
}
