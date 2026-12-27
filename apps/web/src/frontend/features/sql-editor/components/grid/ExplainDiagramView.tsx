/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Beginner-friendly visual Execution Flow Diagram for SQL EXPLAIN plans.
 * Renders the plan tree in top-to-bottom dataflow order (tables/scans at the
 * top, flowing through joins/subqueries/sorts down to the final query result)
 * with plain-English titles, speed/cost bars, semantic pills, and branching
 * SVG connectors.
 */
import React, { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  Lightbulb,
  Zap,
} from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { ExplainPlanNodeLike } from './ExplainPlanModal';

export interface ExplainDiagramViewProps {
  nodes: readonly ExplainPlanNodeLike[];
  analyzed?: boolean;
  focusedNodeId?: string | null;
  onSelectNode: (nodeId: string) => void;
  registerNodeEl?: (nodeId: string, el: HTMLElement | null) => void;
}

type SpeedTier = 'fast' | 'watch' | 'slow' | 'neutral';

interface PillInfo {
  label: string;
  className: string;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '0 ms';
  if (ms > 0 && ms < 0.1) return '<0.1 ms';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms.toFixed(1)} ms`;
}

function getSpeedTier(node: ExplainPlanNodeLike): SpeedTier {
  if (
    node.heat === 'hot' ||
    node.warning === 'costly-join' ||
    node.warning === 'correlated-subquery' ||
    node.warning === 'costly-subquery'
  ) {
    return 'slow';
  }
  if (
    node.heat === 'warm' ||
    node.warning === 'seq-scan' ||
    node.warning === 'full-scan' ||
    node.warning === 'temp-sort' ||
    node.category === 'sort'
  ) {
    return 'watch';
  }
  if (node.isIndexScan) {
    return 'fast';
  }
  return 'neutral';
}

function getDiagramPill(node: ExplainPlanNodeLike, tier: SpeedTier): PillInfo | null {
  if (node.category === 'join') {
    return {
      label: 'JOIN',
      className:
        tier === 'slow'
          ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
          : 'border-violet-500/45 bg-violet-500/15 text-violet-200',
    };
  }
  if (node.category === 'subquery') {
    return {
      label: 'SUBQUERY',
      className:
        tier === 'slow'
          ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
          : 'border-fuchsia-500/45 bg-fuchsia-500/15 text-fuchsia-200',
    };
  }
  if (node.warning === 'seq-scan' || node.warning === 'full-scan') {
    return {
      label: 'FULL SCAN',
      className:
        tier === 'slow'
          ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
          : 'border-amber-500/50 bg-amber-500/15 text-amber-200',
    };
  }
  if (node.isIndexScan) {
    return {
      label: 'INDEX',
      className: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200',
    };
  }
  if (node.category === 'sort' || node.warning === 'temp-sort') {
    return {
      label: 'SORT',
      className: 'border-amber-500/45 bg-amber-500/15 text-amber-200',
    };
  }
  if (node.category === 'aggregate') {
    return {
      label: 'AGGREGATE',
      className: 'border-cyan-500/45 bg-cyan-500/15 text-cyan-200',
    };
  }
  if (node.category === 'scan') {
    return {
      label: 'SCAN',
      className: 'border-sky-500/45 bg-sky-500/15 text-sky-200',
    };
  }
  return null;
}

/**
 * Assign 1-based execution step numbers in post-order (inputs first, parent
 * operations after), matching top-to-bottom dataflow reading order.
 */
function buildStepNumbers(roots: readonly ExplainPlanNodeLike[]): Map<string, number> {
  const map = new Map<string, number>();
  let step = 1;

  const visit = (node: ExplainPlanNodeLike): void => {
    for (const child of node.children) {
      visit(child);
    }
    if (!map.has(node.id)) {
      map.set(node.id, step);
      step += 1;
    }
  };

  for (const root of roots) {
    visit(root);
  }
  return map;
}

const SingleFlowArrow: React.FC = () => (
  <div className="flex justify-center py-0.5" aria-hidden="true">
    <svg
      width="24"
      height="28"
      viewBox="0 0 24 28"
      fill="none"
      className="text-slate-500"
    >
      <line
        x1="12"
        y1="0"
        x2="12"
        y2="21"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M7 17L12 23L17 17"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </div>
);

interface BranchMergeArrowProps {
  branchCount: number;
}

const BranchMergeArrow: React.FC<BranchMergeArrowProps> = ({ branchCount }) => {
  const count = Math.max(2, branchCount);
  const firstX = 50 / count;
  const lastX = 100 - firstX;
  const branchXs = Array.from({ length: count }, (_, idx) => firstX + (idx * 100) / count);

  return (
    <div className="flex flex-col items-center py-0.5" aria-hidden="true">
      <svg
        viewBox="0 0 100 22"
        preserveAspectRatio="none"
        className="h-5 w-full text-slate-500"
      >
        {branchXs.map((x, idx) => (
          <line
            key={idx}
            x1={x}
            y1="0"
            x2={x}
            y2="11"
            stroke="currentColor"
            strokeWidth="1.75"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <line
          x1={firstX}
          y1="11"
          x2={lastX}
          y2="11"
          stroke="currentColor"
          strokeWidth="1.75"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="50"
          y1="11"
          x2="50"
          y2="22"
          stroke="currentColor"
          strokeWidth="1.75"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <svg
        width="16"
        height="10"
        viewBox="0 0 16 10"
        fill="none"
        className="-mt-1 text-slate-500"
      >
        <path
          d="M3 2L8 8L13 2"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};

interface DiagramFlowSubtreeProps {
  node: ExplainPlanNodeLike;
  stepNumbers: Map<string, number>;
  analyzed: boolean;
  focusedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  registerNodeEl?: (nodeId: string, el: HTMLElement | null) => void;
}

const DiagramFlowSubtree: React.FC<DiagramFlowSubtreeProps> = ({
  node,
  stepNumbers,
  analyzed,
  focusedNodeId,
  onSelectNode,
  registerNodeEl,
}) => {
  const stepNumber = stepNumbers.get(node.id) ?? 1;
  const tier = getSpeedTier(node);
  const pill = getDiagramPill(node, tier);
  const isFocused = focusedNodeId === node.id;

  const pctRaw = node.timePct ?? node.costPct;
  const hasPct = pctRaw !== undefined && Number.isFinite(pctRaw);
  const pctClamped = hasPct ? clampPct(pctRaw) : 0;
  const showSpeedBar = hasPct || node.actualMs !== undefined;

  const speedMetricLabel =
    node.actualMs !== undefined && hasPct
      ? `${formatMs(node.actualMs)} · ${Math.round(pctClamped)}%`
      : hasPct
        ? `${Math.round(pctClamped)}%`
        : node.actualMs !== undefined
          ? formatMs(node.actualMs)
          : '';

  const cardToneClass =
    tier === 'slow'
      ? 'border-rose-500/55 bg-rose-950/25 hover:border-rose-400/75 hover:bg-rose-950/35'
      : tier === 'watch'
        ? 'border-amber-500/45 bg-amber-950/25 hover:border-amber-400/70 hover:bg-amber-950/35'
        : tier === 'fast'
          ? 'border-emerald-500/45 bg-emerald-950/20 hover:border-emerald-400/70 hover:bg-emerald-950/30'
          : 'border-slate-700/80 bg-slate-900/80 hover:border-slate-500/80 hover:bg-slate-800/80';

  const stepBadgeClass =
    tier === 'slow'
      ? 'border-rose-500/50 bg-rose-500/20 text-rose-100'
      : tier === 'watch'
        ? 'border-amber-500/50 bg-amber-500/20 text-amber-100'
        : tier === 'fast'
          ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-100'
          : 'border-slate-600/80 bg-slate-800 text-slate-200';

  const barFillClass =
    tier === 'slow'
      ? 'bg-rose-500'
      : tier === 'watch'
        ? 'bg-amber-400'
        : tier === 'fast'
          ? 'bg-emerald-400'
          : 'bg-sky-400';

  const focusRingClass = isFocused
    ? tier === 'slow'
      ? 'ring-2 ring-rose-400 shadow-lg shadow-rose-500/15'
      : 'ring-2 ring-cyan-400 shadow-lg shadow-cyan-500/15'
    : '';

  const displayTitle =
    node.friendlyTitle && node.friendlyTitle.trim().length > 0
      ? node.friendlyTitle
      : node.label;

  const hasSubtitleMeta =
    Boolean(node.relation) ||
    Boolean(node.indexName) ||
    (Boolean(node.friendlyTitle) && node.friendlyTitle !== node.label);

  const showRows =
    (analyzed && node.actualRows !== undefined) || node.rows !== undefined;

  return (
    <div className="flex w-full flex-col items-center">
      {/* Upstream input branches (rendered above so data flows top-to-bottom) */}
      {node.children.length === 1 && (
        <>
          <div className="w-full max-w-xl">
            <DiagramFlowSubtree
              node={node.children[0]}
              stepNumbers={stepNumbers}
              analyzed={analyzed}
              focusedNodeId={focusedNodeId}
              onSelectNode={onSelectNode}
              registerNodeEl={registerNodeEl}
            />
          </div>
          <SingleFlowArrow />
        </>
      )}

      {node.children.length >= 2 && (
        <div className="w-full">
          <div
            className={`grid w-full items-end gap-3 ${
              node.children.length === 2
                ? 'grid-cols-1 sm:grid-cols-2'
                : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
            }`}
          >
            {node.children.map((child) => (
              <div key={child.id} className="flex min-w-0 flex-col items-center">
                <DiagramFlowSubtree
                  node={child}
                  stepNumbers={stepNumbers}
                  analyzed={analyzed}
                  focusedNodeId={focusedNodeId}
                  onSelectNode={onSelectNode}
                  registerNodeEl={registerNodeEl}
                />
              </div>
            ))}
          </div>
          <BranchMergeArrow branchCount={node.children.length} />
        </div>
      )}

      {/* Flowchart Step Card */}
      <button
        ref={(el) => registerNodeEl?.(node.id, el)}
        type="button"
        data-testid={`sql-explain-diagram-node-${node.id}`}
        data-focused={isFocused ? 'true' : undefined}
        aria-pressed={isFocused}
        onClick={() => onSelectNode(node.id)}
        className={`w-full max-w-xl cursor-pointer rounded-xl border px-3.5 py-3 text-left transition-all accent-focus ${cardToneClass} ${focusRingClass}`}
      >
        {/* Top row: step badge, plain-English title, semantic pill */}
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <span
              aria-label={`Step ${stepNumber}`}
              className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold tabular-nums ${stepBadgeClass}`}
            >
              {stepNumber}
            </span>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                {tier === 'slow' && (
                  <Flame
                    className="h-3.5 w-3.5 shrink-0 text-rose-400"
                    strokeWidth={SQL_ICON_STROKE}
                    aria-hidden="true"
                  />
                )}
                {tier === 'watch' && (
                  <AlertTriangle
                    className="h-3.5 w-3.5 shrink-0 text-amber-400"
                    strokeWidth={SQL_ICON_STROKE}
                    aria-hidden="true"
                  />
                )}
                {tier === 'fast' && (
                  <Zap
                    className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                    strokeWidth={SQL_ICON_STROKE}
                    aria-hidden="true"
                  />
                )}
                <span className="text-sm font-semibold leading-snug text-slate-100">
                  {displayTitle}
                </span>
              </div>

              {hasSubtitleMeta && (
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                  <span className="font-mono text-slate-400">{node.label}</span>
                  {node.relation && (
                    <span className="rounded border border-slate-700/80 bg-slate-800/80 px-1.5 py-0.25 font-mono text-[10px] text-slate-200">
                      {node.relation}
                    </span>
                  )}
                  {node.indexName && (
                    <span className="rounded border border-emerald-500/35 bg-emerald-950/40 px-1.5 py-0.25 font-mono text-[10px] text-emerald-200">
                      {node.indexName}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            {pill && (
              <span
                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${pill.className}`}
              >
                {pill.label}
              </span>
            )}
            {node.actualLoops !== undefined && node.actualLoops > 1 && (
              <span className="rounded-md border border-rose-500/45 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-rose-200">
                ×{node.actualLoops.toLocaleString()} loops
              </span>
            )}
          </div>
        </div>

        {/* Plain-English 1-line explanation */}
        {node.friendlyDescription && (
          <p className="mt-2 text-xs leading-relaxed text-slate-300">
            {node.friendlyDescription}
          </p>
        )}

        {/* Speed/cost bar + row count */}
        {(showSpeedBar || showRows) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
            {showSpeedBar && (
              <div className="flex min-w-32 flex-1 items-center gap-2">
                <div
                  role="progressbar"
                  aria-label={`${displayTitle} share of execution`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(pctClamped)}
                  className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800/90"
                >
                  <div
                    className={`h-full rounded-full transition-all ${barFillClass}`}
                    style={{
                      width: `${Math.max(
                        hasPct ? pctClamped : 0,
                        hasPct && pctClamped > 0 ? 4 : 0
                      )}%`,
                    }}
                  />
                </div>
                <span
                  className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${
                    tier === 'slow'
                      ? 'text-rose-200'
                      : tier === 'watch'
                        ? 'text-amber-200'
                        : tier === 'fast'
                          ? 'text-emerald-200'
                          : 'text-slate-300'
                  }`}
                >
                  {speedMetricLabel}
                </span>
              </div>
            )}

            {showRows && (
              <span className="shrink-0 rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-300">
                {analyzed && node.actualRows !== undefined
                  ? `${node.actualRows.toLocaleString()} ${node.actualRows === 1 ? 'row' : 'rows'}`
                  : `~${(node.rows ?? 0).toLocaleString()} ${node.rows === 1 ? 'row' : 'rows'}`}
              </span>
            )}
          </div>
        )}

        {/* Optional concise tuning tip for slow/watch steps */}
        {node.tuningTip && (tier === 'slow' || tier === 'watch') && (
          <div
            className={`mt-2 flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-[11px] leading-snug ${
              tier === 'slow'
                ? 'border-rose-500/35 bg-rose-950/35 text-rose-100'
                : 'border-amber-500/35 bg-amber-950/30 text-amber-100'
            }`}
          >
            <Lightbulb
              className={`mt-0.5 h-3 w-3 shrink-0 ${
                tier === 'slow' ? 'text-rose-300' : 'text-amber-300'
              }`}
              strokeWidth={SQL_ICON_STROKE}
              aria-hidden="true"
            />
            <span>{node.tuningTip}</span>
          </div>
        )}
      </button>
    </div>
  );
};

export const ExplainDiagramView: React.FC<ExplainDiagramViewProps> = ({
  nodes,
  analyzed = false,
  focusedNodeId = null,
  onSelectNode,
  registerNodeEl,
}) => {
  const stepNumbers = useMemo(() => buildStepNumbers(nodes), [nodes]);

  if (nodes.length === 0) {
    return (
      <div
        data-testid="sql-explain-diagram"
        className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-slate-950/50 py-10 text-center text-xs text-slate-400"
      >
        <p>No visual steps available for this execution plan.</p>
      </div>
    );
  }

  return (
    <div data-testid="sql-explain-diagram" className="space-y-4">
      {/* Legend & Reading Guide */}
      <div className="rounded-xl border border-slate-700/80 bg-slate-950/60 px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-300">
            Read top-to-bottom: data flows from tables through joins/subqueries to your result
          </p>
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-200">
              <Zap
                className="h-3 w-3 shrink-0 text-emerald-400"
                strokeWidth={SQL_ICON_STROKE}
                aria-hidden="true"
              />
              <span>Fast (Index)</span>
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-200">
              <AlertTriangle
                className="h-3 w-3 shrink-0 text-amber-400"
                strokeWidth={SQL_ICON_STROKE}
                aria-hidden="true"
              />
              <span>Watch (Full Scan / Sort)</span>
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium text-rose-200">
              <Flame
                className="h-3 w-3 shrink-0 text-rose-400"
                strokeWidth={SQL_ICON_STROKE}
                aria-hidden="true"
              />
              <span>Slow Bottleneck (Costly Join / Subquery)</span>
            </span>
          </div>
        </div>
      </div>

      {/* Flowchart Canvas */}
      <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-slate-950/40 p-4">
        <div className="flex flex-col items-center gap-6">
          {nodes.map((root) => (
            <div key={root.id} className="flex w-full flex-col items-center">
              <DiagramFlowSubtree
                node={root}
                stepNumbers={stepNumbers}
                analyzed={analyzed}
                focusedNodeId={focusedNodeId}
                onSelectNode={onSelectNode}
                registerNodeEl={registerNodeEl}
              />
              <SingleFlowArrow />
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1 text-xs font-semibold text-cyan-200">
                <CheckCircle2
                  className="h-3.5 w-3.5 text-cyan-300"
                  strokeWidth={SQL_ICON_STROKE}
                  aria-hidden="true"
                />
                <span>Query Result</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
