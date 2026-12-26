/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A live index: its flags, how fragmented it is, and its column list.
 */
import React from 'react';
import { Pencil, Trash2, Wrench } from 'lucide-react';
import { matchIndexFragmentationRow } from '@/shared/api/schemaApi';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { IndexInfo } from '@/shared/lib/types';
import { buildIndexDefragSql, fragmentationSeverity } from '@foxschema/ui-shared';
import type { BlueprintColumn } from '../../lib/tableBlueprintDrafts';
import { IndexColumnsLine } from './IndexColumnsLine';
import { IndexForm } from './IndexForm';
import type { BlueprintMode } from './useColumnDrafts';
import type { IndexDrafts } from './useIndexDrafts';
import type { IndexFragmentation } from './useIndexFragmentation';

function fragBadgeClass(severity: ReturnType<typeof fragmentationSeverity>): string {
  if (severity === 'ok') return 'text-emerald-300/90 border-emerald-500/40 bg-emerald-950/40';
  if (severity === 'warn') return 'text-amber-200 border-amber-500/40 bg-amber-950/40';
  if (severity === 'critical') return 'text-rose-200 border-rose-500/45 bg-rose-950/45';
  return 'text-slate-400 border-slate-600/50 bg-slate-900/50';
}

function formatFragPct(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return 'n/a';
  return `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
}

interface Props {
  idx: IndexInfo;
  mode: BlueprintMode;
  dialect: string;
  tableName: string;
  connectionSchema: string;
  indexes: IndexDrafts;
  fragmentation: IndexFragmentation;
  activeColumns: BlueprintColumn[];
  onInsertDefrag: (statements: string[]) => void;
}

export function ExistingIndexRow({
  idx,
  mode,
  dialect,
  tableName,
  connectionSchema,
  indexes,
  fragmentation,
  activeColumns,
  onInsertDefrag,
}: Props): React.ReactElement {
  const {
    support,
    expandedCols,
    toggleExpanded,
    replacingExisting,
    editingPending,
    adding,
    openEditExisting,
    drop,
  } = indexes;
  const frag =
    fragmentation.rows[idx.name] ??
    fragmentation.rows[idx.name.toLowerCase()] ??
    matchIndexFragmentationRow(idx.name, Object.values(fragmentation.rows)) ??
    undefined;
  const severity = fragmentationSeverity(frag?.fragmentationPercent);
  const defragSql =
    fragmentation.defrag[idx.name] ??
    fragmentation.defrag[idx.name.toLowerCase()] ??
    buildIndexDefragSql({
      dialect,
      schema: connectionSchema,
      table: tableName,
      indexName: idx.name,
      fragmentationPercent: frag?.fragmentationPercent,
    });
  const needsDefrag = severity === 'warn' || severity === 'critical';
  const colsOpen = !!expandedCols[idx.name];
  const editingThis = replacingExisting === idx.name && editingPending === null && !adding;
  return (
    <li
      className={`px-3 py-2.5 text-[12.5px] ${
        editingThis
          ? 'bg-sky-500/10 ring-1 ring-inset ring-sky-400/35'
          : ''
      }`}
      data-testid={`blueprint-index-row-${idx.name}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <div className="min-w-0 flex-1">
          <span className="font-mono font-semibold text-slate-200 truncate inline-block max-w-full align-bottom">
            {idx.name}
          </span>
          <span className="text-slate-500 mx-1.5">·</span>
          <span className="text-[10px] font-bold uppercase tracking-wide text-sky-300/80">
            {idx.unique ? 'unique' : 'duplicates ok'}
          </span>
          {idx.constraint ? (
            <span className="ml-1.5 text-[10px] font-bold uppercase text-amber-300/80">
              constraint
            </span>
          ) : null}
          <span className="ml-1.5 text-[10px] text-slate-500 tabular-nums">
            {idx.columns.length} col{idx.columns.length === 1 ? '' : 's'}
          </span>
        </div>
        {mode === 'edit' && (
          <>
            <div
              data-testid={`blueprint-index-frag-${idx.name}`}
              title={
                frag?.pageCount != null
                  ? `Fragmentation · ${fragmentation.support.hint} · ${frag.pageCount} pages`
                  : `Fragmentation · ${fragmentation.support.hint}`
              }
              className={`w-14 shrink-0 text-center rounded-md border px-1.5 py-1 text-[12px] font-bold tabular-nums leading-none ${fragBadgeClass(severity)}`}
            >
              {fragmentation.status === 'loading' && !frag
                ? '…'
                : formatFragPct(frag?.fragmentationPercent)}
            </div>
            {defragSql.length > 0 ? (
              <button
                type="button"
                title={defragSql.join('\n')}
                data-testid={`blueprint-index-defrag-${idx.name}`}
                onClick={() => onInsertDefrag(defragSql)}
                className={`inline-flex items-center gap-1 shrink-0 rounded-md border px-2 py-1 text-[11px] font-bold ${
                  needsDefrag
                    ? 'border-amber-400/50 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                    : 'border-slate-600/60 bg-slate-900/50 text-slate-300 hover:text-white hover:border-slate-500'
                }`}
              >
                <Wrench className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                Defrag
              </button>
            ) : null}
            <div className="flex items-center gap-0.5 shrink-0">
              {support.create && (
                <button data-testid={`blueprint-index-edit-${idx.name}`}
                  type="button"
                  title="Edit index"
                  onClick={() => openEditExisting(idx)}
                  className="p-1 text-slate-500 hover:text-sky-300"
                >
                  <Pencil className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                </button>
              )}
              {support.drop && (
                <button data-testid={`blueprint-index-drop-${idx.name}`}
                  type="button"
                  title="Drop index"
                  onClick={() => drop(idx.name)}
                  className="p-1 text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                </button>
              )}
            </div>
          </>
        )}
        {mode !== 'edit' && support.create && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button data-testid={`blueprint-index-edit-${idx.name}`}
              type="button"
              title="Edit index"
              onClick={() => openEditExisting(idx)}
              className="p-1 text-slate-500 hover:text-sky-300"
            >
              <Pencil className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
            </button>
          </div>
        )}
      </div>
      <IndexColumnsLine
        columns={idx.columns}
        filter={idx.filter}
        expanded={colsOpen}
        testId={`blueprint-index-cols-${idx.name}`}
        onToggle={() => toggleExpanded(idx.name)}
      />
      {editingThis && <IndexForm indexes={indexes} activeColumns={activeColumns} />}
    </li>
  );
}
