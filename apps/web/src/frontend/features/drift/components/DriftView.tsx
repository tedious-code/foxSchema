/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drift monitors: what is watched, what was found, and what could not be
 * checked.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Loader2, Plus } from 'lucide-react';
import type { DriftAlertSummary, DriftMonitor, DriftMonitorInput, DriftOverview } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { toast } from '@/platform/toastStore';
import { apiListConnections, type SavedConnectionSummary } from '@/shared/api/authApi';
import { EmptyState } from '@/shared/components/controls';
import { panelCls } from '@/shared/components/surfaces';
import { useEscapeKey } from '@/shared/lib/useEscapeKey';
import {
  acceptMonitor,
  checkMonitor,
  createMonitor,
  deleteMonitor,
  fetchAlerts,
  fetchDrift,
  setMonitorEnabled,
  updateMonitor,
} from '../api/driftApi';
import { useLinkedAlert } from '../lib/driftLink';
import { alertTitle, deliveryText, errorText, scheduleText, statusView, when, type StatusView } from '../lib/driftText';
import { DriftAlertDetails } from './DriftAlertDetails';
import { DriftMonitorForm } from './DriftMonitorForm';

const REFRESH_MS = 30_000;
const TONE: Record<StatusView['tone'], string> = {
  ok: 'border-emerald-500/40 text-emerald-300',
  drift: 'border-amber-500/40 text-amber-200',
  failed: 'border-rose-500/40 text-rose-300',
  idle: 'border-slate-700 text-slate-400',
};
const actionCls =
  'rounded-md border border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40';

export function DriftView(): React.ReactElement {
  const canManage = useAuthStore((s) => s.can('schema.monitor'));
  const [data, setData] = useState<DriftOverview | null>(null);
  const [connections, setConnections] = useState<SavedConnectionSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<DriftMonitor | 'new' | null>(null);
  const [alertId, setAlertId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DriftMonitor | null>(null);
  const [checkedFeedback, setCheckedFeedback] = useState<Record<string, string>>({});
  const linked = useLinkedAlert((s) => s.alertId);

  useEscapeKey(() => setConfirmDelete(null), confirmDelete !== null && busy === null);

  const load = useCallback(async (): Promise<DriftOverview | null> => {
    try {
      const overview = await fetchDrift();
      setData(overview);
      setError(null);
      return overview;
    } catch (e: unknown) {
      setError(errorText(e));
      return null;
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!linked) return;
    setAlertId(linked);
    useLinkedAlert.getState().open(null);
  }, [linked]);

  const openForm = async (target: DriftMonitor | 'new') => {
    try {
      setConnections(await apiListConnections());
      setEditing(target);
    } catch (e: unknown) {
      toast({ tone: 'warning', title: 'Could not load the connections', body: errorText(e) });
    }
  };

  /** Run an action on one monitor, then show what the server now says. */
  const act = async (id: string, failure: string, work: () => Promise<unknown>): Promise<DriftOverview | null> => {
    setBusy(id);
    let ok = true;
    try {
      await work();
    } catch (e: unknown) {
      ok = false;
      toast({ tone: 'warning', title: failure, body: errorText(e) });
    }
    const overview = await load();
    setBusy(null);
    return ok ? overview : null;
  };

  const checkNow = async (m: DriftMonitor) => {
    const overview = await act(m.id, 'The check could not start', () => checkMonitor(m.id));
    if (!overview) return;
    const updated = overview.monitors.find((row) => row.id === m.id);
    if (!updated) return;
    if (updated.status === 'ok') {
      setCheckedFeedback((prev) => ({ ...prev, [m.id]: 'Checked just now — no drift' }));
      toast({ tone: 'success', title: 'Checked just now — no drift', body: m.name });
    } else if (updated.status === 'drift') {
      const msg = `Checked just now — ${updated.openChanges} change${updated.openChanges === 1 ? '' : 's'} detected`;
      setCheckedFeedback((prev) => ({ ...prev, [m.id]: msg }));
      toast({ tone: 'warning', title: msg, body: m.name });
    } else if (updated.status === 'failed') {
      setCheckedFeedback((prev) => ({ ...prev, [m.id]: 'Checked just now — check failed' }));
      toast({ tone: 'warning', title: 'Check failed', body: updated.lastError || m.name });
    } else {
      setCheckedFeedback((prev) => ({ ...prev, [m.id]: 'Check queued' }));
      toast({ tone: 'info', title: 'Check started', body: m.name });
    }
  };

  const save = async (input: DriftMonitorInput) => {
    const saved = editing === 'new' || !editing ? await createMonitor(input) : await updateMonitor(editing.id, input);
    setEditing(null);
    // Check at once, so a monitor that cannot work says so now and not tonight.
    if (saved.status === 'waiting' && saved.enabled) await act(saved.id, 'The first check could not start', () => checkMonitor(saved.id));
    else await load();
  };

  if (alertId) return <DriftAlertDetails alertId={alertId} onBack={() => setAlertId(null)} />;

  const named = data?.monitors.some((m) => m.recipients.length > 0);
  return (
    <div data-testid="drift-view" className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-5">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-base font-bold text-slate-100">Drift alerts</h1>
          <p className="mt-0.5 max-w-2xl text-[12px] text-slate-400">
            Fox compares a database with a baseline on a schedule, and alerts you when its schema changed. Checks run only while
            Fox is running; one that was missed runs at the next start.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            data-testid="drift-new"
            onClick={() => void openForm('new')}
            className="flex shrink-0 items-center gap-1.5 rounded-md bg-amber-400 px-3 py-1.5 text-[12px] font-bold on-accent-fg"
          >
            <Plus className="h-3.5 w-3.5" /> New monitor
          </button>
        )}
      </header>
      {error && (
        <p role="alert" data-testid="drift-error" className="text-[12px] text-rose-300">
          {data ? `This may be out of date: ${error}` : error}
        </p>
      )}
      {named && data && !data.mailConfigured && (
        <p data-testid="drift-no-mail" className="text-[12px] text-amber-200">
          This Fox has no mail server, so alerts show here only. An admin sets one under App users & roles, Sign-in.
        </p>
      )}
      {named && data?.mailConfigured && !data.linkConfigured && (
        <p data-testid="drift-no-link" className="text-[12px] text-slate-400">
          Alert emails carry no link to the diff until an admin sets this Fox’s public URL under App users & roles, Sign-in.
        </p>
      )}
      {!data && !error && <Loader2 className="h-5 w-5 animate-spin text-slate-500" />}
      {data?.monitors.length === 0 && (
        <EmptyState
          testId="drift-empty"
          title="Nothing is watched yet"
          body={
            canManage
              ? 'Create a monitor to hear when someone changes a schema outside your process.'
              : 'Someone who may manage drift alerts can create a monitor.'
          }
          action={
            canManage ? (
              <button
                type="button"
                data-testid="drift-empty-new"
                onClick={() => void openForm('new')}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-400 px-3 py-1.5 text-[12px] font-bold on-accent-fg cursor-pointer hover:brightness-105 transition"
              >
                <Plus className="h-3.5 w-3.5" /> New monitor
              </button>
            ) : undefined
          }
        />
      )}
      {data?.monitors.map((m) => (
        <MonitorCard
          key={m.id}
          monitor={m}
          canManage={canManage}
          busy={busy === m.id || m.checking}
          checkedNote={checkedFeedback[m.id]}
          onOpenAlert={setAlertId}
          onEdit={() => void openForm(m)}
          onCheck={() => void checkNow(m)}
          onAccept={() => {
            if (window.confirm(`Make the schema as it is now the baseline of "${m.name}"? The changes found so far stop counting as drift.`)) {
              void act(m.id, 'Nothing was accepted', () => acceptMonitor(m.id));
            }
          }}
          onToggle={() => void act(m.id, 'Could not change the monitor', () => setMonitorEnabled(m.id, !m.enabled))}
          onDelete={() => setConfirmDelete(m)}
        />
      ))}
      {confirmDelete &&
        createPortal(
          <div
            data-testid="drift-delete-dialog"
            className="modal-overlay"
            onClick={() => {
              if (!busy) setConfirmDelete(null);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="drift-delete-title"
              className="w-full max-w-[420px] rounded-xl border border-slate-700/80 bg-slate-900 shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2.5 border-b border-slate-800 bg-slate-950 px-5 py-3.5">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <h2 id="drift-delete-title" className="text-sm font-bold text-slate-100">
                  Delete drift monitor?
                </h2>
              </div>
              <div className="px-5 py-4 text-xs leading-relaxed text-slate-300">
                Delete <span className="font-semibold text-slate-100">“{confirmDelete.name}”</span> and all of its
                recorded alerts? This cannot be undone.
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-800 bg-slate-950 px-5 py-3">
                <button
                  type="button"
                  data-testid="drift-delete-cancel"
                  disabled={busy === confirmDelete.id}
                  onClick={() => setConfirmDelete(null)}
                  className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="drift-delete-confirm"
                  disabled={busy === confirmDelete.id}
                  onClick={async () => {
                    const target = confirmDelete;
                    setConfirmDelete(null);
                    await act(target.id, 'Could not delete the monitor', () => deleteMonitor(target.id));
                  }}
                  className="rounded-md border border-rose-500/50 bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-40 cursor-pointer"
                >
                  Delete monitor
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      {editing && (
        <DriftMonitorForm
          monitor={editing === 'new' ? undefined : editing}
          connections={connections}
          mailConfigured={data?.mailConfigured ?? false}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function MonitorCard({
  monitor: m,
  canManage,
  busy,
  checkedNote,
  onOpenAlert,
  onEdit,
  onCheck,
  onAccept,
  onToggle,
  onDelete,
}: {
  monitor: DriftMonitor;
  canManage: boolean;
  busy: boolean;
  checkedNote?: string;
  onOpenAlert: (id: string) => void;
  onEdit: () => void;
  onCheck: () => void;
  onAccept: () => void;
  onToggle: () => void;
  onDelete: () => void;
}): React.ReactElement {
  const [history, setHistory] = useState<DriftAlertSummary[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const status = statusView(m);
  const newest = m.lastAlert?.id;

  useEffect(() => {
    if (!open) return;
    let live = true;
    fetchAlerts(m.id)
      .then((list) => {
        if (!live) return;
        setHistory(list);
        setHistoryError(null);
      })
      .catch((e: unknown) => live && setHistoryError(errorText(e)));
    return () => {
      live = false;
    };
  }, [open, m.id, newest]);

  const alertRow = (a: DriftAlertSummary, testId: string) => {
    const delivery = deliveryText(a);
    return (
      <div className="flex flex-wrap items-baseline gap-x-2 text-[12px]">
        <button type="button" data-testid={testId} onClick={() => onOpenAlert(a.id)} className="font-semibold text-sky-300 hover:underline">
          {alertTitle(a)}
        </button>
        <span className="text-slate-500">{when(a.createdAt)}</span>
        {delivery && <span className={delivery.problem ? 'text-amber-200' : 'text-slate-500'}>{delivery.text}</span>}
      </div>
    );
  };

  return (
    <section data-testid="drift-monitor" aria-label={m.name} className={`${panelCls} flex flex-col gap-2 p-4`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-bold text-slate-100">{m.name}</h2>
        <span data-testid="drift-status" data-status={m.status} className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE[status.tone]}`}>
          {status.label}
        </span>
        {!m.enabled && <span className="text-[11px] font-semibold text-slate-400">Paused</span>}
        {busy && <Loader2 aria-label="Checking" className="h-3.5 w-3.5 animate-spin text-slate-500" />}
        {!busy && checkedNote && (
          <span
            role="status"
            data-testid="drift-check-feedback"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300"
          >
            <CheckCircle2 className="h-3 w-3 shrink-0" />
            {checkedNote}
          </span>
        )}
      </div>
      <p className="text-[12px] text-slate-400">
        {m.connectionName ?? 'A deleted connection'}
        {m.schema && ` / ${m.schema}`} compared with {m.baselineLabel}
      </p>
      <p className="text-[11px] text-slate-500">
        {scheduleText(m.schedule)} · last checked {when(m.lastCheckedAt)}
        {m.nextRunAt && <> · next {when(m.nextRunAt)}</>}
        {m.recipients.length > 0 && <> · emails {m.recipients.join(', ')}</>}
      </p>
      {m.status === 'failed' && (
        <div role="alert" data-testid="drift-failure" className="rounded border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-[12px] text-rose-300">
          <p className="whitespace-pre-wrap">{m.lastError}</p>
          <p className="mt-1 text-[11px]">
            Fox does not know whether the schema changed. Last successful check: {when(m.lastSuccessAt)}
            {m.openChanges > 0 && `, with ${m.openChanges} changed object${m.openChanges === 1 ? '' : 's'}`}.
          </p>
        </div>
      )}
      {m.lastAlert && alertRow(m.lastAlert, 'drift-last-alert')}
      <div className="flex flex-wrap gap-2">
        {canManage && (
          <>
            <button type="button" data-testid="drift-check" disabled={busy} onClick={onCheck} className={actionCls}>
              Check now
            </button>
            {m.status === 'drift' && m.baseline.kind === 'snapshot' && (
              <button type="button" data-testid="drift-accept" disabled={busy} onClick={onAccept} className={actionCls}>
                Accept as baseline
              </button>
            )}
            <button type="button" data-testid="drift-edit" disabled={busy} onClick={onEdit} className={actionCls}>
              Edit
            </button>
            <button type="button" data-testid="drift-toggle" disabled={busy} onClick={onToggle} className={actionCls}>
              {m.enabled ? 'Pause' : 'Resume'}
            </button>
            <button type="button" data-testid="drift-delete" disabled={busy} onClick={onDelete} className={actionCls}>
              Delete
            </button>
          </>
        )}
        {m.lastAlert && (
          <button type="button" data-testid="drift-history" aria-expanded={open} onClick={() => setOpen(!open)} className={actionCls}>
            {open ? 'Hide alerts' : 'All alerts'}
          </button>
        )}
      </div>
      {open && historyError && <p className="text-[12px] text-rose-300">{historyError}</p>}
      {open && history && (
        <ul data-testid="drift-alerts" className="space-y-1 border-t border-slate-800 pt-2">
          {history.map((a) => (
            <li key={a.id}>{alertRow(a, 'drift-alert-open')}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
