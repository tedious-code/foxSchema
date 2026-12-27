/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Utilities → Top-SQL Profiler: read-only slow-query & top-digest profiler
 * backed by POST /api/schema/top-sql (gated by utility.trace, SQL redacted server-side).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Copy,
  FileCode2,
  Gauge,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { AskAiButton } from '@/features/assistant';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from '@/features/sql-editor/state';
import { useUiStore } from '@/platform/uiStore';
import { toast } from '@/platform/toastStore';
import { writeClipboard } from '@/shared/utils/clipboard';
import { needsSessionPassword } from '@/shared/lib/passwordPrompt';
import { sectionLabelCls } from '@/shared/components/surfaces';
import { connectionOptionLabel } from '@/shared/lib/dialectLabel';
import {
  fetchTopSql,
  type TopSqlResponse,
  type TopSqlRow,
  type TopSqlSortBy,
} from '../api/topSqlApi';

interface Props {
  open: boolean;
  onClose?: () => void;
  /** Dock in the Utilities workspace (no overlay). */
  embedded?: boolean;
  /** Workspace credential — hides this form's picker. */
  lockedConnectionId?: string;
  /** Optional override for "Open in SQL Editor". */
  onOpenInEditor?: (sql: string) => void;
}

const LS_CONN = 'foxschema-utilities-top-sql-connection';

const SORT_OPTIONS: { id: TopSqlSortBy; label: string }[] = [
  { id: 'totalTime', label: 'Total time' },
  { id: 'meanTime', label: 'Avg latency' },
  { id: 'calls', label: 'Calls' },
  { id: 'rows', label: 'Rows' },
];

const LIMIT_OPTIONS = [25, 50, 100] as const;

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(2)} m`;
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(2)} s`;
  if (ms >= 10) return `${ms.toFixed(1)} ms`;
  return `${ms.toFixed(2)} ms`;
}

function formatCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString();
}

function compactSqlPreview(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export const TopSqlProfilerModal: React.FC<Props> = ({
  open,
  onClose,
  embedded = false,
  lockedConnectionId,
  onOpenInEditor,
}) => {
  const connections = useSyncStore((s) => s.connections);
  const unlockConnection = useSqlEditorStore((s) => s.unlockConnection);
  const sessionPasswords = useSqlEditorStore((s) => s.sessionPasswords);
  const openSqlInNewTab = useSqlEditorStore((s) => s.openSqlInNewTab);
  const setActiveView = useUiStore((s) => s.setActiveView);

  const [connectionId, setConnectionId] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [sortBy, setSortBy] = useState<TopSqlSortBy>('totalTime');
  const [limit, setLimit] = useState<number>(50);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TopSqlResponse | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const cancelInFlight = useCallback(() => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  }, []);

  useEffect(() => {
    cancelInFlight();
    if (!open) return;
    let saved = '';
    try {
      saved = localStorage.getItem(LS_CONN) || '';
    } catch {
      /* ignore */
    }
    const fallback = connections[0]?.id || '';
    const next = lockedConnectionId
      ? lockedConnectionId
      : connections.some((c) => c.id === saved)
        ? saved
        : fallback;
    setConnectionId(next);
    setError(null);
    setData(null);
    setExpandedIds(new Set());
    setPasswordDraft('');
    setCopiedId(null);
  }, [open, connections, lockedConnectionId, cancelInFlight]);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const conn = connections.find((c) => c.id === connectionId) || null;
  const sessionPassword = connectionId ? sessionPasswords[connectionId] : undefined;
  const needsPassword = Boolean(conn && needsSessionPassword(conn, sessionPassword));

  const loadTopSql = useCallback(async () => {
    if (!open || !connectionId || !conn || needsPassword) return;
    const seq = ++requestSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const res = await fetchTopSql(
        {
          connectionId,
          dialect: conn.dialect,
          password: sessionPassword || undefined,
        },
        {
          sortBy,
          limit,
          signal: controller.signal,
        },
      );
      if (requestSeqRef.current !== seq) return;
      setData(res);
      setExpandedIds(new Set());
    } catch (err: unknown) {
      if (requestSeqRef.current !== seq || isAbortError(err)) return;
      setData(null);
      setError(err instanceof Error ? err.message : 'Failed to load Top-SQL digests.');
    } finally {
      if (requestSeqRef.current === seq) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }, [open, connectionId, conn, needsPassword, sessionPassword, sortBy, limit]);

  useEffect(() => {
    if (!open || !connectionId || !conn || needsPassword) return;
    void loadTopSql();
  }, [open, connectionId, conn, needsPassword, loadTopSql]);

  const pickConnection = (nextId: string) => {
    cancelInFlight();
    setConnectionId(nextId);
    setData(null);
    setError(null);
    setExpandedIds(new Set());
    if (nextId && !lockedConnectionId) {
      try {
        localStorage.setItem(LS_CONN, nextId);
      } catch {
        /* ignore */
      }
    }
  };

  const unlock = () => {
    if (!connectionId || !passwordDraft.trim()) return;
    unlockConnection(connectionId, passwordDraft.trim());
    setPasswordDraft('');
    setError(null);
  };

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopySql = async (row: TopSqlRow) => {
    const ok = await writeClipboard(row.query);
    if (ok) {
      setCopiedId(row.id);
      toast({ title: 'SQL digest copied to clipboard.', tone: 'success' });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === row.id ? null : cur));
      }, 1800);
    } else {
      toast({ title: 'Could not copy SQL to clipboard.', tone: 'warning' });
    }
  };

  const handleOpenInEditor = (row: TopSqlRow) => {
    if (onOpenInEditor) {
      onOpenInEditor(row.query);
      return;
    }
    if (!connectionId) return;
    // A tab of its own on this connection only, not added to the current tab.
    openSqlInNewTab(row.query, { connectionId });
    setActiveView('sqlEditor');
    if (!embedded) onClose?.();
  };

  const filteredRows = useMemo(() => {
    const all = data?.rows ?? [];
    const needle = search.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((row) => row.query.toLowerCase().includes(needle));
  }, [data, search]);

  const kpis = useMemo(() => {
    const rows = data?.rows ?? [];
    let slowestAvg = 0;
    let highestTotal = 0;
    let totalCalls = 0;
    for (const r of rows) {
      if (r.meanTimeMs > slowestAvg) slowestAvg = r.meanTimeMs;
      if (r.totalTimeMs > highestTotal) highestTotal = r.totalTimeMs;
      totalCalls += r.calls;
    }
    return {
      count: rows.length,
      slowestAvg,
      highestTotal,
      totalCalls,
    };
  }, [data]);

  if (!open) return null;

  const panel = (
    <div
      className={
        embedded
          ? 'flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-950 text-slate-100'
          : 'flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950 text-slate-100 shadow-2xl'
      }
    >
      {!embedded && (
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Gauge className="h-5 w-5 shrink-0 text-amber-400" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-100">Top-SQL Profiler</h2>
              <p className="text-[11px] text-slate-400">
                Read-only engine query digests ranked by latency, total time, calls, or rows. Secrets are masked.
              </p>
            </div>
          </div>
          {onClose && (
            <button
              type="button"
              data-testid="top-sql-close-btn"
              onClick={onClose}
              aria-label="Close Top-SQL Profiler"
              className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </header>
      )}

      {/* Controls bar */}
      <div className="flex shrink-0 flex-wrap items-end gap-3 border-b border-slate-800 bg-slate-900/40 px-4 py-3">
        {!lockedConnectionId && (
          <label className="flex min-w-[14rem] flex-col gap-1">
            <span className={sectionLabelCls}>Connection</span>
            <select
              data-testid="top-sql-connection-select"
              value={connectionId}
              onChange={(e) => pickConnection(e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none accent-focus"
            >
              {connections.length === 0 ? (
                <option value="">Save a connection first</option>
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

        <div className="flex flex-col gap-1">
          <span className={sectionLabelCls}>Sort by</span>
          <div className="inline-flex items-center rounded-md border border-slate-700 bg-slate-950 p-0.5">
            {SORT_OPTIONS.map((opt) => {
              const active = sortBy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`top-sql-sort-${opt.id}`}
                  aria-pressed={active}
                  onClick={() => setSortBy(opt.id)}
                  className={`rounded px-2.5 py-1 text-[11px] font-semibold transition ${
                    active
                      ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex flex-col gap-1">
          <span className={sectionLabelCls}>Limit</span>
          <select
            data-testid="top-sql-limit-select"
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none accent-focus"
          >
            {LIMIT_OPTIONS.map((n) => (
              <option key={n} value={n}>
                Top {n}
              </option>
            ))}
          </select>
        </label>

        <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
          <span className={sectionLabelCls}>Filter SQL digests</span>
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              data-testid="top-sql-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search table, SELECT, JOIN…"
              className="w-full rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-7 text-xs text-slate-100 placeholder:text-slate-500 outline-none accent-focus"
            />
            {search && (
              <button
                type="button"
                data-testid="top-sql-clear-search-btn"
                onClick={() => setSearch('')}
                aria-label="Clear search filter"
                className="absolute right-2 rounded p-0.5 text-slate-400 hover:text-slate-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </label>

        <button
          type="button"
          data-testid="top-sql-refresh-btn"
          disabled={loading || !connectionId || needsPassword}
          onClick={() => void loadTopSql()}
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Refresh
        </button>
      </div>

      {/* Main scrollable body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 space-y-4">
        {!conn && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-6 text-center text-xs text-slate-400">
            Select or save a database connection to profile its slowest and most frequent queries.
          </div>
        )}

        {conn && needsPassword && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-3">
            <p className="text-xs font-semibold text-amber-200">
              Enter the session password for <span className="font-mono">{conn.name}</span> to run read-only Top-SQL probes.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                data-testid="top-sql-password-input"
                value={passwordDraft}
                onChange={(e) => setPasswordDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') unlock();
                }}
                placeholder="Session password"
                className="w-64 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 outline-none accent-focus"
              />
              <button
                type="button"
                data-testid="top-sql-unlock-btn"
                onClick={unlock}
                disabled={!passwordDraft.trim()}
                className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
              >
                Unlock
              </button>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            data-testid="top-sql-error-banner"
            className="flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0">
              <p className="font-semibold">Failed to load Top-SQL digests</p>
              <p className="mt-0.5 break-words text-rose-200/90">{error}</p>
            </div>
          </div>
        )}

        {loading && !data && (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
            Loading query digests…
          </div>
        )}

        {data && (!data.supported || !data.available) && (
          <div
            data-testid="top-sql-unavailable-state"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-5 space-y-2"
          >
            <div className="flex items-center gap-2 text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <h3 className="text-xs font-bold uppercase tracking-wide">
                {data.supported ? 'Query Digest Statistics Not Enabled' : 'Dialect Not Supported'}
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-200">
              {data.hint || 'Query digest statistics are unavailable on this connection.'}
            </p>
          </div>
        )}

        {data && data.supported && data.available && (
          <>
            {/* Summary KPI strip */}
            <div
              data-testid="top-sql-kpi-strip"
              className="grid grid-cols-2 gap-3 sm:grid-cols-4"
            >
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Queries Profiled
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-slate-100">
                  {kpis.count.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Slowest Avg Latency
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-amber-300">
                  {formatDurationMs(kpis.slowestAvg)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Highest Total Time
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-rose-300">
                  {formatDurationMs(kpis.highestTotal)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Total Calls
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-emerald-300">
                  {kpis.totalCalls.toLocaleString()}
                </p>
              </div>
            </div>

            {data.rows.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400">
                No query digests have been recorded on this server yet.
              </div>
            ) : filteredRows.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400">
                No query digests match <span className="font-mono text-slate-200">&ldquo;{search}&rdquo;</span>.
              </div>
            ) : (
              <div className="overflow-hidden rounded-lg border border-slate-800 divide-y divide-slate-800">
                <div className="hidden sm:grid sm:grid-cols-[minmax(0,1fr)_5.5rem_6.5rem_6.5rem_5.5rem_6rem] gap-3 bg-slate-900/80 px-3.5 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span>SQL Digest</span>
                  <span className="text-right">Calls</span>
                  <span className="text-right">Total Time</span>
                  <span className="text-right">Avg Time</span>
                  <span className="text-right">Rows</span>
                  <span className="text-right">Disk / Temp</span>
                </div>

                {filteredRows.map((row) => {
                  const expanded = expandedIds.has(row.id);
                  const preview = compactSqlPreview(row.query);
                  const ioValue =
                    row.tempBlksWritten !== null && row.tempBlksWritten > 0
                      ? `${formatCount(row.tempBlksWritten)} tmp`
                      : row.sharedBlksRead !== null
                        ? `${formatCount(row.sharedBlksRead)} reads`
                        : '—';

                  return (
                    <div key={row.id} className="bg-slate-950">
                      <button
                        type="button"
                        data-testid={`top-sql-row-${row.id}`}
                        aria-expanded={expanded}
                        onClick={() => toggleExpanded(row.id)}
                        className="grid w-full grid-cols-1 gap-2 px-3.5 py-2.5 text-left transition hover:bg-slate-900/60 sm:grid-cols-[minmax(0,1fr)_5.5rem_6.5rem_6.5rem_5.5rem_6rem] sm:items-center sm:gap-3"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="shrink-0 text-slate-400">
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </span>
                          <code className="truncate font-mono text-[11px] text-slate-200">
                            {preview}
                          </code>
                        </div>
                        <span className="text-right font-mono text-[11px] tabular-nums text-slate-300">
                          {row.calls.toLocaleString()}
                        </span>
                        <span className="text-right font-mono text-[11px] font-semibold tabular-nums text-rose-300">
                          {formatDurationMs(row.totalTimeMs)}
                        </span>
                        <span className="text-right font-mono text-[11px] tabular-nums text-amber-300">
                          {formatDurationMs(row.meanTimeMs)}
                        </span>
                        <span className="text-right font-mono text-[11px] tabular-nums text-slate-300">
                          {formatCount(row.rows)}
                        </span>
                        <span className="text-right font-mono text-[11px] tabular-nums text-slate-400">
                          {ioValue}
                        </span>
                      </button>

                      {expanded && (
                        <div className="border-t border-slate-800 bg-slate-900/50 px-4 py-3 space-y-3">
                          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-200">
                            {row.query}
                          </pre>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
                              <span>
                                Reads (blocks / pages):{' '}
                                <strong className="font-mono text-slate-200">
                                  {formatCount(row.sharedBlksRead)}
                                </strong>
                              </span>
                              <span>
                                Temp disk / blocks:{' '}
                                <strong className="font-mono text-slate-200">
                                  {formatCount(row.tempBlksWritten)}
                                </strong>
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                data-testid={`top-sql-copy-${row.id}`}
                                onClick={() => void handleCopySql(row)}
                                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800"
                              >
                                {copiedId === row.id ? (
                                  <ClipboardCheck className="h-3.5 w-3.5 text-emerald-400" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5 text-slate-400" />
                                )}
                                {copiedId === row.id ? 'Copied' : 'Copy SQL'}
                              </button>
                              <button
                                type="button"
                                data-testid={`top-sql-open-editor-${row.id}`}
                                onClick={() => handleOpenInEditor(row)}
                                className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25"
                              >
                                <FileCode2 className="h-3.5 w-3.5" />
                                Open in SQL Editor
                              </button>
                              <AskAiButton
                                data-testid="top-sql-explain-ai"
                                connectionId={connectionId}
                                onAsk={embedded ? undefined : onClose}
                                question={() => ({
                                  sql: row.query,
                                  text: `Make this faster. It ran ${row.calls.toLocaleString()} times, ${row.meanTimeMs.toFixed(1)} ms on average. Use the indexes in the structure, and say which one would help if none does.`,
                                })}
                              />
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div
        data-testid="top-sql-profiler-modal"
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {panel}
      </div>
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      data-testid="top-sql-profiler-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      {panel}
    </div>,
    document.body,
  );
};
