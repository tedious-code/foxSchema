/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The form that writes a new trigger.
 */
import React from 'react';
import type { TriggerDrafts } from './useTriggerDrafts';

export function TriggerForm({ triggers }: { triggers: TriggerDrafts }): React.ReactElement {
  const { meta, form, setForm, setMoment, close, save } = triggers;
  return (
    <div
      className="px-3 py-3 border-t border-slate-800 space-y-2.5 bg-amber-950/15"
      data-testid="blueprint-trigger-form"
    >
      <p className="text-[11px] text-amber-200/80">{meta.hint}</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <label className="flex flex-col gap-0.5 sm:col-span-1">
          <span className="text-[10px] font-bold text-slate-500 uppercase">Name</span>
          <input data-testid="blueprint-trigger-name"
            value={form.name}
            onChange={(e) =>
              setForm({ ...form, name: e.target.value })
            }
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[12px] font-mono text-slate-200 outline-none accent-focus"
          />
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[10px] font-bold text-slate-500 uppercase">
            Timing
          </span>
          <select data-testid="blueprint-trigger-timing"
            value={form.timing}
            onChange={(e) => setMoment({ timing: e.target.value })}
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[12px] font-mono text-slate-200 outline-none"
          >
            {meta.timings.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[10px] font-bold text-slate-500 uppercase">
            Event
          </span>
          <select data-testid="blueprint-trigger-event"
            value={form.event}
            onChange={(e) => setMoment({ event: e.target.value })}
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[12px] font-mono text-slate-200 outline-none"
          >
            {meta.events.map((ev) => (
              <option key={ev} value={ev}>
                {ev}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-0.5">
        <span className="text-[10px] font-bold text-slate-500 uppercase">Body</span>
        <textarea data-testid="blueprint-trigger-definition"
          value={form.definition}
          onChange={(e) =>
            setForm({ ...form, definition: e.target.value })
          }
          placeholder={meta.bodyPlaceholder}
          rows={5}
          className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-[12px] font-mono text-slate-200 outline-none accent-focus resize-y min-h-[6rem]"
        />
      </label>
      <div className="flex justify-end gap-1.5">
        <button data-testid="blueprint-trigger-cancel"
          type="button"
          onClick={close}
          className="px-2.5 py-1 text-[11px] font-semibold text-slate-400"
        >
          Cancel
        </button>
        <button data-testid="blueprint-trigger-save"
          type="button"
          onClick={save}
          className="px-2.5 py-1 text-[11px] font-bold rounded border border-amber-500/40 text-amber-200 bg-amber-950/50"
        >
          Add trigger
        </button>
      </div>
    </div>
  );
}
