/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The last error, the pending SQL, and what can be done with it.
 */
import React from 'react';
import { Loader2, Play } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { BlueprintApply } from './useBlueprintApply';
import type { BlueprintMode } from './useColumnDrafts';

interface Props {
  mode: BlueprintMode;
  error: string | null;
  statements: string[];
  hasOps: boolean;
  apply: BlueprintApply;
  onClose: () => void;
}

export function BlueprintFooter({
  mode,
  error,
  statements,
  hasOps,
  apply,
  onClose,
}: Props): React.ReactElement {
  return (
    <div className="shrink-0 border-t border-cyan-400/20 bg-gradient-to-r from-sky-500/10 via-slate-800/80 to-violet-500/10 px-5 py-3 space-y-2.5">
      {error && (
        <p
          className="text-[12px] text-rose-300 font-medium break-words"
          data-testid="blueprint-error"
        >
          {error}
        </p>
      )}
      <div className="bg-cyan-950/30 border border-cyan-400/25 rounded-xl px-3 py-2 max-h-28 overflow-y-auto">
        {hasOps ? (
          <pre className="text-[11px] font-mono text-cyan-100/90 whitespace-pre-wrap break-words">
            {statements.join('\n')}
          </pre>
        ) : (
          <p className="text-[11px] text-slate-500">
            {mode === 'create'
              ? 'Enter a table name and at least one column'
              : 'No pending changes'}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        {mode === 'edit' && (
          <button
            type="button"
            onClick={apply.onDropTableClick}
            data-testid="blueprint-drop-table"
            className="px-3 py-1.5 text-[12px] font-bold rounded-md border border-rose-500/40 text-rose-300 bg-rose-950/40 hover:bg-rose-950/70 mr-auto"
          >
            Drop table
          </button>
        )}
        <button data-testid="blueprint-footer-close"
          type="button"
          onClick={onClose}
          className="px-3 py-1.5 text-[12px] font-semibold text-slate-400 hover:text-slate-200 rounded-md ml-auto"
        >
          Close
        </button>
        <button
          type="button"
          disabled={!hasOps}
          onClick={apply.insertSql}
          data-testid="blueprint-insert-sql"
          className="px-3 py-1.5 text-[12px] font-bold rounded-md border border-sky-500/35 text-sky-300 bg-sky-950/40 hover:bg-sky-950/70 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Insert SQL
        </button>
        <button
          type="button"
          disabled={!hasOps || apply.applying}
          onClick={apply.onApplyClick}
          data-testid="blueprint-apply"
          className="px-3 py-1.5 text-[12px] font-bold rounded-md border border-emerald-500/40 text-emerald-300 bg-emerald-950/50 hover:bg-emerald-950/80 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5"
        >
          {apply.applying ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={SQL_ICON_STROKE} />
          ) : (
            <Play className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
          )}
          Apply
        </button>
      </div>
    </div>
  );
}
