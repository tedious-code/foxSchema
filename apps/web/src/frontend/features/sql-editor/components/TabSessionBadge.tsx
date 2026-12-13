/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The status bar's "open transaction" badge for the active tab: where the
 * tab's session holds a transaction (and its locks) until COMMIT or ROLLBACK,
 * or where it failed and accepts only ROLLBACK.
 */
import type { TabSessionState } from '../lib/editorSession';

/** The confirmation before a close or reset rolls back the tab's open transaction. */
export function rollbackConfirmText(action: 'close' | 'reset', names: readonly string[]): string {
  const where = names.join(', ');
  return action === 'close'
    ? `This tab has an open transaction on ${where} — closing rolls it back.`
    : `Ending this tab's session rolls back the open transaction on ${where}. Continue?`;
}

export function TabSessionBadge({
  states,
  nameOf,
  onReset,
}: {
  states: TabSessionState | undefined;
  nameOf: (connectionId: string) => string;
  onReset: () => void;
}) {
  const open = Object.entries(states ?? {}).filter(([, s]) => s.inTransaction);
  if (open.length === 0) return null;
  const aborted = open.filter(([, s]) => s.aborted).map(([id]) => nameOf(id));
  const names = open.map(([id]) => nameOf(id));
  return (
    <span className="flex items-center gap-1.5">
      <span
        data-testid="sql-editor-open-transaction"
        className={`px-1.5 rounded font-semibold ${
          aborted.length ? 'bg-rose-950 text-rose-300' : 'bg-amber-950 text-amber-300'
        }`}
        title="This tab's statements run on one session per destination. COMMIT or ROLLBACK ends the transaction; until then it holds its locks. Closing the tab rolls it back."
      >
        {aborted.length
          ? `Transaction failed on ${aborted.join(', ')} — ROLLBACK to continue`
          : `Open transaction · ${names.join(', ')}`}
      </span>
      <button
        type="button"
        data-testid="sql-editor-reset-session"
        className="text-slate-500 hover:text-slate-200 underline-offset-2 hover:underline"
        title="Roll back and close this tab's session on every destination"
        onClick={() => {
          if (window.confirm(rollbackConfirmText('reset', names))) onReset();
        }}
      >
        End session
      </button>
    </span>
  );
}
