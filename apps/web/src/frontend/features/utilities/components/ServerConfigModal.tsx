/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Utilities → Server Config & Drift: strictly read-only server configuration
 * inspector and side-by-side environment drift comparator backed by
 * POST /api/schema/server-config. Sensitive parameters are redacted server-side.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  ClipboardCheck,
  Copy,
  Download,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from '@/features/sql-editor/state';
import { toast } from '@/platform/toastStore';
import { writeClipboard } from '@/shared/utils/clipboard';
import { needsSessionPassword } from '@/shared/lib/passwordPrompt';
import { sectionLabelCls } from '@/shared/components/surfaces';
import { connectionOptionLabel } from '@/shared/lib/dialectLabel';
import {
  fetchServerConfig,
  SERVER_CONFIG_CATEGORIES,
  type ServerConfigCategory,
  type ServerConfigResponse,
} from '../api/serverConfigApi';
import {
  diffServerConfigs,
  exportConfigDiffJson,
  exportConfigDiffMarkdown,
  type ServerConfigDiffReport,
  type ServerConfigDiffStatus,
} from '../lib/serverConfigDiff';

interface Props {
  open: boolean;
  onClose?: () => void;
  /** Dock in the Utilities workspace (no overlay). */
  embedded?: boolean;
  /** Workspace credential — used as the default/locked Inspect connection. */
  lockedConnectionId?: string;
}

type ModalMode = 'inspect' | 'compare';
type DiffFilter = 'different' | 'all' | 'only-a' | 'only-b';

const LS_CONN = 'foxschema-utilities-server-config-connection';

const DIFF_FILTERS: { id: DiffFilter; label: string }[] = [
  { id: 'different', label: 'Different only' },
  { id: 'all', label: 'All' },
  { id: 'only-a', label: 'Only in A' },
  { id: 'only-b', label: 'Only in B' },
];

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'config'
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

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function statusBadgeCls(status: ServerConfigDiffStatus): string {
  switch (status) {
    case 'different':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-200';
    case 'only-a':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-200';
    case 'only-b':
      return 'border-violet-500/40 bg-violet-500/15 text-violet-200';
    default:
      return 'border-slate-700 bg-slate-900 text-slate-400';
  }
}

function statusLabel(status: ServerConfigDiffStatus): string {
  switch (status) {
    case 'different':
      return 'Different';
    case 'only-a':
      return 'Only in A';
    case 'only-b':
      return 'Only in B';
    case 'connection':
      return 'Connection-specific';
    default:
      return 'Same';
  }
}

export const ServerConfigModal: React.FC<Props> = ({
  open,
  onClose,
  embedded = false,
  lockedConnectionId,
}) => {
  const connections = useSyncStore((s) => s.connections);
  const unlockStoredConnection = useSqlEditorStore((s) => s.unlockConnection);
  const sessionPasswords = useSqlEditorStore((s) => s.sessionPasswords);

  const [mode, setMode] = useState<ModalMode>('inspect');
  const [connectionId, setConnectionId] = useState('');
  const [connAId, setConnAId] = useState('');
  const [connBId, setConnBId] = useState('');
  const [passwordDrafts, setPasswordDrafts] = useState<Record<string, string>>({});

  // Shared filters
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<ServerConfigCategory | 'all'>('all');
  const [nonDefaultOnly, setNonDefaultOnly] = useState(false);
  const [diffFilter, setDiffFilter] = useState<DiffFilter>('different');

  // Inspect state
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ServerConfigResponse | null>(null);

  // Compare state
  const [dataA, setDataA] = useState<ServerConfigResponse | null>(null);
  const [dataB, setDataB] = useState<ServerConfigResponse | null>(null);
  const [copiedMd, setCopiedMd] = useState(false);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const cancelInFlight = useCallback(() => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  }, []);

  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) {
      cancelInFlight();
      return;
    }
    let saved = '';
    try {
      saved = localStorage.getItem(LS_CONN) || '';
    } catch {
      /* ignore */
    }
    const fallback = connections[0]?.id || '';
    const nextInspect = lockedConnectionId
      ? lockedConnectionId
      : connections.some((c) => c.id === saved)
        ? saved
        : fallback;

    setConnectionId((cur) => {
      if (cur !== nextInspect) {
        setData(null);
      }
      return nextInspect;
    });

    if (!wasOpen) {
      cancelInFlight();
      setConnAId((cur) => (cur && connections.some((c) => c.id === cur) ? cur : nextInspect));
      setConnBId((cur) => {
        if (cur && connections.some((c) => c.id === cur)) return cur;
        const other = connections.find((c) => c.id !== nextInspect)?.id;
        return other || nextInspect;
      });
      setError(null);
      setData(null);
      setDataA(null);
      setDataB(null);
      setCopiedMd(false);
    } else {
      // Preserve compare-mode selections & loaded dataA/dataB when lockedConnectionId changes.
      setConnAId((cur) => {
        if (cur && connections.some((c) => c.id === cur)) return cur;
        setDataA(null);
        return nextInspect;
      });
      setConnBId((cur) => {
        if (cur && connections.some((c) => c.id === cur)) return cur;
        setDataB(null);
        const other = connections.find((c) => c.id !== nextInspect)?.id;
        return other || nextInspect;
      });
    }
  }, [open, connections, lockedConnectionId, cancelInFlight]);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const conn = connections.find((c) => c.id === connectionId) || null;
  const connA = connections.find((c) => c.id === connAId) || null;
  const connB = connections.find((c) => c.id === connBId) || null;

  const passInspect = connectionId ? sessionPasswords[connectionId] : undefined;
  const passA = connAId ? sessionPasswords[connAId] : undefined;
  const passB = connBId ? sessionPasswords[connBId] : undefined;

  const needsPassInspect = Boolean(conn && needsSessionPassword(conn, passInspect));
  const needsPassA = Boolean(connA && needsSessionPassword(connA, passA));
  const needsPassB = Boolean(connB && needsSessionPassword(connB, passB));

  const loadInspect = useCallback(async () => {
    if (!open || mode !== 'inspect' || !connectionId || !conn || needsPassInspect) return;
    const seq = ++requestSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const res = await fetchServerConfig(
        {
          connectionId,
          dialect: conn.dialect,
          password: passInspect || undefined,
        },
        { signal: controller.signal },
      );
      if (requestSeqRef.current !== seq) return;
      setData(res);
    } catch (err: unknown) {
      if (requestSeqRef.current !== seq || isAbortError(err)) return;
      setData(null);
      setError(err instanceof Error ? err.message : 'Failed to load server configuration.');
    } finally {
      if (requestSeqRef.current === seq) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }, [open, mode, connectionId, conn, needsPassInspect, passInspect]);

  const loadCompare = useCallback(async () => {
    if (!open || mode !== 'compare' || !connA || !connB || needsPassA || needsPassB) return;
    const seq = ++requestSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const [resA, resB] = await Promise.all([
        fetchServerConfig(
          {
            connectionId: connA.id,
            dialect: connA.dialect,
            password: passA || undefined,
          },
          { signal: controller.signal },
        ),
        fetchServerConfig(
          {
            connectionId: connB.id,
            dialect: connB.dialect,
            password: passB || undefined,
          },
          { signal: controller.signal },
        ),
      ]);
      if (requestSeqRef.current !== seq) return;
      setDataA(resA);
      setDataB(resB);
    } catch (err: unknown) {
      if (requestSeqRef.current !== seq || isAbortError(err)) return;
      setDataA(null);
      setDataB(null);
      setError(err instanceof Error ? err.message : 'Failed to compare server configurations.');
    } finally {
      if (requestSeqRef.current === seq) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }, [open, mode, connA, connB, needsPassA, needsPassB, passA, passB]);

  useEffect(() => {
    if (!open || mode !== 'inspect') return;
    void loadInspect();
  }, [open, mode, loadInspect]);

  useEffect(() => {
    if (!open || mode !== 'compare') return;
    void loadCompare();
  }, [open, mode, loadCompare]);

  const switchMode = (nextMode: ModalMode) => {
    if (nextMode === mode) return;
    cancelInFlight();
    setMode(nextMode);
    setError(null);
    setCategory('all');
    setSearch('');
  };

  const pickInspectConnection = (nextId: string) => {
    cancelInFlight();
    setConnectionId(nextId);
    setData(null);
    setError(null);
    if (nextId && !lockedConnectionId) {
      try {
        localStorage.setItem(LS_CONN, nextId);
      } catch {
        /* ignore */
      }
    }
  };

  const pickConnA = (nextId: string) => {
    cancelInFlight();
    setConnAId(nextId);
    setDataA(null);
    setError(null);
  };

  const pickConnB = (nextId: string) => {
    cancelInFlight();
    setConnBId(nextId);
    setDataB(null);
    setError(null);
  };

  const swapConnections = () => {
    if (connAId === connBId) return;
    cancelInFlight();
    const prevA = connAId;
    const prevB = connBId;
    setConnAId(prevB);
    setConnBId(prevA);
    setDataA(null);
    setDataB(null);
    setError(null);
  };

  const unlockConnection = (targetId: string) => {
    const draft = (passwordDrafts[targetId] ?? '').trim();
    if (!targetId || !draft) return;
    unlockStoredConnection(targetId, draft);
    setPasswordDrafts((prev) => ({ ...prev, [targetId]: '' }));
    setError(null);
  };

  // Inspect derived lists
  const inspectParams = useMemo(() => data?.parameters ?? [], [data]);

  const inspectStats = useMemo(() => {
    let nonDefault = 0;
    let pendingRestart = 0;
    let redacted = 0;
    const byCat = new Map<ServerConfigCategory, number>();
    for (const p of inspectParams) {
      if (p.nonDefault) nonDefault += 1;
      if (p.pendingRestart) pendingRestart += 1;
      if (p.redacted) redacted += 1;
      byCat.set(p.category, (byCat.get(p.category) ?? 0) + 1);
    }
    return {
      total: inspectParams.length,
      nonDefault,
      pendingRestart,
      redacted,
      byCat,
    };
  }, [inspectParams]);

  const filteredInspectParams = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return inspectParams.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (nonDefaultOnly && !p.nonDefault) return false;
      if (needle) {
        const hay = `${p.name} ${p.value} ${p.description ?? ''} ${p.source ?? ''}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [inspectParams, category, nonDefaultOnly, search]);

  // Compare derived diff
  const diffResult = useMemo(() => {
    if (!dataA || !dataB || !dataA.supported || !dataA.available || !dataB.supported || !dataB.available) {
      return null;
    }
    return diffServerConfigs(dataA.parameters, dataB.parameters);
  }, [dataA, dataB]);

  const compareCatCounts = useMemo(() => {
    const map = new Map<ServerConfigCategory, number>();
    for (const r of diffResult?.rows ?? []) {
      map.set(r.category, (map.get(r.category) ?? 0) + 1);
    }
    return map;
  }, [diffResult]);

  const filteredDiffRows = useMemo(() => {
    const rows = diffResult?.rows ?? [];
    const needle = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (diffFilter === 'different' && (r.status === 'same' || r.status === 'connection')) return false;
      if (diffFilter === 'only-a' && r.status !== 'only-a') return false;
      if (diffFilter === 'only-b' && r.status !== 'only-b') return false;
      if (category !== 'all' && r.category !== category) return false;
      if (needle) {
        const hay = `${r.name} ${r.valueA ?? ''} ${r.valueB ?? ''} ${r.category}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [diffResult, diffFilter, category, search]);

  const buildReport = (): ServerConfigDiffReport | null => {
    if (!diffResult || !connA || !connB) return null;
    return {
      generatedAt: new Date().toISOString(),
      labelA: connA.name,
      labelB: connB.name,
      dialectA: dataA?.dialect ?? connA.dialect,
      dialectB: dataB?.dialect ?? connB.dialect,
      summary: diffResult.summary,
      rows: filteredDiffRows,
    };
  };

  const handleCopyMarkdown = async () => {
    const report = buildReport();
    if (!report) return;
    const ok = await writeClipboard(exportConfigDiffMarkdown(report));
    if (ok) {
      setCopiedMd(true);
      toast({ title: 'Config drift Markdown copied to clipboard.', tone: 'success' });
      window.setTimeout(() => setCopiedMd(false), 1800);
    } else {
      toast({ title: 'Could not copy Markdown to clipboard.', tone: 'warning' });
    }
  };

  const handleExportMarkdown = () => {
    const report = buildReport();
    if (!report) return;
    const filename = `server-config-drift-${slugify(report.labelA)}-vs-${slugify(report.labelB)}.md`;
    downloadTextFile(filename, exportConfigDiffMarkdown(report), 'text/markdown;charset=utf-8');
    toast({ title: `Exported ${filename}`, tone: 'success' });
  };

  const handleExportJson = () => {
    const report = buildReport();
    if (!report) return;
    const filename = `server-config-drift-${slugify(report.labelA)}-vs-${slugify(report.labelB)}.json`;
    downloadTextFile(filename, exportConfigDiffJson(report), 'application/json;charset=utf-8');
    toast({ title: `Exported ${filename}`, tone: 'success' });
  };

  if (!open) return null;

  const activeCatCounts = mode === 'inspect' ? inspectStats.byCat : compareCatCounts;
  const canRefresh =
    mode === 'inspect'
      ? Boolean(connectionId && conn && !needsPassInspect)
      : Boolean(connA && connB && !needsPassA && !needsPassB);

  const panel = (
    <div
      className={
        embedded
          ? 'flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-950 text-slate-100'
          : 'flex max-h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950 text-slate-100 shadow-2xl'
      }
    >
      {!embedded && (
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <SlidersHorizontal className="h-5 w-5 shrink-0 text-amber-400" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-100">Server Config &amp; Drift</h2>
              <p className="text-[11px] text-slate-400">
                Strictly read-only server parameter inspection and environment drift comparison. Secrets are redacted server-side.
              </p>
            </div>
          </div>
          {onClose && (
            <button
              type="button"
              data-testid="server-config-close-btn"
              onClick={onClose}
              aria-label="Close Server Config & Drift"
              className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </header>
      )}

      {/* Top mode & connection controls */}
      <div className="flex shrink-0 flex-wrap items-end gap-3 border-b border-slate-800 bg-slate-900/40 px-4 py-3">
        <div className="flex flex-col gap-1">
          <span className={sectionLabelCls}>Mode</span>
          <div className="inline-flex items-center rounded-md border border-slate-700 bg-slate-950 p-0.5">
            <button
              type="button"
              data-testid="server-config-mode-inspect"
              aria-pressed={mode === 'inspect'}
              onClick={() => switchMode('inspect')}
              className={`rounded px-3 py-1 text-[11px] font-semibold transition ${
                mode === 'inspect'
                  ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Inspect
            </button>
            <button
              type="button"
              data-testid="server-config-mode-compare"
              aria-pressed={mode === 'compare'}
              onClick={() => switchMode('compare')}
              className={`rounded px-3 py-1 text-[11px] font-semibold transition ${
                mode === 'compare'
                  ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Compare Environments
            </button>
          </div>
        </div>

        {mode === 'inspect' && !lockedConnectionId && (
          <label className="flex min-w-[14rem] flex-col gap-1">
            <span className={sectionLabelCls}>Connection</span>
            <select
              data-testid="server-config-connection-select"
              value={connectionId}
              onChange={(e) => pickInspectConnection(e.target.value)}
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

        {mode === 'compare' && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-[13rem] flex-col gap-1">
              <span className={sectionLabelCls}>Environment A</span>
              <select
                data-testid="server-config-conn-a-select"
                value={connAId}
                onChange={(e) => pickConnA(e.target.value)}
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

            <button
              type="button"
              data-testid="server-config-swap-btn"
              onClick={swapConnections}
              disabled={connections.length < 2 || connAId === connBId}
              title="Swap Environment A and Environment B"
              aria-label="Swap Environment A and Environment B"
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              Swap
            </button>

            <label className="flex min-w-[13rem] flex-col gap-1">
              <span className={sectionLabelCls}>Environment B</span>
              <select
                data-testid="server-config-conn-b-select"
                value={connBId}
                onChange={(e) => pickConnB(e.target.value)}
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
          </div>
        )}

        <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
          <span className={sectionLabelCls}>Search parameters</span>
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              data-testid="server-config-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by parameter name, value, description…"
              className="w-full rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-7 text-xs text-slate-100 placeholder:text-slate-500 outline-none accent-focus"
            />
            {search && (
              <button
                type="button"
                data-testid="server-config-clear-search-btn"
                onClick={() => setSearch('')}
                aria-label="Clear search filter"
                className="absolute right-2 rounded p-0.5 text-slate-400 hover:text-slate-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </label>

        {mode === 'inspect' && (
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 select-none">
            <input
              type="checkbox"
              data-testid="server-config-non-default-toggle"
              checked={nonDefaultOnly}
              onChange={(e) => setNonDefaultOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 accent-sky-500 cursor-pointer"
            />
            <span>Non-default only</span>
          </label>
        )}

        <button
          type="button"
          data-testid="server-config-refresh-btn"
          disabled={loading || !canRefresh}
          onClick={() => void (mode === 'inspect' ? loadInspect() : loadCompare())}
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

      {/* Category & Diff filter pills bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950 px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="server-config-cat-all"
            aria-pressed={category === 'all'}
            onClick={() => setCategory('all')}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
              category === 'all'
                ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                : 'bg-slate-900 text-slate-400 hover:text-slate-100'
            }`}
          >
            All Categories
          </button>
          {SERVER_CONFIG_CATEGORIES.map((cat) => {
            const count = activeCatCounts.get(cat) ?? 0;
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                data-testid={`server-config-cat-${slugify(cat)}`}
                aria-pressed={active}
                onClick={() => setCategory(cat)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                  active
                    ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-100'
                }`}
              >
                {cat}
                {count > 0 && <span className="ml-1 text-[10px] opacity-75">({count})</span>}
              </button>
            );
          })}
        </div>

        {mode === 'compare' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-md border border-slate-700 bg-slate-900 p-0.5">
              {DIFF_FILTERS.map((f) => {
                const active = diffFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    data-testid={`server-config-diff-filter-${f.id}`}
                    aria-pressed={active}
                    onClick={() => setDiffFilter(f.id)}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                      active
                        ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            {diffResult && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="server-config-copy-md-btn"
                  onClick={() => void handleCopyMarkdown()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800"
                >
                  {copiedMd ? (
                    <ClipboardCheck className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-slate-400" />
                  )}
                  {copiedMd ? 'Copied' : 'Copy MD'}
                </button>
                <button
                  type="button"
                  data-testid="server-config-export-md-btn"
                  onClick={handleExportMarkdown}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5 text-slate-400" />
                  Export MD
                </button>
                <button
                  type="button"
                  data-testid="server-config-export-json-btn"
                  onClick={handleExportJson}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5 text-slate-400" />
                  Export JSON
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main scrollable body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 space-y-4">
        {connections.length === 0 && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-6 text-center text-xs text-slate-400">
            Save a database connection first to inspect live server settings or compare environments.
          </div>
        )}

        {/* Session password prompts */}
        {mode === 'inspect' && conn && needsPassInspect && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-3">
            <p className="text-xs font-semibold text-amber-200">
              Enter the session password for <span className="font-mono">{conn.name}</span> to read server configuration.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                data-testid="server-config-password-input"
                value={passwordDrafts[conn.id] ?? ''}
                onChange={(e) =>
                  setPasswordDrafts((prev) => ({ ...prev, [conn.id]: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') unlockConnection(conn.id);
                }}
                placeholder="Session password"
                className="w-64 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 outline-none accent-focus"
              />
              <button
                type="button"
                data-testid="server-config-unlock-btn"
                onClick={() => unlockConnection(conn.id)}
                disabled={!(passwordDrafts[conn.id] ?? '').trim()}
                className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
              >
                Unlock
              </button>
            </div>
          </div>
        )}

        {mode === 'compare' && (needsPassA || needsPassB) && (
          <div className="space-y-3">
            {connA && needsPassA && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
                <p className="text-xs font-semibold text-amber-200">
                  Enter session password for Environment A (<span className="font-mono">{connA.name}</span>).
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    data-testid="server-config-password-a-input"
                    value={passwordDrafts[connA.id] ?? ''}
                    onChange={(e) =>
                      setPasswordDrafts((prev) => ({ ...prev, [connA.id]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') unlockConnection(connA.id);
                    }}
                    placeholder="Session password"
                    className="w-64 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 outline-none accent-focus"
                  />
                  <button
                    type="button"
                    data-testid="server-config-unlock-a-btn"
                    onClick={() => unlockConnection(connA.id)}
                    disabled={!(passwordDrafts[connA.id] ?? '').trim()}
                    className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
                  >
                    Unlock A
                  </button>
                </div>
              </div>
            )}
            {connB && needsPassB && connB.id !== connA?.id && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
                <p className="text-xs font-semibold text-amber-200">
                  Enter session password for Environment B (<span className="font-mono">{connB.name}</span>).
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    data-testid="server-config-password-b-input"
                    value={passwordDrafts[connB.id] ?? ''}
                    onChange={(e) =>
                      setPasswordDrafts((prev) => ({ ...prev, [connB.id]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') unlockConnection(connB.id);
                    }}
                    placeholder="Session password"
                    className="w-64 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 outline-none accent-focus"
                  />
                  <button
                    type="button"
                    data-testid="server-config-unlock-b-btn"
                    onClick={() => unlockConnection(connB.id)}
                    disabled={!(passwordDrafts[connB.id] ?? '').trim()}
                    className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
                  >
                    Unlock B
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            data-testid="server-config-error-banner"
            className="flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0">
              <p className="font-semibold">Failed to load server configuration</p>
              <p className="mt-0.5 break-words text-rose-200/90">{error}</p>
            </div>
          </div>
        )}

        {loading && ((mode === 'inspect' && !data) || (mode === 'compare' && (!dataA || !dataB))) && (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
            {mode === 'inspect'
              ? 'Loading server configuration parameters…'
              : 'Loading configurations from both environments…'}
          </div>
        )}

        {/* INSPECT MODE */}
        {mode === 'inspect' && data && (!data.supported || !data.available) && (
          <div
            data-testid="server-config-unavailable-state"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-5 space-y-2"
          >
            <div className="flex items-center gap-2 text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <h3 className="text-xs font-bold uppercase tracking-wide">
                {data.supported ? 'Configuration Catalog Unavailable' : 'Dialect Not Supported'}
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-200">
              {data.hint || 'Server configuration parameters are unavailable on this connection.'}
            </p>
          </div>
        )}

        {mode === 'inspect' && data && data.supported && data.available && (
          <>
            <div
              data-testid="server-config-inspect-kpis"
              className="grid grid-cols-2 gap-3 sm:grid-cols-4"
            >
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Total Parameters
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-slate-100">
                  {inspectStats.total.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Non-Default
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-sky-300">
                  {inspectStats.nonDefault.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Pending Restart
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-amber-300">
                  {inspectStats.pendingRestart.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Secrets Redacted
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-emerald-300">
                  {inspectStats.redacted.toLocaleString()}
                </p>
              </div>
            </div>

            {filteredInspectParams.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400">
                No server configuration parameters match your current filters.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/80 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      <th className="px-3.5 py-2">Parameter</th>
                      <th className="px-3.5 py-2">Value</th>
                      <th className="px-3.5 py-2">Default</th>
                      <th className="px-3.5 py-2">Category</th>
                      <th className="px-3.5 py-2">Source / Flags</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredInspectParams.map((p) => (
                      <tr
                        key={p.name}
                        data-testid={`server-config-row-${slugify(p.name)}`}
                        className="bg-slate-950 hover:bg-slate-900/50"
                      >
                        <td className="px-3.5 py-2.5 align-top">
                          <div className="font-mono text-[11px] font-semibold text-slate-100">
                            {p.name}
                          </div>
                          {p.description && (
                            <p className="mt-0.5 max-w-md text-[11px] text-slate-400">
                              {p.description}
                            </p>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 align-top font-mono text-[11px]">
                          {p.redacted ? (
                            <span
                              data-testid={`server-config-redacted-${slugify(p.name)}`}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-200"
                            >
                              <Lock className="h-3 w-3" />
                              [REDACTED]
                            </span>
                          ) : (
                            <span className="text-slate-100 break-all">
                              {p.value === '' ? '—' : p.value}
                              {p.unit ? (
                                <span className="ml-1 text-slate-400">{p.unit}</span>
                              ) : null}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 align-top font-mono text-[11px] text-slate-400">
                          {p.redacted
                            ? p.defaultValue !== null
                              ? '[REDACTED]'
                              : '—'
                            : p.defaultValue ?? '—'}
                        </td>
                        <td className="px-3.5 py-2.5 align-top">
                          <span className="inline-flex rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                            {p.category}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 align-top">
                          <div className="flex flex-wrap items-center gap-1">
                            {p.source && (
                              <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                {p.source}
                              </span>
                            )}
                            {p.nonDefault && (
                              <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                                Non-default
                              </span>
                            )}
                            {p.pendingRestart && (
                              <span
                                data-testid={`server-config-restart-${slugify(p.name)}`}
                                className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200"
                              >
                                <RotateCcw className="h-2.5 w-2.5" />
                                Pending restart
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {/* COMPARE MODE */}
        {mode === 'compare' &&
          dataA &&
          dataB &&
          (!dataA.supported || !dataA.available || !dataB.supported || !dataB.available) && (
            <div
              data-testid="server-config-compare-unavailable"
              className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-5 space-y-2"
            >
              <div className="flex items-center gap-2 text-amber-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <h3 className="text-xs font-bold uppercase tracking-wide">
                  Cannot Compare Environments
                </h3>
              </div>
              {(!dataA.supported || !dataA.available) && (
                <p className="text-xs text-slate-200">
                  <strong>{connA?.name ?? 'Environment A'}:</strong>{' '}
                  {dataA.hint || 'Server configuration unavailable.'}
                </p>
              )}
              {(!dataB.supported || !dataB.available) && (
                <p className="text-xs text-slate-200">
                  <strong>{connB?.name ?? 'Environment B'}:</strong>{' '}
                  {dataB.hint || 'Server configuration unavailable.'}
                </p>
              )}
            </div>
          )}

        {mode === 'compare' && diffResult && connA && connB && (
          <>
            <div
              data-testid="server-config-compare-kpis"
              className="grid grid-cols-2 gap-3 sm:grid-cols-5"
            >
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Total Params
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-slate-100">
                  {diffResult.summary.total.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Different
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-amber-300">
                  {diffResult.summary.different.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Only in A
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-sky-300">
                  {diffResult.summary.onlyInA.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Only in B
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-violet-300">
                  {diffResult.summary.onlyInB.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Identical
                </p>
                <p className="mt-1 text-lg font-extrabold tabular-nums text-emerald-300">
                  {diffResult.summary.same.toLocaleString()}
                </p>
              </div>
            </div>

            {filteredDiffRows.length === 0 ? (
              <div
                data-testid="server-config-compare-empty"
                className="rounded-lg border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400"
              >
                {diffFilter === 'different' && diffResult.summary.different === 0 && diffResult.summary.onlyInA === 0 && diffResult.summary.onlyInB === 0
                  ? 'Zero configuration drift detected — both environments have identical parameter values.'
                  : 'No parameters match your current diff and search filters.'}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/80 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      <th className="px-3.5 py-2">Parameter</th>
                      <th className="px-3.5 py-2">Category</th>
                      <th className="px-3.5 py-2">Status</th>
                      <th className="px-3.5 py-2">A: {connA.name}</th>
                      <th className="px-3.5 py-2">B: {connB.name}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredDiffRows.map((row) => (
                      <tr
                        key={row.name}
                        data-testid={`server-config-diff-row-${slugify(row.name)}`}
                        className="bg-slate-950 hover:bg-slate-900/50"
                      >
                        <td className="px-3.5 py-2.5 font-mono text-[11px] font-semibold text-slate-100">
                          {row.name}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span className="inline-flex rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                            {row.category}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span
                            className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeCls(row.status)}`}
                          >
                            {statusLabel(row.status)}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 font-mono text-[11px] break-all">
                          {row.valueA === null ? (
                            <span className="text-slate-600">—</span>
                          ) : row.redacted ? (
                            <span className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                              <Lock className="h-3 w-3" />
                              [REDACTED]
                            </span>
                          ) : (
                            <span className={row.status === 'different' ? 'text-amber-200' : 'text-slate-200'}>
                              {row.valueA}
                              {row.unitA ? <span className="ml-1 text-slate-400">{row.unitA}</span> : null}
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 font-mono text-[11px] break-all">
                          {row.valueB === null ? (
                            <span className="text-slate-600">—</span>
                          ) : row.redacted ? (
                            <span className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                              <Lock className="h-3 w-3" />
                              [REDACTED]
                            </span>
                          ) : (
                            <span className={row.status === 'different' ? 'text-amber-200' : 'text-slate-200'}>
                              {row.valueB}
                              {row.unitB ? <span className="ml-1 text-slate-400">{row.unitB}</span> : null}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
        data-testid="server-config-modal"
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {panel}
      </div>
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      data-testid="server-config-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      {panel}
    </div>,
    document.body,
  );
};
