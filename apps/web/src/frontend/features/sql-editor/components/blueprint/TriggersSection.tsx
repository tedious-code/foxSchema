/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The blueprint's triggers: live, marked for dropping, and pending.
 */
import React from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { TableSchema, TriggerInfo } from '@/shared/lib/types';
import { TriggerForm } from './TriggerForm';
import type { BlueprintMode } from './useColumnDrafts';
import type { TriggerDrafts } from './useTriggerDrafts';

interface Props {
  mode: BlueprintMode;
  liveTable: TableSchema | null;
  triggers: TriggerDrafts;
  onAddTrigger: () => void;
}

export function TriggersSection({
  mode,
  liveTable,
  triggers,
  onAddTrigger,
}: Props): React.ReactElement {
  const { pending, droppedNames, adding, expanded, setOpen, drop, undoDrop, removePending } =
    triggers;
  const existing = (liveTable?.triggers ?? []).filter((trg) => !droppedNames.has(trg.name));
  return (
    <section>
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <h3 className="text-xs font-bold text-orange-300/90 uppercase tracking-wider flex items-center gap-2">
          <span className="w-1.5 h-1.5 bg-orange-400 rounded-full shadow-[0_0_8px_rgba(251,146,60,0.55)]" />
          Triggers
          <span className="text-orange-400/50 font-mono normal-case">
            ({existing.length + pending.length})
          </span>
        </h3>
        {!adding && (
          <button data-testid="blueprint-add-trigger"
            type="button"
            onClick={onAddTrigger}
            className="flex items-center gap-1 text-[11px] font-bold text-orange-200 hover:text-orange-100 px-2.5 py-1 rounded-lg border border-orange-400/35 bg-orange-500/15"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} /> Create trigger
          </button>
        )}
      </div>
      <div className="bg-orange-950/15 border border-orange-400/25 rounded-xl overflow-hidden">
        {existing.length === 0 &&
        droppedNames.size === 0 &&
        pending.length === 0 &&
        !adding ? (
          <p className="px-3 py-3 text-[12px] text-slate-500">
            No triggers — run logic before/after INSERT, UPDATE, or DELETE.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {existing.map((trg: TriggerInfo) => {
              const open = !!expanded[trg.name];
              return (
                <li key={trg.name}>
                  <div className="flex items-center gap-1">
                    <button data-testid={`blueprint-trigger-expand-${trg.name}`}
                      type="button"
                      onClick={() => setOpen(trg.name, !open)}
                      className="flex-1 flex items-center gap-2 px-3 py-2.5 text-left hover:bg-slate-900/40 min-w-0"
                    >
                      {open ? (
                        <ChevronDown
                          className="w-3.5 h-3.5 text-slate-500 shrink-0"
                          strokeWidth={SQL_ICON_STROKE}
                        />
                      ) : (
                        <ChevronRight
                          className="w-3.5 h-3.5 text-slate-500 shrink-0"
                          strokeWidth={SQL_ICON_STROKE}
                        />
                      )}
                      <span className="font-mono font-semibold text-[12.5px] text-slate-200 truncate">
                        {trg.name}
                      </span>
                      <span className="text-[11px] text-slate-500 ml-auto shrink-0">
                        {[trg.timing, trg.event].filter(Boolean).join(' ') || '—'}
                      </span>
                    </button>
                    {mode === 'edit' && (
                      <button data-testid={`blueprint-trigger-drop-${trg.name}`}
                        type="button"
                        title="Drop trigger"
                        onClick={() => drop(trg.name)}
                        className="p-1.5 mr-2 text-slate-500 hover:text-rose-400 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                      </button>
                    )}
                  </div>
                  {open && (
                    <pre className="px-3 pb-3 text-[11px] font-mono text-slate-400 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                      {trg.definition?.trim() || '(no definition)'}
                    </pre>
                  )}
                </li>
              );
            })}
            {[...droppedNames].map((n) => (
              <li
                key={`drop-trg-${n}`}
                className="px-3 py-2 text-[12px] text-rose-300/90 flex items-center gap-2 bg-rose-950/20"
              >
                <span className="line-through font-mono">{n}</span>
                <span className="text-[10px] font-bold uppercase">drop</span>
                <button data-testid={`blueprint-trigger-undo-drop-${n}`}
                  type="button"
                  className="ml-auto text-[10px] font-bold text-slate-300"
                  onClick={() => undoDrop(n)}
                >
                  Undo
                </button>
              </li>
            ))}
            {pending.map((trg, i) => (
              <li
                key={`pending-trg-${trg.name}-${i}`}
                className="px-3 py-2.5 text-[12.5px] flex items-start gap-2 bg-emerald-950/15"
              >
                <div className="min-w-0 flex-1">
                  <span className="text-[9px] font-bold uppercase text-emerald-400 mr-1.5">
                    new
                  </span>
                  <span className="font-mono font-semibold text-slate-200">{trg.name}</span>
                  <span className="text-slate-500 ml-1.5 text-[11px]">
                    {trg.timing} {trg.event}
                  </span>
                </div>
                <button data-testid={`blueprint-pending-trigger-remove-${trg.name}`}
                  type="button"
                  onClick={() => removePending(i)}
                  className="p-1 text-slate-500 hover:text-rose-400 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {adding && <TriggerForm triggers={triggers} />}
      </div>
    </section>
  );
}
