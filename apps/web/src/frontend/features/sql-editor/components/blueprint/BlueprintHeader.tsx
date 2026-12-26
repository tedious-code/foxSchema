/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The table's name (typed, when creating), the toast, and Close.
 */
import React from 'react';
import { Check, X } from 'lucide-react';
import { TYPE_META } from '@/features/schema-diff';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { TableSchema } from '@/shared/lib/types';
import type { BlueprintMode } from './useColumnDrafts';

interface Props {
  mode: BlueprintMode;
  dialect: string;
  liveTable: TableSchema | null;
  createName: string;
  onCreateNameChange: (name: string) => void;
  toast: string | null;
  onClose: () => void;
}

export function BlueprintHeader({
  mode,
  dialect,
  liveTable,
  createName,
  onCreateNameChange,
  toast,
  onClose,
}: Props): React.ReactElement {
  return (
    <div className="px-5 py-3.5 border-b border-cyan-400/20 bg-gradient-to-r from-sky-500/15 via-cyan-500/10 to-violet-500/15 flex items-center gap-2.5 shrink-0">
      <span className="shrink-0 p-1.5 rounded-lg bg-cyan-400/15 ring-1 ring-cyan-400/30">
        {TYPE_META.TABLE.icon}
      </span>
      <div className="min-w-0 flex-1">
        {mode === 'create' ? (
          <input
            value={createName}
            onChange={(e) => onCreateNameChange(e.target.value)}
            placeholder="new_table_name"
            data-testid="blueprint-table-name"
            className="w-full bg-transparent border-b border-cyan-400/35 accent-focus outline-none text-slate-50 font-bold text-base font-mono py-0.5"
          />
        ) : (
          <h2 className="text-slate-50 font-bold text-base font-mono truncate">
            {liveTable?.name}
          </h2>
        )}
        <p className="text-[11px] text-cyan-200/70 font-semibold uppercase tracking-wide">
          {mode === 'create' ? 'Create table' : 'Table blueprint'} · {dialect}
        </p>
      </div>
      {toast && (
        <span className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1 shrink-0">
          <Check className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} /> {toast}
        </span>
      )}
      <button
        type="button"
        title="Close"
        data-testid="blueprint-close"
        onClick={onClose}
        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/10 transition"
      >
        <X className="w-4 h-4" strokeWidth={SQL_ICON_STROKE} />
      </button>
    </div>
  );
}
