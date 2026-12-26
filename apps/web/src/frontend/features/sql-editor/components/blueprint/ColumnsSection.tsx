/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The blueprint's column list and the add-column form.
 */
import React from 'react';
import { Columns3, Plus } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import { ColumnForm } from './ColumnForm';
import { ColumnRow } from './ColumnRow';
import type { BlueprintMode, ColumnDrafts } from './useColumnDrafts';

interface Props {
  mode: BlueprintMode;
  dialect: string;
  columns: ColumnDrafts;
}

export function ColumnsSection({ mode, dialect, columns }: Props): React.ReactElement {
  const { draft, adding, addForm, setAddForm, saveAdd, startAdd, cancelAdd } = columns;
  return (
    <section>
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <h3 className="text-xs font-bold text-sky-300/90 uppercase tracking-wider flex items-center gap-2">
          <Columns3 className="w-3.5 h-3.5 text-sky-400" strokeWidth={SQL_ICON_STROKE} />
          Columns
          <span className="text-sky-500/60 font-mono normal-case">({draft.length})</span>
        </h3>
        {!adding && (
          <button data-testid="blueprint-add-column"
            type="button"
            onClick={startAdd}
            className="flex items-center gap-1 text-[11px] font-bold text-emerald-300 hover:text-emerald-200 px-2.5 py-1 rounded-lg border border-emerald-400/35 bg-emerald-500/15"
          >
            <Plus className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} /> Add column
          </button>
        )}
      </div>

      <div className="bg-sky-950/25 border border-sky-400/20 rounded-xl overflow-hidden divide-y divide-sky-400/10 shadow-inner">
        {draft.map((col) => (
          <ColumnRow key={col.name} col={col} mode={mode} dialect={dialect} columns={columns} />
        ))}
        {draft.length === 0 && (
          <p className="px-3 py-4 text-[12px] text-slate-500">No columns</p>
        )}
        {adding && (
          <div className="px-3 py-2 bg-emerald-950/20">
            <ColumnForm
              value={addForm}
              onChange={setAddForm}
              onSave={saveAdd}
              onCancel={cancelAdd}
              nameLocked={false}
              dialect={dialect}
            />
          </div>
        )}
      </div>
    </section>
  );
}
