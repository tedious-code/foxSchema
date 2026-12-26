/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pick local columns, a parent table and its columns for a new foreign key.
 */
import React from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { Autocomplete } from '@/shared/components/Autocomplete';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import { dialectFkActions, suggestFkName, type FkReferentialAction } from '../../lib/tableBlueprintSql';
import type { BlueprintColumn } from '../../lib/tableBlueprintDrafts';
import type { ForeignKeyDrafts } from './useForeignKeyDrafts';

interface Props {
  dialect: string;
  tableName: string;
  foreignKeys: ForeignKeyDrafts;
  activeColumns: BlueprintColumn[];
}

export function ForeignKeyForm({
  dialect,
  tableName,
  foreignKeys,
  activeColumns,
}: Props): React.ReactElement {
  const {
    form,
    setForm,
    support,
    multi,
    refColumns,
    refPk,
    refTableAutocompleteOptions,
    toggleLocalColumn,
    moveLocal,
    toggleRefColumn,
    moveRef,
    chooseRefTable,
    close,
    save,
  } = foreignKeys;
  const actions = dialectFkActions(dialect);
  return (
    <div
      className="px-3 py-3 border-t border-violet-400/20 space-y-2.5 bg-violet-500/10"
      data-testid="blueprint-fk-form"
    >
      <p className="text-[11px] text-violet-100/75">
        Select one or more local columns and matching parent columns (order
        matters for composite keys).{' '}
        <span className="text-violet-200/55">{support.hint}</span>
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="flex flex-col gap-0.5 sm:col-span-2">
          <span className="text-[10px] font-bold text-violet-300/70 uppercase">
            Constraint name
          </span>
          <input data-testid="blueprint-fk-name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder={suggestFkName(tableName || 'table', form.columns)}
            className="bg-white/5 border border-violet-400/30 rounded-lg px-2.5 py-1.5 text-[12px] font-mono text-slate-100 outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-400/20"
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-bold text-violet-300/70 uppercase">
            Local column{multi ? 's' : ''}
          </span>
          {activeColumns.length === 0 ? (
            <p className="text-[11px] text-slate-500">Add columns first</p>
          ) : (
            <ul className="space-y-0.5 max-h-36 overflow-y-auto rounded-lg border border-violet-400/25 bg-white/5 p-1.5">
              {activeColumns.map((c) => {
                const on = form.columns.includes(c.name);
                const idx = form.columns.indexOf(c.name);
                return (
                  <li
                    key={c.name}
                    className="flex items-center gap-1.5 text-[12px] font-mono"
                  >
                    <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                      <input data-testid={`blueprint-fk-column-${c.name}`}
                        type="checkbox"
                        checked={on}
                        onChange={() => toggleLocalColumn(c.name)}
                        className="w-3.5 h-3.5 accent-violet-500"
                      />
                      <span className="text-slate-100 truncate">{c.name}</span>
                      <span className="text-slate-500 truncate">{c.type}</span>
                    </label>
                    {on && multi && (
                      <span className="flex items-center gap-0.5 shrink-0">
                        <span className="text-[10px] text-violet-300/80 font-bold w-4 text-center">
                          {idx + 1}
                        </span>
                        <button data-testid={`blueprint-fk-column-up-${c.name}`}
                          type="button"
                          title="Move up"
                          disabled={idx <= 0}
                          onClick={() => moveLocal(c.name, -1)}
                          className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                        >
                          <ArrowUp className="w-3 h-3" strokeWidth={SQL_ICON_STROKE} />
                        </button>
                        <button data-testid={`blueprint-fk-column-down-${c.name}`}
                          type="button"
                          title="Move down"
                          disabled={idx >= form.columns.length - 1}
                          onClick={() => moveLocal(c.name, 1)}
                          className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                        >
                          <ArrowDown
                            className="w-3 h-3"
                            strokeWidth={SQL_ICON_STROKE}
                          />
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-bold text-violet-300/70 uppercase">
            References table
          </span>
          <Autocomplete
            theme="violet"
            maxResults={60}
            resolveExactOnBlur
            data-testid="blueprint-fk-ref-table"
            value={form.referencedTable}
            options={refTableAutocompleteOptions}
            placeholder="Type table name…"
            onChange={chooseRefTable}
          />
          {form.referencedTable.trim() && (
            <>
              <span className="text-[10px] font-bold text-violet-300/70 uppercase mt-1">
                References column{multi ? 's' : ''}
              </span>
              {refColumns.length === 0 ? (
                <p className="text-[11px] text-slate-500">
                  No columns cached for this table
                </p>
              ) : (
                <ul className="space-y-0.5 max-h-36 overflow-y-auto rounded-lg border border-violet-400/25 bg-white/5 p-1.5">
                  {refColumns.map((c) => {
                    const on = form.referencedColumns.includes(c.name);
                    const idx = form.referencedColumns.indexOf(c.name);
                    return (
                      <li
                        key={c.name}
                        className="flex items-center gap-1.5 text-[12px] font-mono"
                      >
                        <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                          <input data-testid={`blueprint-fk-ref-column-${c.name}`}
                            type="checkbox"
                            checked={on}
                            onChange={() => toggleRefColumn(c.name)}
                            className="w-3.5 h-3.5 accent-violet-500"
                          />
                          <span className="text-slate-100 truncate">{c.name}</span>
                          <span className="text-slate-500 truncate">
                            {c.type}
                            {refPk.includes(c.name) ? ' · PK' : ''}
                          </span>
                        </label>
                        {on && multi && (
                          <span className="flex items-center gap-0.5 shrink-0">
                            <span className="text-[10px] text-violet-300/80 font-bold w-4 text-center">
                              {idx + 1}
                            </span>
                            <button data-testid={`blueprint-fk-ref-column-up-${c.name}`}
                              type="button"
                              title="Move up"
                              disabled={idx <= 0}
                              onClick={() => moveRef(c.name, -1)}
                              className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                            >
                              <ArrowUp
                                className="w-3 h-3"
                                strokeWidth={SQL_ICON_STROKE}
                              />
                            </button>
                            <button data-testid={`blueprint-fk-ref-column-down-${c.name}`}
                              type="button"
                              title="Move down"
                              disabled={
                                idx >= form.referencedColumns.length - 1
                              }
                              onClick={() => moveRef(c.name, 1)}
                              className="p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-30"
                            >
                              <ArrowDown
                                className="w-3 h-3"
                                strokeWidth={SQL_ICON_STROKE}
                              />
                            </button>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
        {actions.length > 0 && (
          <>
            <label className="flex flex-col gap-0.5">
              <span className="text-[10px] font-bold text-violet-300/70 uppercase">
                On delete
              </span>
              <select data-testid="blueprint-fk-on-delete"
                value={form.onDelete ?? 'NO ACTION'}
                onChange={(e) =>
                  setForm({
                    ...form,
                    onDelete: e.target.value as FkReferentialAction,
                  })
                }
                className="bg-white/5 border border-violet-400/30 rounded-lg px-2.5 py-1.5 text-[12px] font-mono text-slate-100 outline-none"
              >
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[10px] font-bold text-violet-300/70 uppercase">
                On update
              </span>
              <select data-testid="blueprint-fk-on-update"
                value={form.onUpdate ?? 'NO ACTION'}
                onChange={(e) =>
                  setForm({
                    ...form,
                    onUpdate: e.target.value as FkReferentialAction,
                  })
                }
                className="bg-white/5 border border-violet-400/30 rounded-lg px-2.5 py-1.5 text-[12px] font-mono text-slate-100 outline-none"
              >
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      <div className="flex justify-end gap-1.5">
        <button data-testid="blueprint-fk-cancel"
          type="button"
          onClick={close}
          className="px-2.5 py-1 text-[11px] font-semibold text-slate-400"
        >
          Cancel
        </button>
        <button data-testid="blueprint-fk-save"
          type="button"
          onClick={save}
          className="px-2.5 py-1 text-[11px] font-bold rounded border border-purple-500/40 text-purple-200 bg-purple-950/50"
        >
          Add FK
        </button>
      </div>
    </div>
  );
}
