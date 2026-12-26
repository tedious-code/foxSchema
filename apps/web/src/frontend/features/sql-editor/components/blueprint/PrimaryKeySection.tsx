/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which columns form the primary key, and in what order.
 */
import React from 'react';
import { ArrowDown, ArrowUp, KeyRound } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { ColumnDrafts } from './useColumnDrafts';

export function PrimaryKeySection({ columns }: { columns: ColumnDrafts }): React.ReactElement {
  const { pkDirty, activeColumns, draftPk, togglePkColumn, movePk } = columns;
  return (
    <section>
      <h3 className="text-xs font-bold text-amber-300/90 uppercase tracking-wider mb-2.5 flex items-center gap-2">
        <KeyRound className="w-3.5 h-3.5 text-amber-400" strokeWidth={SQL_ICON_STROKE} />
        Primary key
        {pkDirty && (
          <span className="text-[10px] font-bold text-amber-300 normal-case">changed</span>
        )}
      </h3>
      <div className="bg-amber-950/20 border border-amber-400/25 rounded-xl p-3 space-y-2">
        <p className="text-[11px] text-amber-100/50">
          Check columns to build a single or composite key. Order matters — use arrows to
          reorder.
        </p>
        {activeColumns.length === 0 ? (
          <p className="text-[12px] text-slate-500">Add columns first</p>
        ) : (
          <ul className="space-y-1">
            {activeColumns.map((col) => {
              const on = draftPk.includes(col.name);
              const pkIndex = draftPk.indexOf(col.name);
              return (
                <li
                  key={col.name}
                  className="flex items-center gap-2 text-[12.5px] font-mono"
                >
                  <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                    <input data-testid={`blueprint-pk-column-${col.name}`}
                      type="checkbox"
                      checked={on}
                      onChange={() => togglePkColumn(col.name)}
                      className="w-3.5 h-3.5 accent-amber-500"
                    />
                    <span className="text-slate-200 truncate">{col.name}</span>
                    <span className="text-slate-500 truncate">{col.type}</span>
                  </label>
                  {on && (
                    <span className="flex items-center gap-0.5 shrink-0">
                      <span className="text-[10px] text-amber-400/80 font-bold w-4 text-center">
                        {pkIndex + 1}
                      </span>
                      <button data-testid={`blueprint-pk-column-up-${col.name}`}
                        type="button"
                        title="Move up in key"
                        disabled={pkIndex <= 0}
                        onClick={() => movePk(col.name, -1)}
                        className="p-1 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                      >
                        <ArrowUp className="w-3 h-3" strokeWidth={SQL_ICON_STROKE} />
                      </button>
                      <button data-testid={`blueprint-pk-column-down-${col.name}`}
                        type="button"
                        title="Move down in key"
                        disabled={pkIndex >= draftPk.length - 1}
                        onClick={() => movePk(col.name, 1)}
                        className="p-1 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                      >
                        <ArrowDown className="w-3 h-3" strokeWidth={SQL_ICON_STROKE} />
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {draftPk.length > 0 && (
          <p className="text-[12px] font-mono text-amber-200/90 pt-1 border-t border-amber-400/20">
            PRIMARY KEY ({draftPk.join(', ')})
          </p>
        )}
      </div>
    </section>
  );
}
