/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One column in the blueprint: its summary line, or its form while edited.
 */
import React from 'react';
import { KeyRound, Pencil, Trash2 } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import {
  classifyColumnType,
  columnTypeKindClasses,
  dialectIdentitySupport,
  isIntegerAutoIncrementType,
} from '../../lib/tableBlueprintSql';
import { resolveDialectIdentityPreview, type BlueprintColumn } from '../../lib/tableBlueprintDrafts';
import { ColumnForm } from './ColumnForm';
import type { BlueprintMode, ColumnDrafts } from './useColumnDrafts';

interface Props {
  col: BlueprintColumn;
  mode: BlueprintMode;
  dialect: string;
  columns: ColumnDrafts;
}

export function ColumnRow({ col, mode, dialect, columns }: Props): React.ReactElement {
  const {
    dropped,
    editingName,
    editForm,
    setEditForm,
    draftPk,
    isNewColumn,
    saveEdit,
    cancelEdit,
    toggleAutoIncrement,
    undoDrop,
    startEdit,
    markDrop,
  } = columns;
  const identityUi = dialectIdentitySupport(dialect);
  const isDropped = dropped.has(col.name);
  const isEditing = editingName === col.name;
  const isNew = isNewColumn(col.name);
  const inPk = draftPk.includes(col.name);
  const kind = classifyColumnType(col.type);
  const kindUi = columnTypeKindClasses(kind);
  const showAutoInc = isIntegerAutoIncrementType(col.type);
  return (
    <div
      className={`px-3 py-2 border-l-4 ${kindUi.bar} ${
        isDropped ? 'opacity-50 bg-rose-950/20' : ''
      } ${isNew ? 'bg-emerald-950/10' : ''}`}
    >
      {isEditing && editForm ? (
        <ColumnForm
          value={editForm}
          onChange={setEditForm}
          onSave={saveEdit}
          onCancel={cancelEdit}
          nameLocked={!isNew && mode === 'edit'}
          dialect={dialect}
        />
      ) : (
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span
            className={`font-mono font-semibold text-[13px] truncate ${
              isDropped ? 'line-through text-rose-300' : 'text-slate-200'
            }`}
          >
            {col.name}
          </span>
          {inPk && (
            <KeyRound
              className="w-3.5 h-3.5 text-amber-400 shrink-0"
              aria-label="Primary key"
            />
          )}
          <span
            className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border shrink-0 ${kindUi.badge}`}
          >
            {kindUi.label}
          </span>
          <span className="text-[12px] font-mono truncate text-slate-400">
            {col.type}
            {col.identity && showAutoInc
              ? resolveDialectIdentityPreview(col, dialect)
              : ''}
            {!col.nullable ? ' NOT NULL' : ''}
            {col.unique ? ' UNIQUE' : ''}
            {col.defaultValue ? ` DEFAULT ${col.defaultValue}` : ''}
          </span>
          {!isDropped && showAutoInc && (
            <label
              className="flex items-center gap-1.5 shrink-0 text-[11px] font-semibold text-violet-200 cursor-pointer ml-1 px-1.5 py-0.5 rounded border border-violet-500/35 bg-violet-950/40"
              title={`Auto increment → ${identityUi.clauseHint}`}
            >
              <input
                type="checkbox"
                checked={!!col.identity}
                onChange={() => toggleAutoIncrement(col.name)}
                className="w-3.5 h-3.5 accent-violet-500"
                data-testid={`blueprint-ai-${col.name}`}
              />
              Auto inc
            </label>
          )}
          <div className="ml-auto flex items-center gap-0.5 shrink-0">
            {isDropped ? (
              <button data-testid={`blueprint-column-undo-drop-${col.name}`}
                type="button"
                title="Undo drop"
                onClick={() => undoDrop(col.name)}
                className="px-2 py-1 text-[10px] font-bold text-slate-300 hover:text-white"
              >
                Undo
              </button>
            ) : (
              <>
                <button data-testid={`blueprint-column-edit-${col.name}`}
                  type="button"
                  title="Edit column"
                  onClick={() => startEdit(col)}
                  className="p-1.5 rounded text-slate-500 hover:text-sky-300 hover:bg-slate-800"
                >
                  <Pencil className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                </button>
                <button data-testid={`blueprint-column-drop-${col.name}`}
                  type="button"
                  title="Drop column"
                  onClick={() => markDrop(col.name)}
                  className="p-1.5 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
