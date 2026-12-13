/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The status bar's transaction mode: what Run would do with this batch, said
 * before it runs.
 */
import { useMemo } from 'react';
import { oneTransactionVerdict } from '../lib/oneTransaction';

export function TransactionModeLabel({
  oneTransaction,
  statements,
  dialects,
}: {
  oneTransaction: boolean;
  /** What Run would send, in order. */
  statements: readonly string[];
  /** The dialect of each destination Run would send to. */
  dialects: readonly string[];
}) {
  const verdict = useMemo(
    () => (oneTransaction ? oneTransactionVerdict(statements, dialects) : null),
    [oneTransaction, statements, dialects]
  );
  if (!verdict) return <span data-testid="sql-editor-tx-mode">Autocommit</span>;
  if (verdict.atomic) return <span data-testid="sql-editor-tx-mode">1-Tx (atomic)</span>;
  return (
    <span data-testid="sql-editor-tx-mode" className="text-amber-400" title={verdict.reason}>
      1-Tx off ({verdict.short}): {verdict.runs ?? 'statement by statement'}
    </span>
  );
}
