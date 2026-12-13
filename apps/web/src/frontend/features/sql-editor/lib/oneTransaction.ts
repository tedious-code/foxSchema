/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Whether a batch can run as One transaction, and why not when it cannot.
 *
 * The server refuses a One transaction batch it cannot roll back (a 400), so
 * the editor asks first, with the same rules, and runs such a batch statement
 * by statement instead. The status bar reads the same answer, so "1-Tx
 * (atomic)" only shows for a batch that would really be atomic.
 */
import { implicitCommitReason } from '@foxschema/ui-shared';
import { dialectFeatureReason } from '@/shared/lib/dialect-features';
import { dialectHasTransactions } from '@/shared/lib/provider-settings';
import { isTransactionControl, statementVerb } from '@/shared/lib/sql-splitter';
import { parseSetDirectives } from '@/shared/lib/sql-variables';
import { detectCodeCell } from './codeCellRunner';

export type OneTransactionVerdict =
  | { atomic: true }
  | {
      atomic: false;
      /** The whole sentence: shown with the results, and as the status bar's tooltip. */
      reason: string;
      /** A few words for the status bar. */
      short: string;
      /** How the batch runs instead, for the status bar; "statement by statement" when absent. */
      runs?: string;
      /** The engine's rule alone ("CockroachDB commits DDL immediately …"), for callers that word the rest themselves. */
      cause?: string;
    };

/**
 * The first statement that commits as it runs on one of `dialects`, and why.
 * With `skipControl`, the batch's own BEGIN/COMMIT do not count: the question
 * is then which other statement ends the transaction they opened.
 */
function implicitCommit(
  statements: readonly string[],
  dialects: readonly string[],
  skipControl = false
): { index: number; reason: string; verb?: string } | null {
  for (const dialect of dialects) {
    for (const [index, sql] of statements.entries()) {
      if (skipControl && isTransactionControl(sql)) continue;
      const reason = implicitCommitReason(dialect, sql);
      if (reason) return { index, reason, verb: statementVerb(sql, dialect)?.toUpperCase() };
    }
  }
  return null;
}

/**
 * Whether `statements` (the editor source of what Run would send, in order)
 * run as one transaction on every one of `dialects`. A single statement is
 * atomic on its own and is never batched.
 */
export function oneTransactionVerdict(
  statements: readonly string[],
  dialects: readonly string[]
): OneTransactionVerdict {
  if (statements.length < 2) return { atomic: true };
  if (statements.some((s) => detectCodeCell(s) || parseSetDirectives(s).directives.length > 0)) {
    return {
      atomic: false,
      reason:
        'One transaction applies to plain SQL. This run has a code cell or an @set, so each statement runs on its own.',
      short: 'code cell or @set',
    };
  }
  // ClickHouse, Redis and MongoDB open no transaction: each statement commits
  // as it runs, so a failure cannot take the earlier ones back.
  const noTransaction = dialects.find((d) => !dialectHasTransactions(d));
  if (noTransaction) {
    return {
      atomic: false,
      reason: `${dialectFeatureReason(noTransaction, 'transactions')} This run goes statement by statement instead of as one transaction.`,
      short: 'no transactions',
      cause: dialectFeatureReason(noTransaction, 'transactions'),
    };
  }
  // A BEGIN or COMMIT of the batch's own would end the wrapping transaction
  // halfway, so One transaction leaves the batch alone. Each statement runs on
  // this tab's session, so a typed BEGIN is a real transaction there (P0-9) —
  // except that DDL still commits it on engines that commit DDL.
  if (statements.some((s) => isTransactionControl(s))) {
    const ddl = implicitCommit(statements, dialects, true);
    return {
      atomic: false,
      reason:
        "This run has its own BEGIN, COMMIT or ROLLBACK, so One transaction does not wrap it: its statements run in order " +
        "on this tab's session, inside the transaction you wrote." +
        (ddl ? ` ${ddl.reason} Statement ${ddl.index + 1}${ddl.verb ? ` (${ddl.verb})` : ''} commits that transaction when it runs.` : ''),
      short: 'own BEGIN/COMMIT',
      runs: 'your transaction',
    };
  }
  // DDL on MySQL, MariaDB, TiDB, Oracle and CockroachDB, or Db2's ADMIN_CMD,
  // commits as it runs and makes everything before it permanent.
  const ddl = implicitCommit(statements, dialects);
  if (ddl) {
    // `SET autocommit = 0` commits nothing: its reason says what it does, and
    // "would commit the statements before it" would be false (the server words
    // its refusal the same way).
    const effect = /^SET autocommit = 0\b/.test(ddl.reason)
      ? 'changes how the session commits'
      : 'would commit the statements before it';
    return {
      atomic: false,
      reason:
        `${ddl.reason} Statement ${ddl.index + 1}${ddl.verb ? ` (${ddl.verb})` : ''} ${effect}, ` +
        'so this run goes statement by statement instead of as one transaction.',
      short: 'DDL commits',
      cause: ddl.reason,
    };
  }
  return { atomic: true };
}
