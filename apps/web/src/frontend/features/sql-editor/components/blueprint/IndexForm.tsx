/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The form that adds, edits or replaces one index. It sits in the row being
 * changed, or at the end of the list for a new one.
 */
import React from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import { formatIndexCols, type BlueprintColumn } from '../../lib/tableBlueprintDrafts';
import type { IndexDrafts } from './useIndexDrafts';

interface Props {
  indexes: IndexDrafts;
  activeColumns: BlueprintColumn[];
}

export function IndexForm({ indexes, activeColumns }: Props): React.ReactElement {
  const {
    formRef,
    form,
    setForm,
    support,
    filterUnknown,
    confirmNoFilter,
    setConfirmNoFilter,
    editingPending,
    replacingExisting,
    toggleColumn,
    setColumnOrder,
    moveColumn,
    setUnique,
    setFilter,
    close,
    save,
  } = indexes;
  return (
    <div
      ref={formRef}
      className="mt-2 rounded-lg border border-sky-400/35 bg-sky-950/35 px-3 py-3 space-y-2.5 shadow-[inset_0_1px_0_rgba(56,189,248,0.08)]"
      data-testid="blueprint-index-form"
    >
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
                      <label className="block min-w-0">
                        <span className="text-[10px] font-bold uppercase text-slate-500">
                          Index name
                        </span>
                        <input
                          data-testid="blueprint-index-name"
                          value={form.name}
                          onChange={(e) =>
                            setForm({ ...form, name: e.target.value })
                          }
                          className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-[12.5px] font-mono text-slate-100"
                        />
                      </label>
                      <div className="flex flex-col justify-end gap-1">
                        {support.unique && support.acceptDuplicates ? (
                          <label className="flex items-center gap-2 text-[12px] text-slate-300 cursor-pointer select-none px-1 py-1.5">
                            <input data-testid="blueprint-index-unique"
                              type="checkbox"
                              checked={form.unique}
                              onChange={(e) => setUnique(e.target.checked)}
                              className="rounded border-slate-600"
                            />
                            <span>
                              Unique
                              <span className="text-slate-500 ml-1">
                                {form.unique
                                  ? '(reject duplicates)'
                                  : '(accept duplicates)'}
                              </span>
                            </span>
                          </label>
                        ) : support.unique ? (
                          <p className="text-[11px] text-slate-400 px-1">Unique only</p>
                        ) : (
                          <p className="text-[11px] text-slate-400 px-1">
                            Non-unique only (accept duplicates)
                          </p>
                        )}
                      </div>
                    </div>

                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-500">
                        Columns
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {activeColumns.map((c) => {
                          const on = form.columns.includes(c.name);
                          const ord =
                            form.orders[form.columns.indexOf(c.name)] ?? 'ASC';
                          return (
                            <div
                              key={c.name}
                              className={`inline-flex items-center gap-0.5 rounded-lg border text-[11px] font-mono ${
                                on
                                  ? 'border-sky-400/50 bg-sky-500/20 text-sky-100'
                                  : 'border-slate-700 bg-slate-900/50 text-slate-400'
                              }`}
                            >
                              <button data-testid={`blueprint-index-column-${c.name}`}
                                type="button"
                                onClick={() => toggleColumn(c.name)}
                                className="px-2 py-1"
                              >
                                {c.name}
                              </button>
                              {on && (
                                <>
                                  {support.columnOrder && (
                                    <button data-testid={`blueprint-index-column-order-${c.name}`}
                                      type="button"
                                      title={`Order: ${ord} (click to toggle)`}
                                      onClick={() =>
                                        setColumnOrder(
                                          c.name,
                                          ord === 'ASC' ? 'DESC' : 'ASC'
                                        )
                                      }
                                      className="px-1.5 py-1 border-l border-sky-400/30 text-[10px] font-bold text-sky-200/90 hover:text-white"
                                    >
                                      {ord}
                                    </button>
                                  )}
                                  <button data-testid={`blueprint-index-column-earlier-${c.name}`}
                                    type="button"
                                    title="Move earlier"
                                    onClick={() => moveColumn(c.name, -1)}
                                    className="p-1 border-l border-sky-400/30 text-slate-400 hover:text-white"
                                  >
                                    <ArrowUp
                                      className="w-3 h-3"
                                      strokeWidth={SQL_ICON_STROKE}
                                    />
                                  </button>
                                  <button data-testid={`blueprint-index-column-later-${c.name}`}
                                    type="button"
                                    title="Move later"
                                    onClick={() => moveColumn(c.name, 1)}
                                    className="p-1 border-l border-sky-400/30 text-slate-400 hover:text-white"
                                  >
                                    <ArrowDown
                                      className="w-3 h-3"
                                      strokeWidth={SQL_ICON_STROKE}
                                    />
                                  </button>
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {form.columns.length > 0 && (
                        <p className="mt-1.5 font-mono text-[11px] text-slate-400">
                          ({formatIndexCols(form)})
                          {form.filter?.trim() && support.filter ? (
                            <span className="text-sky-300/70">
                              {' '}
                              WHERE {form.filter.trim()}
                            </span>
                          ) : null}
                        </p>
                      )}
                      {!support.columnOrder && (
                        <p className="mt-1 text-[11px] text-slate-500">{support.hint}</p>
                      )}
                    </div>

                    {support.filter && (
                      <div className="space-y-1.5">
                        <label className="block">
                          <span className="text-[10px] font-bold uppercase text-slate-500">
                            Filter (optional)
                          </span>
                          <input data-testid="blueprint-index-where"
                            value={form.filter ?? ''}
                            onChange={(e) => setFilter(e.target.value)}
                            placeholder="e.g. status = 'active' AND deleted_at IS NULL"
                            className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-[12.5px] font-mono text-slate-100 placeholder:text-slate-600"
                          />
                          <span className="mt-0.5 block text-[10px] text-slate-500">
                            Partial / filtered index — rows matching this predicate only (no WHERE
                            keyword).
                          </span>
                        </label>
                        {filterUnknown && !(form.filter ?? '').trim() && (
                          <div className="rounded-lg border border-amber-400/35 bg-amber-950/25 px-2.5 py-2 space-y-1.5">
                            <p className="text-[11px] text-amber-100/90">
                              Catalog did not load a WHERE filter for this index. Enter the
                              predicate if it is partial, or confirm it has none before saving.
                            </p>
                            <label className="flex items-center gap-2 text-[12px] text-amber-50/90 cursor-pointer select-none">
                              <input data-testid="blueprint-index-confirm-no-filter"
                                type="checkbox"
                                checked={confirmNoFilter}
                                onChange={(e) => setConfirmNoFilter(e.target.checked)}
                                className="rounded border-slate-600"
                              />
                              Confirm this index has no filter
                            </label>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex justify-end gap-1.5">
                      <button data-testid="blueprint-index-cancel"
                        type="button"
                        onClick={close}
                        className="px-2.5 py-1 text-[11px] font-semibold text-slate-400"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid="blueprint-index-save"
                        onClick={save}
                        className="px-2.5 py-1 text-[11px] font-bold rounded border border-sky-500/40 text-sky-200 bg-sky-950/50"
                      >
                        {editingPending !== null || replacingExisting
                          ? 'Save index'
                          : 'Add index'}
                      </button>
                    </div>
    </div>
  );
}
