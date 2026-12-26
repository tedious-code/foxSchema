/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The blueprint's indexes: live, marked for dropping, and pending.
 */
import React from 'react';
import { Loader2, Plus, RefreshCw } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { IndexInfo, TableSchema } from '@/shared/lib/types';
import type { BlueprintColumn } from '../../lib/tableBlueprintDrafts';
import { ExistingIndexRow } from './ExistingIndexRow';
import { IndexForm } from './IndexForm';
import { IndexFragmentationPanel } from './IndexFragmentationPanel';
import { PendingIndexRow } from './PendingIndexRow';
import type { BlueprintMode } from './useColumnDrafts';
import type { IndexDrafts } from './useIndexDrafts';
import type { IndexFragmentation } from './useIndexFragmentation';

interface Props {
  mode: BlueprintMode;
  dialect: string;
  tableName: string;
  connectionSchema: string;
  liveTable: TableSchema | null;
  indexes: IndexDrafts;
  fragmentation: IndexFragmentation;
  activeColumns: BlueprintColumn[];
  onAddIndex: () => void;
  onInsertDefrag: (statements: string[]) => void;
}

export function IndexesSection({
  mode,
  dialect,
  tableName,
  connectionSchema,
  liveTable,
  indexes,
  fragmentation,
  activeColumns,
  onAddIndex,
  onInsertDefrag,
}: Props): React.ReactElement {
  const { pending, droppedNames, adding, formOpen, support, undoDrop } = indexes;
  const existing = (liveTable?.indices ?? []).filter((idx) => !droppedNames.has(idx.name));
  return (
    <section data-testid="table-blueprint-indexes">
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="min-w-0">
          <h3 className="text-xs font-bold text-sky-300/90 uppercase tracking-wider flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-sky-400 rounded-full shadow-[0_0_8px_rgba(56,189,248,0.55)]" />
            Indexes
            <span className="text-sky-400/50 font-mono normal-case">
              ({existing.length + pending.length})
            </span>
          </h3>
          {mode === 'edit' && existing.length > 0 && (
            <p
              className="mt-1 text-[11px] text-slate-500"
              data-testid="blueprint-frag-legend"
              title={fragmentation.support.hint}
            >
              % = fragmentation · Defragment inserts rebuild/reorg SQL
              {fragmentation.status === 'loading'
                ? ' · loading…'
                : fragmentation.probeMode
                  ? ` · ${fragmentation.probeMode}${fragmentation.source === 'custom' ? ' (custom)' : ''}`
                  : ''}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
          {mode === 'edit' && existing.length > 0 && (
            <button
              type="button"
              data-testid="blueprint-refresh-frag"
              title="Refresh index fragmentation"
              onClick={() => void fragmentation.load()}
              disabled={fragmentation.status === 'loading'}
              className="flex items-center gap-1 text-[11px] font-bold text-slate-200 hover:text-white px-2.5 py-1 rounded-lg border border-amber-400/40 bg-amber-500/15 disabled:opacity-50"
            >
              {fragmentation.status === 'loading' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={SQL_ICON_STROKE} />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
              )}
              Refresh %
            </button>
          )}
          {!formOpen && support.create && (
            <button
              type="button"
              data-testid="blueprint-add-index"
              onClick={onAddIndex}
              className="flex items-center gap-1 text-[11px] font-bold text-sky-200 hover:text-sky-100 px-2.5 py-1 rounded-lg border border-sky-400/35 bg-sky-500/15"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} /> Add index
            </button>
          )}
        </div>
      </div>
      {mode === 'edit' && (fragmentation.error || fragmentation.warning || fragmentation.showCustom) && (
        <IndexFragmentationPanel fragmentation={fragmentation} />
      )}
    <div className="bg-sky-950/20 border border-sky-400/25 rounded-xl">
      {existing.length === 0 &&
      droppedNames.size === 0 &&
      pending.length === 0 &&
      !formOpen ? (
        <p className="px-3 py-3 text-[12px] text-slate-500">
          {support.create
            ? support.filter
              ? 'No indexes — add UNIQUE or non-unique, ASC/DESC, and optional WHERE filter.'
              : 'No indexes — add UNIQUE (reject duplicates) or non-unique (accept duplicates), with ASC/DESC per column.'
            : support.hint}
        </p>
      ) : (
        <ul className="divide-y divide-slate-800/80">
          {mode === 'edit' && existing.length > 0 && (
            <li className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500 flex items-center gap-2 bg-slate-900/95 sticky top-0 z-[1] border-b border-slate-800/80">
              <span className="min-w-0 flex-1">Index</span>
              <span className="w-14 text-center shrink-0">%</span>
              <span className="w-16 text-center shrink-0">Defrag</span>
              <span className="w-14 shrink-0" />
            </li>
          )}
            {existing.map((idx: IndexInfo) => (
              <ExistingIndexRow
                key={idx.name}
                idx={idx}
                mode={mode}
                dialect={dialect}
                tableName={tableName}
                connectionSchema={connectionSchema}
                indexes={indexes}
                fragmentation={fragmentation}
                activeColumns={activeColumns}
                onInsertDefrag={onInsertDefrag}
              />
            ))}
            {[...droppedNames].map((n) => (
              <li
                key={`drop-idx-${n}`}
                className="px-3 py-2 text-[12px] text-rose-300/90 flex items-center gap-2 bg-rose-950/20"
              >
                <span className="line-through font-mono">{n}</span>
                <span className="text-[10px] font-bold uppercase">drop</span>
                <button data-testid={`blueprint-index-undo-drop-${n}`}
                  type="button"
                  className="ml-auto text-[10px] font-bold text-slate-300"
                  onClick={() => undoDrop(n)}
                >
                  Undo
                </button>
              </li>
            ))}
            {pending.map((idx, i) => (
              <PendingIndexRow
                key={`pending-idx-${idx.name}-${i}`}
                idx={idx}
                i={i}
                indexes={indexes}
                activeColumns={activeColumns}
              />
            ))}
            {adding && (
              <li className="px-3 py-2.5 bg-sky-500/10 ring-1 ring-inset ring-sky-400/35">
                <IndexForm indexes={indexes} activeColumns={activeColumns} />
              </li>
            )}
          </ul>
        )}
      </div>
    </section>
  );
}
