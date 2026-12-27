/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Compact amber staging banner for pending inline DataGrid cell edits — shows
 * edit/row counts, expandable SQL preview, discard-all, commit action, and any
 * commit error cleanly inline.
 */
import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Loader2,
  Pencil,
  RotateCcw,
} from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';

export interface PendingEditsBarProps {
  pendingCount: number;
  dirtyRowCount: number;
  previewSqlStatements: readonly string[];
  committing?: boolean;
  disabledReason?: string | null;
  error?: string | null;
  onDiscardAll: () => void;
  onCommit: () => void;
}

export const PendingEditsBar: React.FC<PendingEditsBarProps> = ({
  pendingCount,
  dirtyRowCount,
  previewSqlStatements,
  committing = false,
  disabledReason = null,
  error = null,
  onDiscardAll,
  onCommit,
}) => {
  const [showPreview, setShowPreview] = useState(false);

  const previewText = useMemo(
    () => previewSqlStatements.join('\n'),
    [previewSqlStatements]
  );

  if (pendingCount === 0) return null;

  const editWord = pendingCount === 1 ? 'edit' : 'edits';
  const rowWord = dirtyRowCount === 1 ? 'row' : 'rows';
  const commitDisabled = committing || Boolean(disabledReason);
  const commitTitle = disabledReason ?? 'Commit pending edits';

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="sql-grid-pending-bar"
      className="border-b border-amber-500/35 bg-amber-950/30 text-amber-100"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/15 text-amber-300">
            <Pencil className="h-3 w-3" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
          </span>
          <span className="font-medium text-amber-100">
            <span className="font-mono font-semibold tabular-nums">{pendingCount}</span>{' '}
            pending {editWord} across{' '}
            <span className="font-mono font-semibold tabular-nums">{dirtyRowCount}</span>{' '}
            {rowWord}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="sql-grid-pending-preview"
            aria-expanded={showPreview}
            aria-controls="sql-grid-pending-sql-panel"
            onClick={() => setShowPreview((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-950/50 px-2 py-1 text-[11px] font-medium text-amber-200 transition-colors hover:border-amber-400/60 hover:bg-amber-900/50 accent-focus"
          >
            <Code2 className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            <span>Preview SQL</span>
            {showPreview ? (
              <ChevronUp className="h-3 w-3" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3 w-3" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            data-testid="sql-grid-pending-discard"
            disabled={committing}
            onClick={onDiscardAll}
            title="Discard all pending edits"
            className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/70 px-2 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 accent-focus"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            <span>Discard all</span>
          </button>

          <button
            type="button"
            data-testid="sql-grid-pending-commit"
            disabled={commitDisabled}
            aria-busy={committing || undefined}
            title={commitTitle}
            onClick={onCommit}
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-semibold on-accent-fg transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 accent-focus"
          >
            {committing ? (
              <Loader2
                className="h-3.5 w-3.5 animate-spin"
                strokeWidth={SQL_ICON_STROKE}
                aria-hidden="true"
              />
            ) : (
              <Check className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            )}
            <span>Commit ({pendingCount})</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="sql-grid-pending-error"
          className="flex items-start gap-2 border-t border-rose-500/35 bg-rose-950/40 px-3 py-1.5 text-[11px] text-rose-200"
        >
          <AlertCircle
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400"
            strokeWidth={SQL_ICON_STROKE}
            aria-hidden="true"
          />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      {showPreview && (
        <div
          id="sql-grid-pending-sql-panel"
          data-testid="sql-grid-pending-sql"
          className="max-h-44 overflow-auto border-t border-amber-500/25 bg-slate-950/90 px-3 py-2"
        >
          {previewSqlStatements.length > 0 ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-200">
              {previewText}
            </pre>
          ) : (
            <p className="text-[11px] italic text-slate-400">
              No SQL statements generated for the current edits.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
