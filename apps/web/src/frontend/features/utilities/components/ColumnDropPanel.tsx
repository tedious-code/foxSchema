/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Utilities → Drop Column. The server scans what depends on the column; the
 * plan made from it either stops, saying what needs a decision, or shows the
 * ordered SQL and its rollback. Running goes through `/sql/execute`, confirmed
 * by Safe mode, after a second scan: a plan is only as good as the moment it
 * was made. "Nothing found" is never shown as "safe".
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Loader2, Play, RefreshCw, SquareTerminal } from 'lucide-react';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from '@/features/sql-editor/state';
import { useUiStore } from '@/platform/uiStore';
import { useAuthStore } from '@/platform/authStore';
import { toast } from '@/platform/toastStore';
import { writeClipboard } from '@/shared/utils/clipboard';
import { executeSql } from '@/shared/api/sqlApi';
import { fetchColumnDependencies } from '@/shared/api/schemaApi';
import {
  columnDropUnsupported,
  dialectSupportsColumnDrop,
  planColumnDrop,
  type ColumnDropAction,
  type ColumnDropItem,
  type ColumnDropObjectKind,
  type ColumnDropScan,
} from '@/shared/lib/column-drop';
import { splitSqlStatements } from '@/shared/lib/sql-splitter';
import { needsSessionPassword } from '@/shared/lib/provider-settings';
import { sectionLabelCls } from '@/shared/components/surfaces';
import { ColumnReferences } from './ColumnReferences';
import type { ColumnDependent } from '@/shared/lib/column-change';
import type { TableSchema } from '@/shared/lib/types';

interface Props {
  /** The credential picked in the Utilities header; none while nothing is saved. */
  lockedConnectionId?: string;
}

/** Only for the two pickers. What depends on the column comes from the scan. */
const SCOPE = ['TABLE', 'VIEW', 'MQT', 'PROCEDURE', 'FUNCTION'] as const;

const KIND_LABEL: Record<ColumnDropObjectKind, string> = {
  'primary-key': 'Primary key',
  unique: 'Unique constraint',
  check: 'Check constraint',
  default: 'Default',
  'foreign-key': 'Foreign key',
  'inbound-foreign-key': 'Foreign key to this column',
  index: 'Index',
  'generated-column': 'Generated column',
  sequence: 'Sequence',
  statistics: 'Statistics',
  view: 'View',
  'materialized-view': 'Materialized view',
  trigger: 'Trigger',
  function: 'Function',
  procedure: 'Procedure',
  event: 'Event',
  policy: 'Row policy',
  other: 'Other',
};

const ACTION: Record<ColumnDropAction, { label: string; cls: string }> = {
  block: { label: 'Needs a decision', cls: 'text-rose-300' },
  review: { label: 'Read it first', cls: 'text-amber-200' },
  rebuild: { label: 'Rebuilt', cls: 'text-sky-300' },
  drop: { label: 'Dropped', cls: 'text-slate-300' },
};

const TEXT_KINDS: Partial<Record<ColumnDropObjectKind, ColumnDependent['objectType']>> = {
  view: 'VIEW',
  function: 'FUNCTION',
  procedure: 'PROCEDURE',
  trigger: 'TRIGGER',
  event: 'EVENT',
};

const labelOf = (i: ColumnDropItem) => (i.schema ? `${i.schema}.${i.name}` : i.name);

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1.5 text-[13px] text-slate-100 outline-none accent-focus';

const CopyButton: React.FC<{ text: string; testId: string; label: string }> = ({ text, testId, label }) => {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={() => {
        void writeClipboard(text).then((ok) => {
          if (ok) {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          } else {
            toast({ tone: 'warning', title: 'Copy failed' });
          }
        });
      }}
      className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-300 hover:border-slate-500"
    >
      {done ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {done ? 'Copied' : label}
    </button>
  );
};

export const ColumnDropPanel: React.FC<Props> = ({ lockedConnectionId = '' }) => {
  const connections = useSyncStore((s) => s.connections);
  const ensureSchema = useSqlEditorStore((s) => s.ensureSchema);
  const unlockConnection = useSqlEditorStore((s) => s.unlockConnection);
  const sessionPasswords = useSqlEditorStore((s) => s.sessionPasswords);
  const schemaCache = useSqlEditorStore((s) => s.schemaCache);
  const safeMode = useSqlEditorStore((s) => s.safeMode);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const canEditDdl = useAuthStore((s) => s.can('editor.ddl'));

  const [tableName, setTableName] = useState('');
  const [columnName, setColumnName] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scan, setScan] = useState<ColumnDropScan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  /** The newest scan asked for: an answer to an older one is dropped. */
  const latest = useRef(0);

  const conn = connections.find((c) => c.id === lockedConnectionId) ?? null;
  const supported = Boolean(conn && dialectSupportsColumnDrop(conn.dialect));
  const needsPassword = Boolean(conn && needsSessionPassword(conn, sessionPasswords[lockedConnectionId]));
  const password = sessionPasswords[lockedConnectionId] || undefined;
  const schema = conn?.schema?.trim() || undefined;
  const cache = lockedConnectionId ? schemaCache[lockedConnectionId] : undefined;
  const tables: TableSchema[] = useMemo(
    () => (cache?.tables ?? []).filter((t) => t.objectType === 'TABLE').sort((a, b) => a.name.localeCompare(b.name)),
    [cache?.tables]
  );
  const columns = tables.find((t) => t.name === tableName)?.columns ?? [];

  const load = useCallback(
    async (force = false) => {
      if (!lockedConnectionId) return;
      setLoading(true);
      setLoadError(null);
      try {
        await ensureSchema(lockedConnectionId, { scope: SCOPE, force });
        const entry = useSqlEditorStore.getState().schemaCache[lockedConnectionId];
        if (entry?.status === 'error') setLoadError(entry.error || 'Could not load the schema');
      } catch (e: unknown) {
        setLoadError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [lockedConnectionId, ensureSchema]
  );

  useEffect(() => {
    setTableName('');
    setColumnName('');
    if (supported && !needsPassword) void load();
    // Reload when the credential changes, or once its password is given.
  }, [lockedConnectionId, supported, needsPassword, load]);

  const fetchScan = useCallback(
    () => fetchColumnDependencies({ connectionId: lockedConnectionId, password }, { table: tableName, column: columnName, schema }),
    [lockedConnectionId, password, tableName, columnName, schema]
  );

  const runScan = useCallback(async () => {
    const mine = ++latest.current;
    setScan(null);
    setScanError(null);
    setReviewed(false);
    setConfirming(false);
    setRunError(null);
    if (!tableName || !columnName) {
      setScanning(false);
      return;
    }
    setRunStatus(null);
    setScanning(true);
    try {
      const found = await fetchScan();
      if (latest.current === mine) setScan(found);
    } catch (e: unknown) {
      if (latest.current === mine) setScanError(e instanceof Error ? e.message : String(e));
    } finally {
      if (latest.current === mine) setScanning(false);
    }
  }, [fetchScan, tableName, columnName]);

  useEffect(() => {
    const scans = latest;
    void runScan();
    // A scan still running belongs to the choice being left.
    return () => {
      scans.current++;
    };
  }, [runScan]);

  const plan = useMemo(() => (scan ? planColumnDrop(scan) : null), [scan]);
  const dependents: ColumnDependent[] = (plan?.items ?? []).flatMap((i) => {
    const objectType = TEXT_KINDS[i.kind];
    if (!objectType || !i.references?.length) return [];
    return [{ name: labelOf(i), objectType, definition: i.definition ?? '', references: i.references }];
  });
  const readyToRun = Boolean(plan?.ok && (!plan.needsReview || reviewed));

  const execute = useCallback(async () => {
    if (!plan?.ok || !scan) return;
    setRunning(true);
    setConfirming(false);
    setRunError(null);
    const dropped = `${tableName}.${columnName}`;
    try {
      // Someone may have added a view or an index since the scan on screen.
      const now = await fetchScan();
      if (JSON.stringify(now) !== JSON.stringify(scan)) {
        setScan(now);
        setReviewed(false);
        setRunError('What depends on the column has changed since the scan, so nothing was run. Check the new list, then run again.');
        return;
      }
      const statements = plan.steps.flatMap((step) =>
        splitSqlStatements(step.sql, [scan.dialect])
          .map((s) => ({ title: step.title, sql: s.text.trim() }))
          .filter((s) => s.sql)
      );
      const { results } = await executeSql(
        { connectionId: lockedConnectionId, password, schema },
        statements.map((s) => s.sql),
        undefined,
        undefined,
        undefined,
        { stopOnError: true, transaction: plan.transaction }
      );
      const at = results.findIndex((r) => !r.ok);
      const failed = results[at];
      if (failed && !failed.ok) throw new Error(`${statements[at]?.title ?? 'The drop'}: ${failed.error} Nothing was changed.`);
      await load(true);
      setColumnName('');
      setRunStatus(`Dropped ${dropped}.`);
    } catch (e: unknown) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, [plan, scan, tableName, columnName, fetchScan, lockedConnectionId, password, schema, load]);

  const askOrRun = () => {
    if (!readyToRun) return;
    if (safeMode) setConfirming(true);
    else void execute();
  };

  if (conn && !supported) {
    return (
      <div className="p-5" data-testid="column-drop-panel">
        <p className="text-[12px] text-slate-400" data-testid="column-drop-unsupported">
          {columnDropUnsupported(conn.dialect)}
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5" data-testid="column-drop-panel">
      {needsPassword && (
        <div className="flex items-end gap-2">
          <label className="block flex-1">
            <span className={sectionLabelCls}>Session password</span>
            <input
              data-testid="column-drop-password"
              type="password"
              value={passwordDraft}
              onChange={(e) => setPasswordDraft(e.target.value)}
              className={inputCls}
            />
          </label>
          <button
            type="button"
            data-testid="column-drop-unlock"
            onClick={() => {
              if (!passwordDraft.trim()) return;
              unlockConnection(lockedConnectionId, passwordDraft);
              setPasswordDraft('');
            }}
            className="rounded-lg border border-slate-600 px-3 py-1.5 text-[12px] font-bold text-slate-200"
          >
            Unlock
          </button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={sectionLabelCls}>Table</span>
          <select
            data-testid="column-drop-table"
            value={tableName}
            disabled={running}
            onChange={(e) => {
              setTableName(e.target.value);
              setColumnName('');
              setRunStatus(null);
            }}
            className={inputCls}
          >
            <option value="">{loading ? 'Loading…' : 'Pick a table'}</option>
            {tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={sectionLabelCls}>Column</span>
          <select
            data-testid="column-drop-column"
            value={columnName}
            disabled={!tableName || running}
            onChange={(e) => setColumnName(e.target.value)}
            className={inputCls}
          >
            <option value="">Pick a column</option>
            {columns.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} · {c.type}
              </option>
            ))}
          </select>
        </label>
      </div>

      {(loadError || scanError) && (
        <p className="text-[12px] text-rose-300" data-testid="column-drop-load-error">
          {loadError ?? scanError}
        </p>
      )}

      {!columnName && !loadError && !runStatus && (
        <p className="text-[12px] text-slate-500" data-testid="column-drop-hint">
          Pick a table and a column. Fox scans what depends on it, then shows the SQL that drops it in order. Nothing is
          dropped with CASCADE.
        </p>
      )}

      {runStatus && !runError && (
        <p className="text-[12px] text-emerald-300" data-testid="column-drop-run-status">
          {runStatus}
        </p>
      )}

      {scanning && (
        <p className="flex items-center gap-1.5 text-[12px] text-slate-500" data-testid="column-drop-scanning">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Scanning what depends on {columnName}…
        </p>
      )}

      {plan && !plan.ok && (
        <p
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200"
          data-testid="column-drop-refused"
        >
          {plan.error}
        </p>
      )}

      {plan && (
        <section data-testid="column-drop-impact">
          <div className="flex items-center gap-2">
            <h2 className={`${sectionLabelCls} flex-1`}>What depends on {columnName}</h2>
            <button
              type="button"
              data-testid="column-drop-rescan"
              disabled={running}
              onClick={() => void runScan()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-300 hover:border-slate-500 disabled:opacity-40"
            >
              <RefreshCw className="h-3 w-3" /> Scan again
            </button>
          </div>
          {plan.items.length === 0 ? (
            <p className="mt-1 text-[12px] text-slate-300" data-testid="column-drop-none">
              Fox found nothing that depends on it. That is not proof: see what the scan cannot see, below.
            </p>
          ) : (
            <ul className="mt-1 divide-y divide-slate-800 rounded-lg border border-slate-800 text-[12px]">
              {plan.items.map((i, n) => (
                <li
                  key={`${i.kind}-${i.table ?? ''}-${labelOf(i)}-${n}`}
                  className="px-3 py-2"
                  data-testid="column-drop-item"
                  data-action={i.action}
                >
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-slate-400">{KIND_LABEL[i.kind]}</span>
                    {i.name && <code className="break-all text-slate-100">{labelOf(i)}</code>}
                    <span className={`font-bold ${ACTION[i.action].cls}`}>{ACTION[i.action].label}</span>
                    <span className="text-slate-500">
                      {i.certain ? 'Certain: from the catalog' : 'Possible: found by reading its text'}
                    </span>
                  </div>
                  <p className="text-slate-300">{i.effect}</p>
                  {i.detail && <p className="break-words font-mono text-[11px] text-slate-500">{i.detail}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {dependents.length > 0 && <ColumnReferences dependents={dependents} column={columnName} />}

      {plan && (
        <section className="text-[12px]" data-testid="column-drop-unseen">
          {plan.gaps.length > 0 && (
            <div
              className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-amber-200"
              data-testid="column-drop-gaps"
            >
              <p className="font-bold">Fox could not check everything here:</p>
              <ul className="list-disc pl-4">
                {plan.gaps.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            </div>
          )}
          <h2 className={sectionLabelCls}>What the scan cannot see</h2>
          <ul className="mt-1 list-disc pl-4 text-slate-400">
            {plan.limits.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </section>
      )}

      {plan?.ok && (
        <>
          <ul
            className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[12px] text-amber-200"
            data-testid="column-drop-warnings"
          >
            {plan.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>

          {plan.needsReview && (
            <label className="flex items-start gap-2 text-[12px] text-slate-200">
              <input
                type="checkbox"
                data-testid="column-drop-reviewed"
                checked={reviewed}
                onChange={(e) => {
                  setReviewed(e.target.checked);
                  setConfirming(false);
                }}
                className="mt-0.5 h-3.5 w-3.5"
              />
              I have read the possible matches above, and they can live without {columnName}.
            </label>
          )}

          <section className="space-y-3" data-testid="column-drop-steps">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={`${sectionLabelCls} flex-1`}>
                {plan.steps.length} {plan.steps.length === 1 ? 'step' : 'steps'}, all or nothing
              </h2>
              <CopyButton text={plan.script} testId="column-drop-copy-all" label="Copy all" />
              {confirming ? (
                <span className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="column-drop-confirm"
                    onClick={() => void execute()}
                    className="rounded-md bg-amber-400 px-2 py-1 text-[11px] font-bold on-accent-fg"
                  >
                    Confirm: drop {tableName}.{columnName} and its data
                  </button>
                  <button
                    type="button"
                    data-testid="column-drop-confirm-cancel"
                    onClick={() => setConfirming(false)}
                    className="rounded-md border border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-300"
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  data-testid="column-drop-run"
                  disabled={!canEditDdl || running || needsPassword || !readyToRun}
                  title={
                    !canEditDdl
                      ? 'Requires Change schema permission (Access control).'
                      : readyToRun
                        ? undefined
                        : 'Read the possible matches and tick the box first.'
                  }
                  onClick={askOrRun}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-700/60 bg-emerald-950/40 px-2 py-1 text-[11px] font-bold text-emerald-200 hover:border-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {running ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                  {running ? 'Running…' : 'Run'}
                </button>
              )}
              <button
                type="button"
                data-testid="column-drop-open-editor"
                onClick={() => {
                  // A tab of its own, run against this connection only.
                  const editor = useSqlEditorStore.getState();
                  editor.addTab();
                  editor.setSql(plan.script);
                  editor.renameTab(useSqlEditorStore.getState().activeTabId, `Drop ${tableName}.${columnName}`);
                  editor.selectOnlyConnection(lockedConnectionId);
                  setActiveView('sqlEditor');
                }}
                className="inline-flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-[11px] font-bold text-slate-200"
              >
                <SquareTerminal className="h-3 w-3" /> Open in editor
              </button>
            </div>

            {plan.steps.map((step, index) => (
              <article
                key={`${index}-${step.title}`}
                className="rounded-lg border border-slate-800 bg-slate-900/40"
                data-testid={`column-drop-step-${index + 1}`}
              >
                <header className="border-b border-slate-800 px-3 py-2 text-[12px] font-bold text-slate-100">
                  {index + 1}. {step.title}
                </header>
                <pre className="overflow-x-auto px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-200">{step.sql}</pre>
                {step.note && <p className="px-3 pb-2 text-[11px] text-slate-500">{step.note}</p>}
              </article>
            ))}
          </section>

          <section className="rounded-lg border border-slate-800 bg-slate-900/40" data-testid="column-drop-rollback">
            <header className="flex items-center gap-2 border-b border-slate-800 px-3 py-2">
              <span className="flex-1 text-[12px] font-bold text-slate-100">Rollback: structure only, not the data</span>
              <CopyButton text={plan.rollback} testId="column-drop-copy-rollback" label="Copy rollback" />
            </header>
            <pre className="overflow-x-auto px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-200">{plan.rollback}</pre>
          </section>
        </>
      )}

      {runError && (
        <p className="text-[12px] text-rose-300" data-testid="column-drop-run-error">
          {runError}
        </p>
      )}
    </div>
  );
};
