/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Engine control plane: immediate enable / drain / disable toggle, health
 * indicator, concurrency limits, overlap policy, and run event sinks.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  PauseCircle,
  PowerOff,
  RefreshCw,
  Save,
  Settings2,
} from 'lucide-react';
import type { EngineState, OverlapPolicy, WorkflowEngineConfig } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { sectionLabelCls } from '@/shared/components/surfaces';
import {
  fetchWorkflowEngineHealth,
  fetchWorkflowSettings,
  saveWorkflowSettings,
  toAdminConfigPut,
} from '../api/workflowApi';
import { toast } from '../lib/notify';

type Health = Awaited<ReturnType<typeof fetchWorkflowEngineHealth>>;

const FIELD_CLS =
  'rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 outline-none accent-focus disabled:cursor-not-allowed disabled:opacity-50';

const SINK_META: Record<string, { label: string; placeholder: string }> = {
  events: { label: 'Event store (DB)', placeholder: 'Default engine database (optional override)' },
  json: { label: 'JSON files', placeholder: 'e.g. runs.jsonl' },
  text: { label: 'Text files', placeholder: 'e.g. runs.log' },
};

const STATE_OPTIONS: ReadonlyArray<{
  id: EngineState;
  label: string;
  description: string;
  activeCls: string;
}> = [
  {
    id: 'enabled',
    label: 'Enabled',
    description: 'Accepts manual, scheduled, and webhook runs.',
    activeCls: 'border-emerald-500/50 bg-emerald-950/50 text-emerald-100 hover:bg-emerald-950/70',
  },
  {
    id: 'draining',
    label: 'Draining',
    description: 'Finishes active runs; blocks new ones.',
    activeCls: 'border-amber-500/50 bg-amber-950/50 text-amber-100 hover:bg-amber-950/70',
  },
  {
    id: 'disabled',
    label: 'Disabled',
    description: 'Blocks all new workflow runs.',
    activeCls: 'border-rose-500/50 bg-rose-950/50 text-rose-100 hover:bg-rose-950/70',
  },
];

const OVERLAP_OPTIONS: ReadonlyArray<{ value: OverlapPolicy; label: string }> = [
  { value: 'skip', label: 'Skip — ignore the new trigger while a run is active' },
  { value: 'queue', label: 'Queue — wait and start after the active run finishes' },
  { value: 'parallel', label: 'Parallel — run overlapping triggers concurrently' },
];

function isExecutionDirty(saved: WorkflowEngineConfig, draft: WorkflowEngineConfig): boolean {
  if (saved.maxParallel !== draft.maxParallel || saved.onOverlap !== draft.onOverlap) return true;
  if (saved.sinks.length !== draft.sinks.length) return true;
  return saved.sinks.some((s, i) => {
    const next = draft.sinks[i];
    return (
      !next ||
      s.kind !== next.kind ||
      s.enabled !== next.enabled ||
      (s.target ?? '') !== (next.target ?? '')
    );
  });
}

function stateToastMessage(state: EngineState): string {
  if (state === 'enabled') return 'Workflow engine enabled — now accepting new runs';
  if (state === 'draining') return 'Workflow engine draining — active runs will finish, new runs are blocked';
  return 'Workflow engine disabled — not accepting new runs';
}

export function EnginePanel(): React.ReactElement {
  const canAdmin = useAuthStore((s) => s.can('workflow.admin'));
  const [savedConfig, setSavedConfig] = useState<WorkflowEngineConfig | null>(null);
  const [draft, setDraft] = useState<WorkflowEngineConfig | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingState, setSavingState] = useState<EngineState | null>(null);
  const [pendingState, setPendingState] = useState<'draining' | 'disabled' | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const loaded = await fetchWorkflowSettings();
      setSavedConfig(loaded);
      setDraft(loaded);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load engine settings';
      setLoadError(message);
      toast.error('Could not load engine settings', { description: message });
    } finally {
      setLoading(false);
    }

    try {
      setHealth(await fetchWorkflowEngineHealth());
    } catch (err) {
      setHealth({
        ok: false,
        acceptsRuns: false,
        error: err instanceof Error ? err.message : 'health request failed',
      });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!pendingState) return;
    confirmCancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setPendingState(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [pendingState]);

  const applyEngineState = async (nextState: EngineState) => {
    if (!savedConfig || !canAdmin || savingSettings) return;
    setSavingState(nextState);
    try {
      const updated = await saveWorkflowSettings(
        toAdminConfigPut({ ...savedConfig, state: nextState }),
      );
      setSavedConfig(updated);
      setDraft((prev) => (prev ? { ...prev, state: updated.state } : updated));
      toast.success(stateToastMessage(updated.state));
      try {
        setHealth(await fetchWorkflowEngineHealth());
      } catch {
        /* settings saved; health chip will refresh on next open */
      }
    } catch (err) {
      toast.error('Could not update engine state', { description: (err as Error).message });
    } finally {
      setSavingState(null);
    }
  };

  const handleStateClick = (nextState: EngineState) => {
    if (
      !savedConfig ||
      !canAdmin ||
      savingState !== null ||
      savingSettings ||
      savedConfig.state === nextState
    ) {
      return;
    }
    if (nextState === 'enabled') {
      void applyEngineState('enabled');
    } else {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPendingState(nextState);
    }
  };

  const confirmStateChange = () => {
    if (!pendingState) return;
    const target = pendingState;
    setPendingState(null);
    void applyEngineState(target);
  };

  const saveExecutionSettings = async () => {
    if (!draft || !savedConfig || !canAdmin || savingState !== null) return;
    setSavingSettings(true);
    try {
      const updated = await saveWorkflowSettings(
        toAdminConfigPut({ ...draft, state: savedConfig.state }),
      );
      setSavedConfig(updated);
      setDraft(updated);
      toast.success('Engine execution settings saved');
      try {
        setHealth(await fetchWorkflowEngineHealth());
      } catch {
        /* settings saved; health chip can stay as-is */
      }
    } catch (err) {
      toast.error('Save failed', { description: (err as Error).message });
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading && !savedConfig) {
    return (
      <div className="flex items-center gap-2 p-6 text-xs text-slate-400" data-testid="workflow-engine">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading engine settings…
      </div>
    );
  }

  if (loadError && !savedConfig) {
    return (
      <div className="p-6" data-testid="workflow-engine">
        <div className="max-w-lg rounded-xl border border-rose-500/40 bg-rose-950/30 p-4 text-xs text-rose-100">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            Could not load workflow engine settings
          </div>
          <p className="mt-1.5 text-rose-200/80">{loadError}</p>
          <button
            type="button"
            data-testid="workflow-engine-retry"
            onClick={() => void load()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-rose-400/40 bg-rose-900/40 px-3 py-1.5 text-xs font-semibold text-rose-100 transition hover:bg-rose-900/70"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!savedConfig || !draft) return <div data-testid="workflow-engine" />;

  const dirty = isExecutionDirty(savedConfig, draft);
  const patchDraft = (next: Partial<WorkflowEngineConfig>) => setDraft({ ...draft, ...next });

  const renderStatusBadge = () => {
    if (!health) {
      return (
        <span
          data-testid="workflow-engine-health"
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
          Checking engine status…
        </span>
      );
    }
    if (!health.ok) {
      return (
        <span
          data-testid="workflow-engine-health"
          className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/40 px-2.5 py-1 text-xs font-medium text-rose-200"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          Engine offline{health.error ? ` · ${health.error}` : ''}
        </span>
      );
    }
    if (savedConfig.state === 'enabled') {
      return (
        <span
          data-testid="workflow-engine-health"
          className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1 text-xs font-medium text-emerald-200"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          Running — accepting new runs
        </span>
      );
    }
    if (savedConfig.state === 'draining') {
      return (
        <span
          data-testid="workflow-engine-health"
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-950/40 px-2.5 py-1 text-xs font-medium text-amber-200"
        >
          <PauseCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          Draining — finishing active runs, blocking new ones
        </span>
      );
    }
    return (
      <span
        data-testid="workflow-engine-health"
        className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/30 px-2.5 py-1 text-xs font-medium text-rose-200"
      >
        <PowerOff className="h-3.5 w-3.5 shrink-0 text-rose-400" />
        Disabled — not accepting new runs
      </span>
    );
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 md:p-6"
      data-testid="workflow-engine"
    >
      {!canAdmin && (
        <div
          data-testid="workflow-engine-readonly"
          className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900/70 px-3.5 py-2.5 text-xs text-slate-300"
        >
          <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span>
            Read-only view — changing engine state or execution settings requires the{' '}
            <code className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[11px]">workflow.admin</code>{' '}
            permission.
          </span>
        </div>
      )}

      <section className="max-w-3xl rounded-xl border border-slate-800 bg-slate-950/60 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Settings2 className="h-4 w-4 text-slate-400" />
              Engine state
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Controls whether the in-process workflow engine accepts new runs. Changes take effect immediately.
            </p>
          </div>
          {renderStatusBadge()}
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-3" role="group" aria-label="Engine state">
          {STATE_OPTIONS.map((opt) => {
            const active = savedConfig.state === opt.id;
            const busy = savingState === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`workflow-engine-${opt.id}`}
                aria-pressed={active}
                disabled={!canAdmin || savingState !== null || savingSettings}
                title={canAdmin ? undefined : 'Changing engine state needs the workflow admin permission'}
                onClick={() => handleStateClick(opt.id)}
                className={`flex flex-col items-start gap-1 rounded-lg border px-3.5 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? opt.activeCls
                    : 'border-slate-700 bg-slate-900/80 text-slate-300 hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {opt.label}
                </span>
                <span className="text-[11px] font-normal opacity-80">{opt.description}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="max-w-3xl rounded-xl border border-slate-800 bg-slate-950/60 p-5">
        <div className="mb-1 text-sm font-semibold text-slate-100">Execution &amp; logging</div>
        <p className="mb-4 text-xs text-slate-400">
          Configure concurrency limits, overlap behavior for scheduled workflows, and additional run event sinks.
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className={sectionLabelCls}>Max parallel runs</span>
            <input
              type="number"
              min={1}
              max={64}
              disabled={!canAdmin || savingSettings}
              data-testid="workflow-engine-max-parallel"
              value={draft.maxParallel}
              onChange={(e) =>
                patchDraft({ maxParallel: Math.min(64, Math.max(1, Number(e.target.value) || 1)) })
              }
              className={FIELD_CLS}
            />
            <span className="text-[11px] text-slate-500">
              Maximum workflow runs executing at the same time (1–64).
            </span>
          </label>

          <label className="flex flex-col gap-1">
            <span className={sectionLabelCls}>When a scheduled run overlaps</span>
            <select
              disabled={!canAdmin || savingSettings}
              data-testid="workflow-engine-overlap"
              value={draft.onOverlap}
              onChange={(e) => patchDraft({ onOverlap: e.target.value as OverlapPolicy })}
              className={FIELD_CLS}
            >
              {OVERLAP_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <span className="text-[11px] text-slate-500">
              What happens if a trigger fires while a previous run is still executing.
            </span>
          </label>
        </div>

        <div className="mt-5 border-t border-slate-800 pt-4">
          <div className="mb-1 text-xs font-semibold text-slate-200">Run event sinks</div>
          <p className="mb-3 text-[11px] text-slate-500">
            Optional destinations where run events are copied besides the engine&apos;s own event store.
          </p>
          <ul className="space-y-2">
            {draft.sinks.map((sink, idx) => {
              const meta = SINK_META[sink.kind] ?? { label: sink.kind, placeholder: 'Target path or destination' };
              return (
                <li
                  key={sink.kind}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2"
                >
                  <label className="flex min-w-[10rem] items-center gap-2 text-xs font-semibold text-slate-200">
                    <input
                      type="checkbox"
                      disabled={!canAdmin || savingSettings}
                      data-testid={`workflow-sink-${sink.kind}`}
                      checked={sink.enabled}
                      onChange={(e) =>
                        patchDraft({
                          sinks: draft.sinks.map((s, i) =>
                            i === idx ? { ...s, enabled: e.target.checked } : s,
                          ),
                        })
                      }
                    />
                    {meta.label}
                  </label>
                  <input
                    data-testid={`workflow-engine-target-${sink.kind}`}
                    disabled={!canAdmin || savingSettings || !sink.enabled}
                    value={sink.target ?? ''}
                    placeholder={meta.placeholder}
                    onChange={(e) =>
                      patchDraft({
                        sinks: draft.sinks.map((s, i) =>
                          i === idx ? { ...s, target: e.target.value } : s,
                        ),
                      })
                    }
                    className="min-w-[16rem] flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-[11px] text-slate-300 outline-none accent-focus disabled:cursor-not-allowed disabled:opacity-45"
                  />
                </li>
              );
            })}
          </ul>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-3 border-t border-slate-800 pt-4">
          {dirty && (
            <span
              data-testid="workflow-engine-unsaved"
              className="rounded-md border border-amber-500/40 bg-amber-950/40 px-2 py-0.5 text-[11px] font-medium text-amber-200"
            >
              Unsaved changes
            </span>
          )}
          <button
            type="button"
            data-testid="workflow-engine-save"
            disabled={!dirty || savingSettings || savingState !== null || !canAdmin}
            title={
              !canAdmin
                ? 'Changing engine settings needs the workflow admin permission'
                : !dirty
                  ? 'No unsaved execution settings'
                  : undefined
            }
            onClick={() => void saveExecutionSettings()}
            className="accent-grad on-accent-fg inline-flex items-center gap-1.5 rounded-md border border-transparent px-3.5 py-1.5 text-xs font-semibold transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {savingSettings ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {savingSettings ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </section>

      {pendingState &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
            onClick={() => setPendingState(null)}
          >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="workflow-engine-confirm-title"
            className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                className={`mt-0.5 h-5 w-5 shrink-0 ${
                  pendingState === 'disabled' ? 'text-rose-400' : 'text-amber-400'
                }`}
              />
              <div>
                <h3
                  id="workflow-engine-confirm-title"
                  className="text-sm font-semibold text-slate-100"
                >
                  {pendingState === 'disabled'
                    ? 'Disable the workflow engine?'
                    : 'Drain the workflow engine?'}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                  {pendingState === 'disabled'
                    ? 'New manual, scheduled, and webhook runs will be blocked immediately until you re-enable the engine.'
                    : 'Workflows already running will finish normally, but new manual, scheduled, and webhook runs will be blocked until you re-enable the engine.'}
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                ref={confirmCancelRef}
                type="button"
                data-testid="workflow-engine-confirm-cancel"
                onClick={() => setPendingState(null)}
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="workflow-engine-confirm-apply"
                onClick={confirmStateChange}
                className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
                  pendingState === 'disabled'
                    ? 'border-rose-500/50 bg-rose-600 text-white hover:bg-rose-500'
                    : 'border-amber-500/50 bg-amber-600 text-white hover:bg-amber-500'
                }`}
              >
                {pendingState === 'disabled' ? 'Disable engine' : 'Start draining'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
