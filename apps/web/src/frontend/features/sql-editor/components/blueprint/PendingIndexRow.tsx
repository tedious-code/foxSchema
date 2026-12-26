/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * An index this session will create, or create in place of a live one.
 */
import React from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { BlueprintIndexDraft } from '../../lib/tableBlueprintSql';
import type { BlueprintColumn } from '../../lib/tableBlueprintDrafts';
import { IndexColumnsLine } from './IndexColumnsLine';
import { IndexForm } from './IndexForm';
import type { IndexDrafts } from './useIndexDrafts';

interface Props {
  idx: BlueprintIndexDraft;
  /** Position among the pending indexes. */
  i: number;
  indexes: IndexDrafts;
  activeColumns: BlueprintColumn[];
}

export function PendingIndexRow({ idx, i, indexes, activeColumns }: Props): React.ReactElement {
  const { editingPending, expandedCols, toggleExpanded, openEditPending, removePending } = indexes;
  return (
    <li
      className={`px-3 py-2.5 text-[12.5px] ${
        editingPending === i
          ? 'bg-sky-500/10 ring-1 ring-inset ring-sky-400/35'
          : 'bg-emerald-950/15'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <div className="min-w-0 flex-1">
          <span className="text-[9px] font-bold uppercase text-emerald-400 mr-1.5">
            {idx.replaces ? 'replace' : 'new'}
          </span>
          <span className="font-mono font-semibold text-slate-200">
            {idx.name}
          </span>
          <span className="text-slate-500 mx-1.5">·</span>
          <span className="text-[10px] font-bold uppercase tracking-wide text-sky-300/80">
            {idx.unique ? 'unique' : 'duplicates ok'}
          </span>
          <span className="ml-1.5 text-[10px] text-slate-500 tabular-nums">
            {idx.columns.length} col{idx.columns.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button data-testid={`blueprint-pending-index-edit-${idx.name}`}
            type="button"
            title="Edit"
            onClick={() => openEditPending(i)}
            className="p-1 text-slate-500 hover:text-sky-300"
          >
            <Pencil className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
          </button>
          <button data-testid={`blueprint-pending-index-remove-${idx.name}`}
            type="button"
            title="Remove"
            onClick={() => removePending(i)}
            className="p-1 text-slate-500 hover:text-rose-400"
          >
            <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
          </button>
        </div>
      </div>
      <IndexColumnsLine
        columns={idx.columns}
        orders={idx.orders}
        filter={idx.filter}
        expanded={!!expandedCols[`pending:${i}:${idx.name}`]}
        testId={`blueprint-pending-index-cols-${i}`}
        onToggle={() => toggleExpanded(`pending:${i}:${idx.name}`)}
      />
      {editingPending === i && <IndexForm indexes={indexes} activeColumns={activeColumns} />}
    </li>
  );
}
