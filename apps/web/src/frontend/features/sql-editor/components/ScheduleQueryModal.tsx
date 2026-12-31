/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modal to schedule the active SQL Editor query (or selection) as an unsaved,
 * paused Workflow draft.
 */
import React, { useEffect, useState } from 'react';
import { CalendarClock, Database, ShieldCheck, X } from 'lucide-react';
import { dialectLabel } from '@/shared/lib/dialectLabel';
import {
  SCHEDULE_PRESETS,
  defaultBrowserTimezone,
  detectScheduledSqlPipeKind,
  type ScheduleWorkflowConnection,
  type ScheduledSqlPipeKind,
} from '../lib/scheduleWorkflowDraft';

export interface ScheduleQueryModalSubmit {
  name: string;
  cron: string;
  timezone: string;
  pipeKind: ScheduledSqlPipeKind;
}

interface Props {
  open: boolean;
  initialName: string;
  sql: string;
  isSelection?: boolean;
  connection: ScheduleWorkflowConnection;
  onCancel: () => void;
  onSubmit: (values: ScheduleQueryModalSubmit) => void;
}

export const ScheduleQueryModal: React.FC<Props> = ({
  open,
  initialName,
  sql,
  isSelection = false,
  connection,
  onCancel,
  onSubmit,
}) => {
  const [name, setName] = useState(initialName);
  const [cron, setCron] = useState('0 9 * * *');
  const [timezone, setTimezone] = useState(() => defaultBrowserTimezone());
  const [pipeKind, setPipeKind] = useState<ScheduledSqlPipeKind>(() =>
    detectScheduledSqlPipeKind(sql, connection.dialect),
  );

  // Reset form defaults whenever the modal opens for a new query.
  useEffect(() => {
    if (!open) return;
    setName(initialName.trim() || 'Scheduled SQL');
    setCron('0 9 * * *');
    setTimezone(defaultBrowserTimezone());
    setPipeKind(detectScheduledSqlPipeKind(sql, connection.dialect));
  }, [open, initialName, sql, connection.dialect]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const canSubmit = name.trim().length > 0 && cron.trim().length > 0 && sql.trim().length > 0;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit({
      name: name.trim(),
      cron: cron.trim(),
      timezone: timezone.trim() || 'UTC',
      pipeKind,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-query-modal-title"
        data-testid="schedule-query-modal"
        className="w-full max-w-lg rounded-xl border border-slate-700/80 bg-slate-900 shadow-2xl text-slate-100 overflow-hidden"
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-900/90">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarClock className="w-4 h-4 text-cyan-400 shrink-0" />
            <h2 id="schedule-query-modal-title" className="text-sm font-bold text-slate-100 truncate">
              Schedule query in Workflow
            </h2>
          </div>
          <button
            type="button"
            data-testid="schedule-modal-close"
            onClick={onCancel}
            aria-label="Close schedule modal"
            className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Workflow name */}
          <div>
            <label
              htmlFor="schedule-workflow-name"
              className="block text-xs font-semibold text-slate-300 mb-1"
            >
              Workflow name
            </label>
            <input
              id="schedule-workflow-name"
              data-testid="schedule-workflow-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Daily Orders Check"
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none accent-focus"
              autoFocus
            />
          </div>

          {/* Connection summary */}
          <div className="flex items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Database className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="font-semibold text-slate-200 truncate">{connection.name}</span>
              <span className="text-slate-500 shrink-0">· {dialectLabel(connection.dialect)}</span>
            </div>
            {connection.schema && (
              <span className="text-[11px] font-mono text-slate-400 shrink-0">{connection.schema}</span>
            )}
          </div>

          {/* Step kind */}
          <div>
            <span className="block text-xs font-semibold text-slate-300 mb-1.5">Workflow step type</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="schedule-pipe-kind-read"
                aria-pressed={pipeKind === 'source.db.sql'}
                onClick={() => setPipeKind('source.db.sql')}
                className={`rounded-md border px-3 py-2 text-left transition cursor-pointer ${
                  pipeKind === 'source.db.sql'
                    ? 'border-cyan-500/70 bg-cyan-950/40 text-cyan-100'
                    : 'border-slate-700/80 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="text-xs font-semibold">Read / Check query</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Emits result rows for filters or alerts
                </div>
              </button>
              <button
                type="button"
                data-testid="schedule-pipe-kind-write"
                aria-pressed={pipeKind === 'sink.db.sql'}
                onClick={() => setPipeKind('sink.db.sql')}
                className={`rounded-md border px-3 py-2 text-left transition cursor-pointer ${
                  pipeKind === 'sink.db.sql'
                    ? 'border-amber-500/70 bg-amber-950/40 text-amber-100'
                    : 'border-slate-700/80 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="text-xs font-semibold">Write / Statement</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Runs DML or maintenance SQL statements
                </div>
              </button>
            </div>
          </div>

          {/* Schedule presets + custom cron */}
          <div>
            <label
              htmlFor="schedule-cron-input"
              className="block text-xs font-semibold text-slate-300 mb-1.5"
            >
              Schedule (cron)
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {SCHEDULE_PRESETS.map((preset) => {
                const active = cron.trim() === preset.cron;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`schedule-preset-${preset.id}`}
                    aria-pressed={active}
                    onClick={() => setCron(preset.cron)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition cursor-pointer ${
                      active
                        ? 'border-cyan-500 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <input
                  id="schedule-cron-input"
                  data-testid="schedule-cron-input"
                  type="text"
                  value={cron}
                  onChange={(event) => setCron(event.target.value)}
                  placeholder="0 9 * * *"
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none accent-focus"
                />
              </div>
              <div>
                <input
                  id="schedule-timezone-input"
                  data-testid="schedule-timezone-input"
                  aria-label="Timezone"
                  type="text"
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                  placeholder="UTC"
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none accent-focus"
                />
              </div>
            </div>
          </div>

          {/* SQL preview */}
          <div>
            {(() => {
              const lineCount = sql.split('\n').length;
              return (
                <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                  <span>{isSelection ? 'Selected SQL preview' : 'SQL preview'}</span>
                  <span>{lineCount === 1 ? '1 line' : `${lineCount} lines`}</span>
                </div>
              );
            })()}
            <pre className="max-h-24 overflow-auto rounded-md border border-slate-800 bg-slate-950 p-2.5 text-[11px] font-mono text-slate-300 whitespace-pre-wrap">
              {sql}
            </pre>
          </div>

          {/* Safe-app notice */}
          <div className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-950/25 px-3 py-2 text-[11px] text-emerald-200/90">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Opens as an <strong>unsaved draft</strong> with the schedule <strong>paused</strong>. No
              database connection is granted until you review, test run, and save in Workflow.
            </span>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              data-testid="schedule-modal-cancel"
              onClick={onCancel}
              className="px-3 py-1.5 rounded-md text-xs font-semibold text-slate-300 hover:text-slate-100 hover:bg-slate-800 transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="schedule-modal-submit"
              disabled={!canSubmit}
              className="px-3.5 py-1.5 rounded-md text-xs font-bold accent-grad on-accent-fg shadow hover:brightness-110 transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              Open draft in Workflow
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
