/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The status bar's transaction mode: what Run would do with this batch, said
 * before it runs.
 */
import { useMemo } from 'react';
import { dialectFeatureReason } from '@/shared/lib/dialect-features';
import { dialectHasTransactions } from '@/shared/lib/provider-settings';
import { isTransactionControl } from '@/shared/lib/sql-splitter';
import { oneTransactionVerdict } from '../lib/oneTransaction';

/**
 * Per engine, not only per toggle. "Autocommit" is only true on an engine with
 * transactions, outside one: next to the "Open transaction" badge, or before a
 * typed BEGIN, it was wrong. "1-Tx (atomic)" is only true on an engine that has
 * transactions at all — Redis, MongoDB and ClickHouse open none.
 */
export function TransactionModeLabel({
  oneTransaction,
  statements,
  dialects,
  inTransaction = false,
}: {
  oneTransaction: boolean;
  /** What Run would send, in order. */
  statements: readonly string[];
  /** The dialect of each destination Run would send to. */
  dialects: readonly string[];
  /** The tab's session already holds an open transaction on a destination. */
  inTransaction?: boolean;
}) {
  const verdict = useMemo(
    () => (oneTransaction ? oneTransactionVerdict(statements, dialects) : null),
    [oneTransaction, statements, dialects]
  );
  const noTransaction = dialects.find((d) => !dialectHasTransactions(d));
  if (noTransaction && (!verdict || verdict.atomic)) {
    return (
      <span data-testid="sql-editor-tx-mode" title={dialectFeatureReason(noTransaction, 'transactions')}>
        No transactions
      </span>
    );
  }
  if (!verdict) {
    if (inTransaction) {
      return (
        <span data-testid="sql-editor-tx-mode" title="This tab's session holds an open transaction: statements run inside it until COMMIT or ROLLBACK.">
          In transaction
        </span>
      );
    }
    if (statements.some((s) => isTransactionControl(s))) {
      return (
        <span data-testid="sql-editor-tx-mode" title="This run has its own BEGIN, COMMIT or ROLLBACK: its statements run in order on this tab's session, inside the transaction you wrote.">
          Your transaction
        </span>
      );
    }
    return <span data-testid="sql-editor-tx-mode">Autocommit</span>;
  }
  if (verdict.atomic) return <span data-testid="sql-editor-tx-mode">1-Tx (atomic)</span>;
  return (
    <span data-testid="sql-editor-tx-mode" className="text-amber-400" title={verdict.reason}>
      1-Tx off ({verdict.short}): {verdict.runs ?? 'statement by statement'}
    </span>
  );
}
