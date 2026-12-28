/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Utilities -> DBA Health Scorecard: one-click read-only audit fanning out
 * existing DBA probes and exporting secret-free Markdown / JSON / HTML reports.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Download,
  Loader2,
  MinusCircle,
  Play,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  dialectSupportsDbaUtility,
  dialectSupportsIndexFragmentation,
  dialectSupportsSessionLocks,
  dialectSupportsTableMaintenance,
} from '@foxschema/ui-shared';
import {
  fetchDbaUtility,
  fetchEarlyWarnings,
  fetchIndexFragmentationBatch,
  fetchSessionLocks,
  fetchTableHealth,
  loadSchema,
  type DbaUtilityResponse,
  type SessionLocksResponse,
  type TableHealthResponse,
} from '@/shared/api/schemaApi';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from '@/features/sql-editor/state';
import { AskAiButton } from '@/features/assistant';
import { toast } from '@/platform/toastStore';
import { writeClipboard } from '@/shared/utils/clipboard';
import { needsSessionPassword } from '@/shared/lib/passwordPrompt';
import { sectionLabelCls } from '@/shared/components/surfaces';
import { connectionOptionLabel } from '@/shared/lib/dialectLabel';
import {
  collectScorecardIndexes,
  computeDbaHealthScorecard,
  describeScoreBasis,
  exportScorecardHtml,
  exportScorecardJson,
  exportScorecardMarkdown,
  type DbaHealthScorecardReport,
  type ScorecardCheckId,
  type ScorecardIndexInput,
  type ScorecardSeverity,
} from '../lib/dbaHealthScorecard';

interface Props {
  open: boolean;
  onClose?: () => void;
  /** Dock in the Utilities workspace (no overlay). */
  embedded?: boolean;
  /** Workspace credential — hides this form's picker. */
  lockedConnectionId?: string;
}

const LS_CONN = 'foxschema-utilities-scorecard-connection';
const MAX_BATCH_TABLES = 80;

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'database'
  );
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function ScoreRing({ score }: { score: number | null }) {
  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  // No check ran: an empty ring, never a full one.
  const clamped = score === null ? 0 : Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;

  const strokeCls =
    score === null
      ? 'stroke-slate-700'
      : clamped >= 80
      ? 'stroke-emerald-400'
      : clamped >= 50
        ? 'stroke-amber-400'
        : 'stroke-rose-400';
  const textCls =
    score === null
      ? 'text-slate-400'
      : clamped >= 80
      ? 'text-emerald-300'
      : clamped >= 50
        ? 'text-amber-300'
        : 'text-rose-300';

  return (
    <div
      className="relative inline-flex h-24 w-24 shrink-0 items-center justify-center"
      data-testid="dba-scorecard-score-ring"
    >
      <svg className="h-24 w-24 -rotate-90" viewBox="0 0 96 96" aria-hidden="true">
        <circle
          cx="48"
          cy="48"
          r={radius}
          fill="none"
          strokeWidth="8"
          className="stroke-slate-800"
        />
        <circle
          cx="48"
          cy="48"
          r={radius}
          fill="none"
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className={strokeCls}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className={`text-2xl font-extrabold tabular-nums leading-none ${textCls}`}>
          {score === null ? '—' : clamped}
        </span>
        <span className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
          {score === null ? 'not scored' : '/ 100'}
        </span>
      </div>
    </div>
  );
}

const SEVERITY_BADGE: Record<
  ScorecardSeverity,
  { label: string; cls: string; icon: React.ReactNode }
> = {
  critical: {
    label: 'Critical',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
    icon: <AlertCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />,
  },
  warning: {
    label: 'Warning',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
    icon: <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />,
  },
  healthy: {
    label: 'Healthy',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    icon: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />,
  },
  skipped: {
    label: 'Skipped',
    cls: 'border-slate-700 bg-slate-800/70 text-slate-300',
    icon: <MinusCircle className="h-3.5 w-3.5 text-slate-400 shrink-0" />,
  },
};

export const DbaHealthScorecardModal: React.FC<Props> = ({
  open,
  onClose,
  embedded = false,
  lockedConnectionId,
}) => {
  const connections = useSyncStore((s) => s.connections);
  const unlockConnection = useSqlEditorStore((s) => s.unlockConnection);
  const sessionPasswords = useSqlEditorStore((s) => s.sessionPasswords);

  const [connectionId, setConnectionId] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DbaHealthScorecardReport | null>(null);
  const [expandedChecks, setExpandedChecks] = useState<Set<ScorecardCheckId>>(() => new Set());
  const [copiedNotice, setCopiedNotice] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const cancelInFlight = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
  }, []);

  useEffect(() => {
    cancelInFlight();
    if (!open) {
      return;
    }
    const saved = localStorage.getItem(LS_CONN) || '';
    const fallback = connections[0]?.id || '';
    const next = lockedConnectionId
      ? lockedConnectionId
      : connections.some((c) => c.id === saved)
        ? saved
        : fallback;
    setConnectionId(next);
    setError(null);
    setReport(null);
    setExpandedChecks(new Set());
    setPasswordDraft('');
    setCopiedNotice(false);
  }, [open, connections, lockedConnectionId, cancelInFlight]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const conn = connections.find((c) => c.id === connectionId) || null;
  const needsPassword = Boolean(
    conn && needsSessionPassword(conn, sessionPasswords[connectionId]),
  );

  const unlock = () => {
    if (!connectionId || !passwordDraft.trim()) return;
    unlockConnection(connectionId, passwordDraft.trim());
    setPasswordDraft('');
    setError(null);
  };

  const runAudit = useCallback(async () => {
    if (!connectionId || !conn) {
      setError('Select a connection first.');
      return;
    }
    if (needsPassword) {
      setError('Unlock the connection password first.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRunning(true);
    setError(null);
    setCopiedNotice(false);

    try {
      if (controller.signal.aborted) return;
      localStorage.setItem(LS_CONN, connectionId);

      const password = sessionPasswords[connectionId];
      const ref = { connectionId, password };
      const schema = conn.schema;
      const dialect = conn.dialect;

      const poolSupport = dialectSupportsDbaUtility(dialect, 'pool');
      const sessionsSupport = dialectSupportsDbaUtility(dialect, 'sessions');
      const systemSupport = dialectSupportsDbaUtility(dialect, 'system');
      const sizesSupport = dialectSupportsDbaUtility(dialect, 'sizes');
      const lockSupport = dialectSupportsSessionLocks(dialect);
      const healthSupport = dialectSupportsTableMaintenance(dialect);
      const indexSupport = dialectSupportsIndexFragmentation(dialect);

      const skipReasons: Partial<Record<ScorecardCheckId, string>> = {};

      const poolPromise = poolSupport.query
        ? fetchDbaUtility(ref, { kind: 'pool', schema })
        : Promise.resolve(null);
      if (!poolSupport.query) skipReasons['connection-pool'] = poolSupport.hint;

      const sessionsPromise = sessionsSupport.query
        ? fetchDbaUtility(ref, { kind: 'sessions', schema })
        : Promise.resolve(null);
      if (!sessionsSupport.query) skipReasons['idle-in-transaction'] = sessionsSupport.hint;

      const systemPromise = systemSupport.query
        ? fetchDbaUtility(ref, { kind: 'system', schema })
        : Promise.resolve(null);

      const locksPromise = lockSupport.supported
        ? fetchSessionLocks(ref, { schema })
        : Promise.resolve(null);
      if (!lockSupport.supported) skipReasons['blocking-locks'] = lockSupport.hint;

      const healthPromise = healthSupport.canInspectHealth
        ? fetchTableHealth(ref, { schema })
        : Promise.resolve(null);
      if (!healthSupport.canInspectHealth) skipReasons['table-bloat'] = healthSupport.hint;

      const indexPromise: Promise<ScorecardIndexInput[] | null> = indexSupport.query
        ? (async () => {
            const loaded = await loadSchema(ref, ['TABLE']);
            const tablesWithIndexes = (loaded.tables ?? [])
              .filter((t) => (t.indices?.length ?? 0) > 0)
              .slice(0, MAX_BATCH_TABLES);
            if (tablesWithIndexes.length === 0) return [];
            const [batchResult, sizesResult] = await Promise.allSettled([
              fetchIndexFragmentationBatch(ref, {
                tables: tablesWithIndexes.map((t) => t.name),
                schema,
              }),
              sizesSupport.query
                ? fetchDbaUtility(ref, { kind: 'sizes', schema })
                : Promise.resolve(null),
            ]);
            if (batchResult.status !== 'fulfilled') {
              throw batchResult.reason;
            }
            const sizes =
              sizesResult.status === 'fulfilled' ? sizesResult.value?.sizes ?? null : null;
            return collectScorecardIndexes(tablesWithIndexes, batchResult.value, sizes);
          })()
        : Promise.resolve(null);
      if (!indexSupport.query) skipReasons['unused-indexes'] = indexSupport.hint;

      const [poolRes, sessionsRes, systemRes, locksRes, healthRes, indexesRes, warningsRes] =
        await Promise.allSettled([
          poolPromise,
          sessionsPromise,
          systemPromise,
          locksPromise,
          healthPromise,
          indexPromise,
          fetchEarlyWarnings(ref, { schema }),
        ]);

      if (controller.signal.aborted) return;

      let pool: DbaUtilityResponse['pool'] | null = null;
      if (poolRes.status === 'fulfilled') {
        pool = poolRes.value?.pool ?? null;
      } else {
        skipReasons['connection-pool'] =
          poolRes.reason instanceof Error ? poolRes.reason.message : 'Pool probe unavailable.';
      }

      let sessions: DbaUtilityResponse['sessions'] | null = null;
      if (sessionsRes.status === 'fulfilled') {
        sessions = sessionsRes.value?.sessions ?? null;
      } else {
        skipReasons['idle-in-transaction'] =
          sessionsRes.reason instanceof Error
            ? sessionsRes.reason.message
            : 'Sessions probe unavailable.';
      }

      const system: DbaUtilityResponse['system'] | null =
        systemRes.status === 'fulfilled' ? (systemRes.value?.system ?? null) : null;

      let locks: SessionLocksResponse | null = null;
      if (locksRes.status === 'fulfilled') {
        locks = locksRes.value;
      } else {
        skipReasons['blocking-locks'] =
          locksRes.reason instanceof Error ? locksRes.reason.message : 'Lock probe unavailable.';
      }

      let tableHealth: TableHealthResponse | null = null;
      if (healthRes.status === 'fulfilled') {
        tableHealth = healthRes.value;
      } else {
        skipReasons['table-bloat'] =
          healthRes.reason instanceof Error
            ? healthRes.reason.message
            : 'Table health probe unavailable.';
      }

      let indexes: ScorecardIndexInput[] | null = null;
      if (indexesRes.status === 'fulfilled') {
        indexes = indexesRes.value;
      } else {
        skipReasons['unused-indexes'] =
          indexesRes.reason instanceof Error
            ? indexesRes.reason.message
            : 'Index usage probe unavailable.';
      }

      const nextReport = computeDbaHealthScorecard({
        connectionLabel: conn.name || conn.dialect,
        dialect: conn.dialect,
        pool,
        sessions,
        locks,
        system,
        tableHealth,
        indexes,
        earlyWarnings: warningsRes.status === 'fulfilled' ? warningsRes.value : null,
        earlyWarningsError:
          warningsRes.status === 'rejected' && warningsRes.reason instanceof Error ? warningsRes.reason.message : undefined,
        skipReasons,
      });

      setReport(nextReport);
      setExpandedChecks(
        new Set(
          nextReport.checks
            .filter((c) => c.severity === 'critical' || c.severity === 'warning')
            .map((c) => c.id),
        ),
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Health audit failed.');
    } finally {
      if (!controller.signal.aborted) {
        setRunning(false);
      }
    }
  }, [connectionId, conn, needsPassword, sessionPasswords]);

  const toggleCheck = (id: ScorecardCheckId) => {
    setExpandedChecks((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExport = (format: 'md' | 'json' | 'html') => {
    if (!report) return;
    const base = `foxschema-health-scorecard-${slugify(report.connectionLabel)}`;
    if (format === 'md') {
      downloadTextFile(`${base}.md`, exportScorecardMarkdown(report), 'text/markdown;charset=utf-8');
    } else if (format === 'json') {
      downloadTextFile(`${base}.json`, exportScorecardJson(report), 'application/json;charset=utf-8');
    } else {
      downloadTextFile(`${base}.html`, exportScorecardHtml(report), 'text/html;charset=utf-8');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!report) return;
    const ok = await writeClipboard(exportScorecardMarkdown(report));
    if (ok) {
      setCopiedNotice(true);
      toast({ title: 'Copied DBA Health Scorecard Markdown to clipboard.', tone: 'success' });
    } else {
      toast({ title: 'Unable to copy to clipboard.', tone: 'warning' });
    }
  };

  if (!open) return null;

  const panel = (
    <div
      className={
        embedded
          ? 'flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-900'
          : 'flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl'
      }
      onMouseDown={(e) => e.stopPropagation()}
    >
      {!embedded && (
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/50 px-5 py-3.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-100">DBA Health Scorecard</h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Read-only 0–100 database health audit with secret-free Markdown, JSON, and HTML export
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="dba-scorecard-close"
            onClick={onClose}
            className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-slate-800 bg-slate-950/30 px-5 py-3 shrink-0">
        <div className="flex flex-wrap items-end gap-2 flex-1 min-w-0">
          {!embedded && !lockedConnectionId && (
            <label className="flex min-w-[14rem] flex-1 flex-col gap-1">
              <span className={sectionLabelCls}>Credential</span>
              <select
                data-testid="dba-scorecard-connection"
                value={connectionId}
                onChange={(e) => {
                  const id = e.target.value;
                  cancelInFlight();
                  setConnectionId(id);
                  setReport(null);
                  setError(null);
                  if (id) localStorage.setItem(LS_CONN, id);
                }}
                className="bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-sm text-slate-100 outline-none accent-focus"
              >
                {connections.length === 0 ? (
                  <option value="">No connections</option>
                ) : (
                  connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {connectionOptionLabel(c)}
                    </option>
                  ))
                )}
              </select>
            </label>
          )}

          {needsPassword && (
            <label className="flex flex-col gap-1 min-w-[10rem]">
              <span className={sectionLabelCls}>Session password</span>
              <div className="flex gap-1">
                <input
                  type="password"
                  data-testid="dba-scorecard-password-draft"
                  value={passwordDraft}
                  onChange={(e) => setPasswordDraft(e.target.value)}
                  placeholder="••••••••"
                  className="bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-sm text-slate-100 outline-none accent-focus font-mono w-36"
                />
                <button
                  type="button"
                  data-testid="dba-scorecard-unlock"
                  onClick={unlock}
                  className="px-2.5 py-1.5 text-xs font-bold rounded-md border border-amber-500/40 bg-amber-500/15 text-amber-100"
                >
                  Unlock
                </button>
              </div>
            </label>
          )}

          <button
            type="button"
            data-testid="dba-scorecard-run"
            disabled={running || !connectionId || needsPassword}
            onClick={() => void runAudit()}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3.5 py-1.5 text-xs font-bold text-amber-100 hover:bg-amber-500/25 disabled:opacity-50"
          >
            {running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {running ? 'Running Health Audit…' : 'Run Health Audit'}
          </button>
        </div>

        {report && (
          <div className="flex flex-wrap items-center gap-1.5">
            <AskAiButton
              data-testid="dba-scorecard-explain-ai"
              connectionId={connectionId}
              onAsk={embedded ? undefined : onClose}
              question={() => ({
                report: exportScorecardMarkdown(report),
                text: 'Explain this health report. What should I fix first, and why? Draft the SQL for the first one or two.',
              })}
            />
            <button
              type="button"
              data-testid="dba-scorecard-copy-md"
              onClick={() => void handleCopyMarkdown()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950/60 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
            >
              {copiedNotice ? (
                <ClipboardCheck className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedNotice ? 'Copied' : 'Copy Markdown'}
            </button>
            <button
              type="button"
              data-testid="dba-scorecard-export-md"
              onClick={() => handleExport('md')}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950/60 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export Markdown
            </button>
            <button
              type="button"
              data-testid="dba-scorecard-export-json"
              onClick={() => handleExport('json')}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950/60 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSON
            </button>
            <button
              type="button"
              data-testid="dba-scorecard-export-html"
              onClick={() => handleExport('html')}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950/60 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export HTML
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-5 py-4 space-y-4">
        {error && (
          <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[13px] text-rose-200">
            {error}
          </div>
        )}

        {!report && !running && !error && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-6 text-center">
            <ShieldCheck className="mx-auto h-9 w-9 text-amber-400" />
            <h3 className="mt-2 text-sm font-bold text-slate-100">
              Ready to audit {conn ? conn.name || conn.dialect : 'your database'}
            </h3>
            <p className="mx-auto mt-1 max-w-lg text-[12px] text-slate-400">
              Runs read-only checks for connection pool saturation, active blocking locks,
              idle-in-transaction sessions, table dead-tuple bloat, and unused indexes. Also warns
              early about IDs running out, the PostgreSQL transaction ID limit, old or missing
              backups, unfinished indexes and constraints, and tables without a primary key.
              Checks this engine cannot answer are marked Skipped and left out of the score.
            </p>
            <p className="mt-2 text-[11px] text-slate-500">
              Exported reports contain zero passwords, hostnames, ports, or connection strings.
            </p>
          </div>
        )}

        {running && !report && (
          <div className="flex items-center justify-center gap-2 py-12 text-[13px] font-semibold text-slate-300">
            <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
            Running read-only DBA probes…
          </div>
        )}

        {report && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
              <div className="flex items-center gap-4 min-w-0">
                <ScoreRing score={report.score} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-slate-100 truncate">
                      {report.connectionLabel}
                    </h3>
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-300">
                      {report.dialect}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Generated {new Date(report.generatedAt).toLocaleString()}
                    {report.systemSummary?.serverVersion
                      ? ` · ${report.systemSummary.serverVersion}`
                      : ''}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {(['critical', 'warning', 'healthy', 'skipped'] as const).map((sev) => (
                      <span
                        key={sev}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums ${SEVERITY_BADGE[sev].cls}`}
                      >
                        {SEVERITY_BADGE[sev].icon}
                        {SEVERITY_BADGE[sev].label}: {report.counts[sev]}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-[11px] text-slate-400" data-testid="dba-scorecard-score-basis">
                    {describeScoreBasis(report)}
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              {report.checks.map((check) => {
                const expanded = expandedChecks.has(check.id);
                const hasMore = check.details.length > 0 || Boolean(check.recommendation);
                const meta = SEVERITY_BADGE[check.severity];
                const rowContent = (
                  <>
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="mt-0.5 text-slate-400">
                        {hasMore ? (
                          expanded ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )
                        ) : (
                          <span className="inline-block h-4 w-4" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-bold text-slate-100">
                            {check.title}
                          </span>
                          {check.deduction > 0 && (
                            <span className="text-[11px] font-bold text-rose-300 tabular-nums">
                              -{check.deduction} pts
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[12px] text-slate-300">{check.summary}</p>
                      </div>
                    </div>

                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.cls}`}
                    >
                      {meta.icon}
                      {meta.label}
                    </span>
                  </>
                );
                return (
                  <div
                    key={check.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/50 overflow-hidden"
                  >
                    {hasMore ? (
                      <button
                        type="button"
                        data-testid={`dba-scorecard-check-${check.id}`}
                        aria-expanded={expanded}
                        onClick={() => toggleCheck(check.id)}
                        className="flex w-full cursor-pointer items-start justify-between gap-3 px-4 py-3 text-left hover:bg-slate-900/60 transition"
                      >
                        {rowContent}
                      </button>
                    ) : (
                      <div
                        data-testid={`dba-scorecard-check-${check.id}`}
                        className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left"
                      >
                        {rowContent}
                      </div>
                    )}

                    {expanded && hasMore && (
                      <div className="border-t border-slate-800 bg-slate-900/50 px-4 py-3 pl-10 space-y-2 text-[12px]">
                        {check.details.length > 0 && (
                          <ul className="space-y-1 font-mono text-[11px] text-slate-300 list-disc pl-4">
                            {check.details.map((line, idx) => (
                              <li key={`${check.id}-detail-${idx}`}>{line}</li>
                            ))}
                          </ul>
                        )}
                        {check.recommendation && (
                          <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-100">
                            <span className="font-bold">Recommendation: </span>
                            {check.recommendation}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div
        data-testid="dba-health-scorecard-modal"
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {panel}
      </div>
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      data-testid="dba-health-scorecard-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      {panel}
    </div>,
    document.body,
  );
};
