/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The blueprint's foreign keys: live, marked for dropping, and pending.
 */
import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { ForeignKeyInfo, TableSchema } from '@/shared/lib/types';
import type { BlueprintColumn } from '../../lib/tableBlueprintDrafts';
import { ForeignKeyForm } from './ForeignKeyForm';
import type { BlueprintMode } from './useColumnDrafts';
import type { ForeignKeyDrafts } from './useForeignKeyDrafts';

interface Props {
  mode: BlueprintMode;
  dialect: string;
  tableName: string;
  liveTable: TableSchema | null;
  foreignKeys: ForeignKeyDrafts;
  activeColumns: BlueprintColumn[];
  onAddForeignKey: () => void;
}

export function ForeignKeysSection({
  mode,
  dialect,
  tableName,
  liveTable,
  foreignKeys,
  activeColumns,
  onAddForeignKey,
}: Props): React.ReactElement {
  const { pending, droppedNames, adding, support, drop, undoDrop, removePending } = foreignKeys;
  const existing = (liveTable?.foreignKeys ?? []).filter((fk) => !droppedNames.has(fk.name));
  return (
    <section>
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <h3 className="text-xs font-bold text-violet-300/90 uppercase tracking-wider flex items-center gap-2">
          <span className="w-1.5 h-1.5 bg-violet-400 rounded-full shadow-[0_0_8px_rgba(167,139,250,0.6)]" />
          Foreign keys
          <span className="text-violet-400/50 font-mono normal-case">
            ({existing.length + pending.length})
          </span>
        </h3>
        {!adding && (support.alterAdd || support.createInline) && (
          <button data-testid="blueprint-add-fk"
            type="button"
            onClick={onAddForeignKey}
            className="flex items-center gap-1 text-[11px] font-bold text-violet-200 hover:text-violet-100 px-2.5 py-1 rounded-lg border border-violet-400/35 bg-violet-500/15"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} /> Add foreign key
          </button>
        )}
      </div>
      <div className="bg-violet-950/20 border border-violet-400/25 rounded-xl overflow-hidden">
        {existing.length === 0 && droppedNames.size === 0 && pending.length === 0 && !adding ? (
          <p className="px-3 py-3 text-[12px] text-slate-500">
            {support.createInline || support.alterAdd
              ? 'No foreign keys — link one or more columns to another table’s key.'
              : support.hint}
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {existing.map((fk: ForeignKeyInfo) => (
              <li
                key={fk.name}
                className="px-3 py-2.5 text-[12.5px] flex items-start gap-2"
              >
                <div className="min-w-0 flex-1">
                  <span className="font-mono font-semibold text-slate-200">{fk.name}</span>
                  <span className="text-slate-500 mx-1.5">·</span>
                  <span className="font-mono text-slate-400">
                    ({fk.columns.join(', ')}) → {fk.referencedTable}(
                    {(fk.referencedColumns ?? []).join(', ')})
                  </span>
                </div>
                {mode === 'edit' && (
                  <button data-testid={`blueprint-fk-drop-${fk.name}`}
                    type="button"
                    title="Drop foreign key"
                    onClick={() => drop(fk.name)}
                    className="p-1 text-slate-500 hover:text-rose-400 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                  </button>
                )}
              </li>
            ))}
            {[...droppedNames].map((n) => (
              <li
                key={`drop-fk-${n}`}
                className="px-3 py-2 text-[12px] text-rose-300/90 flex items-center gap-2 bg-rose-950/20"
              >
                <span className="line-through font-mono">{n}</span>
                <span className="text-[10px] font-bold uppercase">drop</span>
                <button data-testid={`blueprint-fk-undo-drop-${n}`}
                  type="button"
                  className="ml-auto text-[10px] font-bold text-slate-300"
                  onClick={() => undoDrop(n)}
                >
                  Undo
                </button>
              </li>
            ))}
            {pending.map((fk, i) => (
              <li
                key={`pending-fk-${fk.name}-${i}`}
                className="px-3 py-2.5 text-[12.5px] flex items-start gap-2 bg-emerald-950/15"
              >
                <div className="min-w-0 flex-1">
                  <span className="text-[9px] font-bold uppercase text-emerald-400 mr-1.5">
                    new
                  </span>
                  <span className="font-mono font-semibold text-slate-200">{fk.name}</span>
                  <span className="text-slate-500 mx-1.5">·</span>
                  <span className="font-mono text-slate-400">
                    ({fk.columns.join(', ')}) → {fk.referencedTable}(
                    {(fk.referencedColumns ?? []).join(', ')})
                  </span>
                </div>
                <button data-testid={`blueprint-pending-fk-remove-${fk.name}`}
                  type="button"
                  title="Remove"
                  onClick={() => removePending(i)}
                  className="p-1 text-slate-500 hover:text-rose-400 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {adding && (
          <ForeignKeyForm
            dialect={dialect}
            tableName={tableName}
            foreignKeys={foreignKeys}
            activeColumns={activeColumns}
          />
        )}
      </div>
    </section>
  );
}
