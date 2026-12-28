/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modal for inspecting SQL EXPLAIN execution plans — highlights costly JOINs,
 * subqueries, and scans with per-node cost/time heat bars, a Top Bottlenecks
 * strip, a synchronized highlighted SQL preview, optional read-only EXPLAIN
 * ANALYZE execution timing, raw plan view, and one-click copy.
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  FileText,
  Flame,
  Gauge,
  GitBranch,
  Lightbulb,
  Loader2,
  Play,
  Sparkles,
  Timer,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import { writeClipboard } from '@/shared/utils/clipboard';
import {
  filterCoveredIndexSuggestions,
  type ExplainTableMetadata,
} from '../../lib/explainPlan';
import { useSqlEditorStore } from '../../state/useSqlEditorStore';
import { ExplainDiagramView } from './ExplainDiagramView';

export type ExplainWarningKindLike =
  | 'seq-scan'
  | 'full-scan'
  | 'temp-sort'
  | 'costly-join'
  | 'correlated-subquery'
  | 'costly-subquery';
export type ExplainNodeCategoryLike = 'join' | 'subquery' | 'scan' | 'sort' | 'aggregate' | 'other';
export type ExplainHeatLike = 'hot' | 'warm' | 'normal';

export interface ExplainPlanNodeLike {
  id: string;
  label: string;
  relation?: string;
  indexName?: string;
  cost?: string;
  rows?: number;
  warning?: ExplainWarningKindLike;
  warningText?: string;
  isIndexScan?: boolean;
  details?: string;
  category?: ExplainNodeCategoryLike;
  heat?: ExplainHeatLike;
  totalCostNum?: number;
  selfCostNum?: number;
  costPct?: number;
  actualMs?: number;
  timePct?: number;
  actualRows?: number;
  actualLoops?: number;
  rowEstimateMismatch?: boolean;
  tuningTip?: string;
  friendlyTitle?: string;
  friendlyDescription?: string;
  children: ExplainPlanNodeLike[];
}

export interface ExplainIndexSuggestionLike {
  id: string;
  table: string;
  columns: string[];
  includeColumns?: string[];
  impactPct?: number;
  reason: string;
  createIndexSql: string;
  dialect: string;
}

export interface ExplainHotspotLike {
  nodeId: string;
  title: string;
  category: ExplainNodeCategoryLike;
  heat: 'hot' | 'warm';
  metricLabel: string;
  reason: string;
  tuningTip: string;
  relation?: string;
  sqlNeedle?: string;
}

export interface SqlHighlightSpanLike {
  start: number;
  end: number;
  heat: 'hot' | 'warm';
  nodeId: string;
  label: string;
}

export interface ExplainPlanLike {
  dialect: string;
  nodes: ExplainPlanNodeLike[];
  rawText: string;
  analyzed?: boolean;
  hotspots?: ExplainHotspotLike[];
  suggestedIndexes?: ExplainIndexSuggestionLike[];
  summary: {
    totalCost?: string;
    estRows?: number;
    actualTotalMs?: number;
    warningCount: number;
    indexScanCount: number;
    joinCount?: number;
    subqueryCount?: number;
  };
}

export interface ExplainPlanModalProps {
  open: boolean;
  loading?: boolean;
  error?: string | null;
  plan: ExplainPlanLike | null;
  sql?: string;
  sqlHighlights?: readonly SqlHighlightSpanLike[];
  canAnalyze?: boolean;
  analyzing?: boolean;
  onRunAnalyze?: () => void;
  onClose: () => void;
  onCopyRaw?: (text: string) => void;
  onCopyIndexSql?: (sql: string) => void;
}

const WARNING_LABELS: Record<ExplainWarningKindLike, string> = {
  'seq-scan': 'Sequential scan',
  'full-scan': 'Full table scan',
  'temp-sort': 'Temporary sort',
  'costly-join': 'Costly join',
  'correlated-subquery': 'Correlated subquery',
  'costly-subquery': 'Costly subquery',
};

const CATEGORY_LABELS: Record<ExplainNodeCategoryLike, string> = {
  join: 'JOIN',
  subquery: 'SUBQUERY',
  scan: 'SCAN',
  sort: 'SORT',
  aggregate: 'AGGREGATE',
  other: 'OTHER',
};

function formatWarningLabel(node: ExplainPlanNodeLike): string {
  if (node.warningText && node.warningText.trim().length > 0) {
    return node.warningText;
  }
  return node.warning ? WARNING_LABELS[node.warning] : 'Warning';
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '0 ms';
  if (ms > 0 && ms < 0.1) return '<0.1 ms';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms.toFixed(1)} ms`;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function getCategoryBadgeClass(
  category: ExplainNodeCategoryLike,
  isWarnOrHot: boolean
): string {
  switch (category) {
    case 'join':
      return 'border-violet-500/45 bg-violet-500/15 text-violet-200';
    case 'subquery':
      return 'border-fuchsia-500/45 bg-fuchsia-500/15 text-fuchsia-200';
    case 'scan':
      return isWarnOrHot
        ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
        : 'border-sky-500/45 bg-sky-500/15 text-sky-200';
    case 'sort':
      return 'border-amber-500/45 bg-amber-500/15 text-amber-200';
    case 'aggregate':
      return 'border-cyan-500/45 bg-cyan-500/15 text-cyan-200';
    default:
      return 'border-slate-600/70 bg-slate-800/80 text-slate-300';
  }
}

type SqlSegment =
  | { kind: 'text'; text: string }
  | { kind: 'span'; text: string; span: SqlHighlightSpanLike; spanIndex: number };

function buildSqlSegments(
  sql: string,
  highlights?: readonly SqlHighlightSpanLike[]
): SqlSegment[] {
  if (!highlights || highlights.length === 0) {
    return [{ kind: 'text', text: sql }];
  }

  const valid = highlights
    .map((span, originalIndex) => ({
      span,
      originalIndex,
      start: Math.max(0, Math.min(sql.length, span.start)),
      end: Math.max(0, Math.min(sql.length, span.end)),
    }))
    .filter((entry) => entry.end > entry.start)
    .sort((a, b) => a.start - b.start || (a.span.heat === 'hot' ? -1 : 1) - (b.span.heat === 'hot' ? -1 : 1));

  const segments: SqlSegment[] = [];
  let cursor = 0;
  let spanIdx = 0;

  for (const entry of valid) {
    if (entry.start < cursor) continue;
    if (entry.start > cursor) {
      segments.push({ kind: 'text', text: sql.slice(cursor, entry.start) });
    }
    segments.push({
      kind: 'span',
      text: sql.slice(entry.start, entry.end),
      span: entry.span,
      spanIndex: spanIdx,
    });
    spanIdx += 1;
    cursor = entry.end;
  }

  if (cursor < sql.length) {
    segments.push({ kind: 'text', text: sql.slice(cursor) });
  }

  return segments;
}

interface PlanTreeNodeProps {
  node: ExplainPlanNodeLike;
  depth: number;
  analyzed: boolean;
  focusedNodeId: string | null;
  registerNodeEl: (nodeId: string, el: HTMLElement | null) => void;
}

const PlanTreeNode: React.FC<PlanTreeNodeProps> = ({
  node,
  depth,
  analyzed,
  focusedNodeId,
  registerNodeEl,
}) => {
  const hasWarning = Boolean(node.warning);
  const isHot = node.heat === 'hot';
  const isWarm = node.heat === 'warm';
  const isIndex = Boolean(node.isIndexScan) && !hasWarning && !isHot;
  const isFocused = focusedNodeId === node.id;

  const pctRaw = node.timePct ?? node.costPct;
  const hasPct = pctRaw !== undefined && Number.isFinite(pctRaw);
  const pctClamped = hasPct ? clampPct(pctRaw) : 0;
  const showHeatBar = hasPct || node.actualMs !== undefined;

  const cardToneClass = isHot
    ? 'border-rose-500/55 bg-rose-950/25'
    : isWarm || hasWarning
      ? 'border-amber-500/45 bg-amber-950/25'
      : isIndex
        ? 'border-emerald-500/40 bg-emerald-950/20'
        : 'border-slate-700/80 bg-slate-900/70';

  const focusRingClass = isFocused
    ? isHot
      ? 'ring-2 ring-rose-400 shadow-lg shadow-rose-500/15'
      : 'ring-2 ring-cyan-400 shadow-lg shadow-cyan-500/15'
    : '';

  const barFillClass = isHot
    ? 'bg-rose-500'
    : isWarm
      ? 'bg-amber-400'
      : node.isIndexScan
        ? 'bg-emerald-400'
        : 'bg-sky-400';

  const heatMetricLabel =
    node.actualMs !== undefined && hasPct
      ? `${formatMs(node.actualMs)} · ${Math.round(pctClamped)}%`
      : hasPct
        ? `${Math.round(pctClamped)}%`
        : node.actualMs !== undefined
          ? formatMs(node.actualMs)
          : '';

  const showAnalyzedMetrics =
    analyzed ||
    node.actualMs !== undefined ||
    node.actualRows !== undefined ||
    (node.actualLoops !== undefined && node.actualLoops > 1) ||
    Boolean(node.rowEstimateMismatch);

  return (
    <div
      ref={(el) => registerNodeEl(node.id, el)}
      data-testid={`sql-explain-node-${node.id}`}
      data-focused={isFocused ? 'true' : undefined}
      className={depth > 0 ? 'mt-2 ml-4 border-l border-slate-700/75 pl-3' : 'mt-2 first:mt-0'}
    >
      <div
        className={`rounded-lg border px-3 py-2.5 transition-all ${cardToneClass} ${focusRingClass}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {node.category && (
              <span
                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${getCategoryBadgeClass(
                  node.category,
                  isHot || isWarm || hasWarning
                )}`}
              >
                {CATEGORY_LABELS[node.category]}
              </span>
            )}

            <span className="text-xs font-semibold text-slate-100">{node.label}</span>

            {node.relation && (
              <span className="rounded-md border border-slate-700/80 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
                {node.relation}
              </span>
            )}

            {node.indexName && (
              <span className="rounded-md border border-emerald-500/35 bg-emerald-950/40 px-1.5 py-0.5 font-mono text-[11px] text-emerald-200">
                {node.indexName}
              </span>
            )}

            {hasWarning && (
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                  isHot
                    ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                    : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                }`}
              >
                {isHot ? (
                  <Flame
                    className="h-3 w-3 shrink-0 text-rose-300"
                    strokeWidth={SQL_ICON_STROKE}
                    aria-hidden="true"
                  />
                ) : (
                  <AlertTriangle
                    className="h-3 w-3 shrink-0 text-amber-300"
                    strokeWidth={SQL_ICON_STROKE}
                    aria-hidden="true"
                  />
                )}
                <span>{formatWarningLabel(node)}</span>
              </span>
            )}

            {isIndex && (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-200">
                <Zap
                  className="h-3 w-3 shrink-0 text-emerald-300"
                  strokeWidth={SQL_ICON_STROKE}
                  aria-hidden="true"
                />
                <span>Index scan</span>
              </span>
            )}

            {showAnalyzedMetrics && node.actualLoops !== undefined && node.actualLoops > 1 && (
              <span
                title={`Executed ${node.actualLoops.toLocaleString()} times in a loop`}
                className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                  isHot || node.actualLoops >= 10
                    ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                    : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                }`}
              >
                ×{node.actualLoops.toLocaleString()} loops
              </span>
            )}

            {showAnalyzedMetrics && node.rowEstimateMismatch && (
              <span
                title="Estimated rows differ significantly from actual rows — table statistics may be stale"
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-200"
              >
                <AlertTriangle
                  className="h-3 w-3 shrink-0 text-amber-300"
                  strokeWidth={SQL_ICON_STROKE}
                  aria-hidden="true"
                />
                <span>Est vs Actual mismatch</span>
              </span>
            )}
          </div>

          {(node.cost !== undefined ||
            node.rows !== undefined ||
            (showAnalyzedMetrics && node.actualRows !== undefined)) && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-slate-300">
              {node.cost !== undefined && (
                <span className="rounded bg-slate-800/80 px-1.5 py-0.5">
                  cost {node.cost}
                </span>
              )}
              {node.rows !== undefined && (
                <span className="rounded bg-slate-800/80 px-1.5 py-0.5">
                  ~{node.rows.toLocaleString()} {node.rows === 1 ? 'row' : 'rows'}
                </span>
              )}
              {showAnalyzedMetrics && node.actualRows !== undefined && (
                <span className="rounded border border-emerald-500/35 bg-emerald-950/40 px-1.5 py-0.5 text-emerald-200">
                  actual {node.actualRows.toLocaleString()} {node.actualRows === 1 ? 'row' : 'rows'}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Per-node cost/time heat bar */}
        {showHeatBar && (
          <div className="mt-2 flex items-center gap-2.5">
            <div
              role="progressbar"
              aria-label={`${node.label} share of execution`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(pctClamped)}
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800/90"
            >
              <div
                className={`h-full rounded-full transition-all ${barFillClass}`}
                style={{ width: `${Math.max(hasPct ? pctClamped : 0, hasPct && pctClamped > 0 ? 3 : 0)}%` }}
              />
            </div>
            <span
              className={`shrink-0 font-mono text-[11px] font-medium tabular-nums ${
                isHot
                  ? 'text-rose-200'
                  : isWarm
                    ? 'text-amber-200'
                    : node.isIndexScan
                      ? 'text-emerald-200'
                      : 'text-slate-300'
              }`}
            >
              {heatMetricLabel}
            </span>
          </div>
        )}

        {node.details && (
          <p className="mt-1.5 break-words font-mono text-[11px] leading-relaxed text-slate-400">
            {node.details}
          </p>
        )}

        {node.tuningTip && (
          <div
            className={`mt-2 flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-[11px] leading-relaxed ${
              isHot
                ? 'border-rose-500/35 bg-rose-950/35 text-rose-100'
                : 'border-amber-500/35 bg-amber-950/30 text-amber-100'
            }`}
          >
            <Lightbulb
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${isHot ? 'text-rose-300' : 'text-amber-300'}`}
              strokeWidth={SQL_ICON_STROKE}
              aria-hidden="true"
            />
            <span>{node.tuningTip}</span>
          </div>
        )}
      </div>

      {node.children.length > 0 && (
        <div>
          {node.children.map((child) => (
            <PlanTreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              analyzed={analyzed}
              focusedNodeId={focusedNodeId}
              registerNodeEl={registerNodeEl}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const ExplainPlanModal: React.FC<ExplainPlanModalProps> = ({
  open,
  loading = false,
  error = null,
  plan,
  sql,
  sqlHighlights,
  canAnalyze = false,
  analyzing = false,
  onRunAnalyze,
  onClose,
  onCopyRaw,
  onCopyIndexSql,
}) => {
  const titleId = useId();
  const schemaCache = useSqlEditorStore((s) => s.schemaCache);
  const [mode, setMode] = useState<'diagram' | 'tree' | 'raw'>('diagram');
  const [copied, setCopied] = useState(false);
  const [copiedIndexId, setCopiedIndexId] = useState<string | null>(null);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const copyIndexTimerRef = useRef<number | null>(null);
  const nodeElementsRef = useRef<Map<string, HTMLElement>>(new Map());

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (copyIndexTimerRef.current !== null) {
        window.clearTimeout(copyIndexTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setFocusedNodeId(null);
    setCopiedIndexId(null);
  }, [plan, open]);

  // Warm schema metadata for active destinations in an effect (never during render)
  // so Missing Index Advisor can filter out columns already covered by PKs or indexes.
  useEffect(() => {
    if (!open || !plan?.suggestedIndexes?.length) return;
    const state = useSqlEditorStore.getState();
    for (const id of state.activeConnectionIds()) {
      const entry = state.schemaCache[id];
      if (!entry || (entry.status !== 'ready' && entry.status !== 'loading')) {
        void state.ensureSchema(id);
      }
    }
  }, [open, plan?.suggestedIndexes?.length]);

  useEffect(() => {
    if (!focusedNodeId || mode === 'raw') return;
    const targetEl = nodeElementsRef.current.get(focusedNodeId);
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [focusedNodeId, mode]);

  const registerNodeEl = useCallback((nodeId: string, el: HTMLElement | null) => {
    if (el) {
      nodeElementsRef.current.set(nodeId, el);
    } else {
      nodeElementsRef.current.delete(nodeId);
    }
  }, []);

  const handleFocusNode = useCallback((nodeId: string) => {
    setMode((prev) => (prev === 'raw' ? 'diagram' : prev));
    setFocusedNodeId(nodeId);
    const targetEl = nodeElementsRef.current.get(nodeId);
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, []);

  const markIndexCopied = useCallback((indexId: string) => {
    setCopiedIndexId(indexId);
    if (copyIndexTimerRef.current !== null) {
      window.clearTimeout(copyIndexTimerRef.current);
    }
    copyIndexTimerRef.current = window.setTimeout(() => {
      setCopiedIndexId(null);
      copyIndexTimerRef.current = null;
    }, 1500);
  }, []);

  const handleCopyIndexSql = useCallback(
    (suggestion: ExplainIndexSuggestionLike) => {
      if (!suggestion.createIndexSql) return;
      if (onCopyIndexSql) {
        onCopyIndexSql(suggestion.createIndexSql);
        markIndexCopied(suggestion.id);
        return;
      }
      void writeClipboard(suggestion.createIndexSql).then((ok) => {
        if (ok) markIndexCopied(suggestion.id);
      });
    },
    [onCopyIndexSql, markIndexCopied]
  );

  const handleCopy = useCallback(() => {
    const raw = plan?.rawText ?? '';
    if (!raw) return;
    if (onCopyRaw) {
      onCopyRaw(raw);
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(raw);
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1500);
  }, [plan, onCopyRaw]);

  const trimmedSql = sql?.trim() ?? '';
  const sqlSegments = useMemo(() => {
    if (!sql || trimmedSql.length === 0) return [];
    return buildSqlSegments(sql, sqlHighlights);
  }, [sql, trimmedSql.length, sqlHighlights]);

  const suggestedIndexes = useMemo(() => {
    const raw = plan?.suggestedIndexes ?? [];
    if (raw.length === 0) return raw;
    const tables: ExplainTableMetadata[] = [];
    const activeIds = new Set(useSqlEditorStore.getState().activeConnectionIds());
    // Prefer active destination schemas first, then any other loaded cache entries.
    for (const id of activeIds) {
      const entry = schemaCache[id];
      if (entry?.status === 'ready' && entry.tables) {
        tables.push(...entry.tables);
      }
    }
    for (const [id, entry] of Object.entries(schemaCache)) {
      if (activeIds.has(id)) continue;
      if (entry?.status === 'ready' && entry.tables) {
        tables.push(...entry.tables);
      }
    }
    return filterCoveredIndexSuggestions(raw, tables);
  }, [plan?.suggestedIndexes, schemaCache]);

  if (!open) return null;

  const summary = plan?.summary;
  const warningCount = summary?.warningCount ?? 0;
  const indexScanCount = summary?.indexScanCount ?? 0;
  const joinCount = summary?.joinCount ?? 0;
  const subqueryCount = summary?.subqueryCount ?? 0;
  const hotspots = plan?.hotspots ?? [];
  const hasHotspotAlert = hotspots.some((h) => h.heat === 'hot');
  const isAnalyzed = Boolean(plan?.analyzed);
  const canCopy = Boolean(plan?.rawText && !loading);
  const showAnalyzeButton = Boolean(canAnalyze && onRunAnalyze && !isAnalyzed && !error);
  const hasHighlights = Boolean(sqlHighlights && sqlHighlights.length > 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="sql-explain-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/95 px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-cyan-500/35 bg-cyan-500/15 text-cyan-300">
              <GitBranch className="h-4 w-4" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            </span>

            <h2 id={titleId} className="text-sm font-semibold text-slate-100">
              Execution Plan
            </h2>

            {plan?.dialect && (
              <span className="rounded-md border border-slate-700/80 bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wide text-slate-300">
                {plan.dialect}
              </span>
            )}

            {!loading && !error && plan && (
              <span
                data-testid="sql-explain-plan-badge"
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                  isAnalyzed
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-700/80 bg-slate-800/90 text-slate-300'
                }`}
              >
                {isAnalyzed ? (
                  <>
                    <Timer
                      className="h-3 w-3 shrink-0 text-emerald-300"
                      strokeWidth={SQL_ICON_STROKE}
                      aria-hidden="true"
                    />
                    <span>Analyzed (Actual)</span>
                  </>
                ) : (
                  <>
                    <Gauge
                      className="h-3 w-3 shrink-0 text-slate-400"
                      strokeWidth={SQL_ICON_STROKE}
                      aria-hidden="true"
                    />
                    <span>Estimate</span>
                  </>
                )}
              </span>
            )}

            {!loading && !error && summary && (
              <div className="flex flex-wrap items-center gap-1.5">
                {isAnalyzed && summary.actualTotalMs !== undefined && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-emerald-200">
                    Actual {formatMs(summary.actualTotalMs)}
                  </span>
                )}

                {summary.totalCost !== undefined && (
                  <span className="rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] tabular-nums text-slate-200">
                    Cost {summary.totalCost}
                  </span>
                )}

                {summary.estRows !== undefined && (
                  <span className="rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] tabular-nums text-slate-200">
                    ~{summary.estRows.toLocaleString()} {summary.estRows === 1 ? 'row' : 'rows'}
                  </span>
                )}

                {joinCount > 0 && (
                  <span className="rounded-md border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-violet-200">
                    {joinCount} {joinCount === 1 ? 'join' : 'joins'}
                  </span>
                )}

                {subqueryCount > 0 && (
                  <span className="rounded-md border border-fuchsia-500/40 bg-fuchsia-500/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-fuchsia-200">
                    {subqueryCount} {subqueryCount === 1 ? 'subquery' : 'subqueries'}
                  </span>
                )}

                {warningCount > 0 && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                      hasHotspotAlert
                        ? 'border-rose-500/45 bg-rose-500/15 text-rose-200'
                        : 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    <AlertTriangle
                      className={`h-3 w-3 shrink-0 ${
                        hasHotspotAlert ? 'text-rose-300' : 'text-amber-300'
                      }`}
                      strokeWidth={SQL_ICON_STROKE}
                      aria-hidden="true"
                    />
                    <span className="tabular-nums">
                      {warningCount} {warningCount === 1 ? 'warning' : 'warnings'}
                    </span>
                  </span>
                )}

                {indexScanCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-200">
                    <Zap
                      className="h-3 w-3 shrink-0 text-emerald-300"
                      strokeWidth={SQL_ICON_STROKE}
                      aria-hidden="true"
                    />
                    <span className="tabular-nums">
                      {indexScanCount} {indexScanCount === 1 ? 'index scan' : 'index scans'}
                    </span>
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {showAnalyzeButton && (
              <button
                type="button"
                data-testid="sql-explain-run-analyze"
                disabled={loading || analyzing}
                onClick={onRunAnalyze}
                title="Executes this read-only SELECT query to measure real execution time and row counts"
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/50 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 transition-colors hover:border-emerald-400/70 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50 accent-focus"
              >
                {analyzing ? (
                  <>
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-emerald-300"
                      strokeWidth={SQL_ICON_STROKE}
                      aria-hidden="true"
                    />
                    <span>Running ANALYZE…</span>
                  </>
                ) : (
                  <>
                    <Play
                      className="h-3.5 w-3.5 text-emerald-300"
                      strokeWidth={SQL_ICON_STROKE}
                      aria-hidden="true"
                    />
                    <span>Run actual timing (ANALYZE)</span>
                  </>
                )}
              </button>
            )}

            <div
              role="group"
              aria-label="Plan view mode"
              className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/70 p-0.5"
            >
              <button
                type="button"
                data-testid="sql-explain-mode-diagram"
                aria-pressed={mode === 'diagram'}
                onClick={() => setMode('diagram')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors accent-focus ${
                  mode === 'diagram'
                    ? 'bg-cyan-500 on-accent-fg'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <Workflow className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
                <span>Diagram</span>
              </button>
              <button
                type="button"
                data-testid="sql-explain-mode-tree"
                aria-pressed={mode === 'tree'}
                onClick={() => setMode('tree')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors accent-focus ${
                  mode === 'tree'
                    ? 'bg-cyan-500 on-accent-fg'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
                <span>Tree</span>
              </button>
              <button
                type="button"
                data-testid="sql-explain-mode-raw"
                aria-pressed={mode === 'raw'}
                onClick={() => setMode('raw')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors accent-focus ${
                  mode === 'raw'
                    ? 'bg-cyan-500 on-accent-fg'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <FileText className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
                <span>Raw</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="sql-explain-close"
              onClick={onClose}
              aria-label="Close execution plan"
              title="Close (Esc)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/80 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-700 hover:text-slate-100 accent-focus"
            >
              <X className="h-4 w-4" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Highlighted SQL Strip */}
        {trimmedSql.length > 0 && (
          <div className="border-b border-slate-800/80 bg-slate-950/65 px-4 py-2.5">
            {hasHighlights && (
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                <span className="font-medium text-slate-300">
                  Query SQL — click highlighted clauses to focus their plan node
                </span>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-rose-200">
                    <span className="h-2 w-2 rounded-xs bg-rose-500/80" aria-hidden="true" />
                    Hot
                  </span>
                  <span className="inline-flex items-center gap-1 text-amber-200">
                    <span className="h-2 w-2 rounded-xs bg-amber-400/80" aria-hidden="true" />
                    Warm
                  </span>
                </div>
              </div>
            )}
            <pre
              data-testid="sql-explain-sql-preview"
              className="max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-300"
            >
              {sqlSegments.map((seg, idx) => {
                if (seg.kind === 'text') {
                  return <React.Fragment key={`t-${idx}`}>{seg.text}</React.Fragment>;
                }
                const { span, spanIndex } = seg;
                const isSpanFocused = focusedNodeId === span.nodeId;
                const spanTone =
                  span.heat === 'hot'
                    ? isSpanFocused
                      ? 'bg-rose-500/40 border-b-2 border-rose-300 text-rose-100 ring-2 ring-cyan-400'
                      : 'bg-rose-500/25 border-b-2 border-rose-400 text-rose-100 hover:bg-rose-500/35'
                    : isSpanFocused
                      ? 'bg-amber-500/35 border-b-2 border-amber-300 text-amber-100 ring-2 ring-cyan-400'
                      : 'bg-amber-500/20 border-b-2 border-amber-400 text-amber-100 hover:bg-amber-500/30';

                return (
                  <button
                    key={`s-${spanIndex}`}
                    type="button"
                    data-testid={`sql-explain-sql-span-${spanIndex}`}
                    data-focused={isSpanFocused ? 'true' : undefined}
                    title={span.label}
                    onClick={() => handleFocusNode(span.nodeId)}
                    className={`inline cursor-pointer rounded-xs px-0.5 text-left font-mono transition-colors accent-focus ${spanTone}`}
                  >
                    {seg.text}
                  </button>
                );
              })}
            </pre>
          </div>
        )}

        {/* Body */}
        <div className="min-h-48 flex-1 overflow-auto p-4">
          {loading ? (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-col items-center justify-center gap-2 py-12 text-slate-300"
            >
              <Loader2
                className="h-6 w-6 animate-spin text-cyan-400"
                strokeWidth={SQL_ICON_STROKE}
                aria-hidden="true"
              />
              <span className="text-xs font-medium">Analyzing execution plan…</span>
            </div>
          ) : error ? (
            <div
              role="alert"
              data-testid="sql-explain-error"
              className="flex items-start gap-2.5 rounded-lg border border-rose-500/40 bg-rose-950/35 p-3 text-xs text-rose-200"
            >
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-rose-400"
                strokeWidth={SQL_ICON_STROKE}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="font-semibold text-rose-100">Could not generate execution plan</p>
                <p className="mt-1 break-words leading-relaxed text-rose-200/90">{error}</p>
              </div>
            </div>
          ) : !plan ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-slate-400">
              <p>No execution plan available for this query.</p>
            </div>
          ) : mode === 'diagram' || mode === 'tree' ? (
            plan.nodes.length > 0 ? (
              <div className="space-y-4">
                {/* Top Bottlenecks Strip */}
                {hotspots.length > 0 && (
                  <section
                    data-testid="sql-explain-hotspots"
                    aria-label="Top bottlenecks"
                    className="rounded-xl border border-slate-700/80 bg-slate-950/60 p-3"
                  >
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Flame
                          className="h-3.5 w-3.5 text-rose-400"
                          strokeWidth={SQL_ICON_STROKE}
                          aria-hidden="true"
                        />
                        <h3 className="text-xs font-semibold text-slate-100">
                          Top Bottlenecks
                        </h3>
                        <span className="text-[11px] text-slate-400">
                          Click to focus node &amp; SQL clause
                        </span>
                      </div>

                      {focusedNodeId && (
                        <button
                          type="button"
                          data-testid="sql-explain-clear-focus"
                          onClick={() => setFocusedNodeId(null)}
                          className="rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-slate-700 hover:text-slate-100 accent-focus"
                        >
                          Clear focus
                        </button>
                      )}
                    </div>

                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {hotspots.map((hotspot, idx) => {
                        const isHotSpot = hotspot.heat === 'hot';
                        const isSpotFocused = focusedNodeId === hotspot.nodeId;
                        return (
                          <button
                            key={`${hotspot.nodeId}-${idx}`}
                            type="button"
                            data-testid={`sql-explain-hotspot-${idx}`}
                            aria-pressed={isSpotFocused}
                            onClick={() => handleFocusNode(hotspot.nodeId)}
                            className={`flex flex-col items-start gap-1.5 rounded-lg border p-2.5 text-left transition-all accent-focus ${
                              isHotSpot
                                ? 'border-rose-500/45 bg-rose-950/25 hover:border-rose-400/70 hover:bg-rose-950/40'
                                : 'border-amber-500/40 bg-amber-950/20 hover:border-amber-400/65 hover:bg-amber-950/35'
                            } ${
                              isSpotFocused
                                ? isHotSpot
                                  ? 'ring-2 ring-rose-400'
                                  : 'ring-2 ring-cyan-400'
                                : ''
                            }`}
                          >
                            <div className="flex w-full flex-wrap items-center justify-between gap-1.5">
                              <div className="flex flex-wrap items-center gap-1">
                                <span
                                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${
                                    isHotSpot
                                      ? 'bg-rose-500/25 text-rose-200'
                                      : 'bg-amber-500/20 text-amber-200'
                                  }`}
                                >
                                  {isHotSpot ? (
                                    <Flame
                                      className="h-2.5 w-2.5 text-rose-300"
                                      strokeWidth={SQL_ICON_STROKE}
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <AlertTriangle
                                      className="h-2.5 w-2.5 text-amber-300"
                                      strokeWidth={SQL_ICON_STROKE}
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span>{isHotSpot ? 'HOT' : 'WARM'}</span>
                                </span>

                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${getCategoryBadgeClass(
                                    hotspot.category,
                                    true
                                  )}`}
                                >
                                  {CATEGORY_LABELS[hotspot.category]}
                                </span>
                              </div>

                              <span
                                className={`font-mono text-[11px] font-semibold tabular-nums ${
                                  isHotSpot ? 'text-rose-200' : 'text-amber-200'
                                }`}
                              >
                                {hotspot.metricLabel}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-slate-100">
                                {hotspot.title}
                              </span>
                              {hotspot.relation && (
                                <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                  {hotspot.relation}
                                </span>
                              )}
                            </div>

                            {hotspot.reason && (
                              <p className="text-[11px] leading-snug text-slate-300">
                                {hotspot.reason}
                              </p>
                            )}

                            {hotspot.tuningTip && (
                              <p className="flex items-start gap-1 text-[11px] leading-snug text-slate-200">
                                <Lightbulb
                                  className={`mt-0.5 h-3 w-3 shrink-0 ${
                                    isHotSpot ? 'text-rose-300' : 'text-amber-300'
                                  }`}
                                  strokeWidth={SQL_ICON_STROKE}
                                  aria-hidden="true"
                                />
                                <span>{hotspot.tuningTip}</span>
                              </p>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Visual Execution Plan: Diagram or Tree */}
                {mode === 'diagram' ? (
                  <ExplainDiagramView
                    nodes={plan.nodes}
                    analyzed={isAnalyzed}
                    focusedNodeId={focusedNodeId}
                    onSelectNode={handleFocusNode}
                    registerNodeEl={registerNodeEl}
                  />
                ) : (
                  <div>
                    {plan.nodes.map((node) => (
                      <PlanTreeNode
                        key={node.id}
                        node={node}
                        depth={0}
                        analyzed={isAnalyzed}
                        focusedNodeId={focusedNodeId}
                        registerNodeEl={registerNodeEl}
                      />
                    ))}
                  </div>
                )}

                {/* Suggested Indexes — Copy SQL */}
                {suggestedIndexes.length > 0 && (
                  <section
                    data-testid="sql-explain-suggested-indexes"
                    aria-label="Suggested indexes"
                    className="rounded-xl border border-emerald-500/35 bg-emerald-950/15 p-3.5"
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles
                          className="h-3.5 w-3.5 text-emerald-400"
                          strokeWidth={SQL_ICON_STROKE}
                          aria-hidden="true"
                        />
                        <h3 className="text-xs font-semibold text-slate-100">
                          Suggested Indexes — Copy SQL
                        </h3>
                        <span className="text-[11px] text-slate-400">
                          Review &amp; run in a migration or SQL tab to speed up slow scans
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      {suggestedIndexes.map((suggestion, idx) => {
                        const isIndexCopied = copiedIndexId === suggestion.id;
                        return (
                          <div
                            key={suggestion.id}
                            data-testid={`sql-explain-index-${idx}`}
                            className="rounded-lg border border-slate-700/80 bg-slate-900/85 p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="rounded-md border border-slate-700/80 bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-100">
                                  {suggestion.table}
                                </span>
                                <span className="font-mono text-[11px] text-cyan-200">
                                  ({suggestion.columns.join(', ')})
                                </span>
                                {suggestion.includeColumns &&
                                  suggestion.includeColumns.length > 0 && (
                                    <span className="rounded border border-slate-700/70 bg-slate-800/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                      INCLUDE ({suggestion.includeColumns.join(', ')})
                                    </span>
                                  )}
                                {suggestion.impactPct !== undefined &&
                                  Number.isFinite(suggestion.impactPct) && (
                                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-emerald-200">
                                      <Zap
                                        className="h-3 w-3 shrink-0 text-emerald-300"
                                        strokeWidth={SQL_ICON_STROKE}
                                        aria-hidden="true"
                                      />
                                      <span>Est. impact ~{Math.round(suggestion.impactPct)}%</span>
                                    </span>
                                  )}
                              </div>

                              <button
                                type="button"
                                data-testid={`sql-explain-copy-index-${idx}`}
                                onClick={() => handleCopyIndexSql(suggestion)}
                                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 transition-colors hover:border-emerald-400/70 hover:bg-emerald-500/25 accent-focus"
                              >
                                {isIndexCopied ? (
                                  <>
                                    <Check
                                      className="h-3.5 w-3.5 text-emerald-300"
                                      strokeWidth={SQL_ICON_STROKE}
                                      aria-hidden="true"
                                    />
                                    <span>Copied!</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy
                                      className="h-3.5 w-3.5 text-emerald-300"
                                      strokeWidth={SQL_ICON_STROKE}
                                      aria-hidden="true"
                                    />
                                    <span>Copy SQL</span>
                                  </>
                                )}
                              </button>
                            </div>

                            {suggestion.reason && (
                              <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                                {suggestion.reason}
                              </p>
                            )}

                            <pre
                              data-testid={`sql-explain-index-sql-${idx}`}
                              className="mt-2 overflow-x-auto rounded-md border border-slate-800 bg-slate-950/90 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-emerald-100"
                            >
                              {suggestion.createIndexSql}
                            </pre>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-3 py-10 text-center text-xs text-slate-400">
                <p>No structured plan nodes were parsed for this output.</p>
                {plan.rawText && (
                  <button
                    type="button"
                    data-testid="sql-explain-switch-raw"
                    onClick={() => setMode('raw')}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700 accent-focus"
                  >
                    <FileText className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
                    <span>View raw plan</span>
                  </button>
                )}
              </div>
            )
          ) : (
            <pre
              data-testid="sql-explain-raw"
              className="max-h-[55vh] overflow-auto rounded-lg border border-slate-800 bg-slate-950/90 p-3 font-mono text-xs leading-relaxed whitespace-pre text-slate-200"
            >
              {plan.rawText || 'No raw plan output.'}
            </pre>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-800 bg-slate-900/95 px-4 py-2.5">
          <span className="text-[11px] text-slate-400">Press Esc to close</span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="sql-explain-copy"
              disabled={!canCopy}
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 accent-focus"
            >
              {copied ? (
                <>
                  <Check
                    className="h-3.5 w-3.5 text-emerald-400"
                    strokeWidth={SQL_ICON_STROKE}
                    aria-hidden="true"
                  />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
                  <span>Copy plan</span>
                </>
              )}
            </button>

            <button
              type="button"
              data-testid="sql-explain-footer-close"
              onClick={onClose}
              className="inline-flex items-center rounded-md border border-slate-700/80 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-700 accent-focus"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
