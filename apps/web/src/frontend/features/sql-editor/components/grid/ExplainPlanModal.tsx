/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modal for inspecting SQL EXPLAIN execution plans — supports an indented
 * visual tree with warning/index-scan callouts, a scrollable raw plan view,
 * summary metrics, and one-click copy.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  FileText,
  GitBranch,
  Loader2,
  X,
  Zap,
} from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';

export interface ExplainPlanNodeLike {
  id: string;
  label: string;
  relation?: string;
  indexName?: string;
  cost?: string;
  rows?: number;
  warning?: 'seq-scan' | 'full-scan' | 'temp-sort';
  warningText?: string;
  isIndexScan?: boolean;
  details?: string;
  children: ExplainPlanNodeLike[];
}

export interface ExplainPlanLike {
  dialect: string;
  nodes: ExplainPlanNodeLike[];
  rawText: string;
  summary: {
    totalCost?: string;
    estRows?: number;
    warningCount: number;
    indexScanCount: number;
  };
}

export interface ExplainPlanModalProps {
  open: boolean;
  loading?: boolean;
  error?: string | null;
  plan: ExplainPlanLike | null;
  sql?: string;
  onClose: () => void;
  onCopyRaw?: (text: string) => void;
}

const WARNING_LABELS: Record<NonNullable<ExplainPlanNodeLike['warning']>, string> = {
  'seq-scan': 'Sequential scan',
  'full-scan': 'Full table scan',
  'temp-sort': 'Temporary sort',
};

function formatWarningLabel(node: ExplainPlanNodeLike): string {
  if (node.warningText && node.warningText.trim().length > 0) {
    return node.warningText;
  }
  return node.warning ? WARNING_LABELS[node.warning] : 'Warning';
}

interface PlanTreeNodeProps {
  node: ExplainPlanNodeLike;
  depth: number;
}

const PlanTreeNode: React.FC<PlanTreeNodeProps> = ({ node, depth }) => {
  const hasWarning = Boolean(node.warning);
  const isIndex = Boolean(node.isIndexScan) && !hasWarning;

  const cardToneClass = hasWarning
    ? 'border-amber-500/45 bg-amber-950/25'
    : isIndex
      ? 'border-emerald-500/40 bg-emerald-950/20'
      : 'border-slate-700/80 bg-slate-900/70';

  return (
    <div
      data-testid={`sql-explain-node-${node.id}`}
      className={depth > 0 ? 'mt-2 ml-4 border-l border-slate-700/75 pl-3' : 'mt-2 first:mt-0'}
    >
      <div className={`rounded-lg border px-3 py-2 transition-colors ${cardToneClass}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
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
              <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-200">
                <AlertTriangle
                  className="h-3 w-3 shrink-0 text-amber-300"
                  strokeWidth={SQL_ICON_STROKE}
                  aria-hidden="true"
                />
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
          </div>

          {(node.cost !== undefined || node.rows !== undefined) && (
            <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-slate-300">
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
            </div>
          )}
        </div>

        {node.details && (
          <p className="mt-1.5 break-words font-mono text-[11px] leading-relaxed text-slate-400">
            {node.details}
          </p>
        )}
      </div>

      {node.children.length > 0 && (
        <div>
          {node.children.map((child) => (
            <PlanTreeNode key={child.id} node={child} depth={depth + 1} />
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
  onClose,
  onCopyRaw,
}) => {
  const titleId = useId();
  const [mode, setMode] = useState<'tree' | 'raw'>('tree');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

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
    };
  }, []);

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

  if (!open) return null;

  const summary = plan?.summary;
  const warningCount = summary?.warningCount ?? 0;
  const indexScanCount = summary?.indexScanCount ?? 0;
  const canCopy = Boolean(plan?.rawText && !loading);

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
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl"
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

            {!loading && !error && summary && (
              <div className="flex flex-wrap items-center gap-1.5">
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

                {warningCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                    <AlertTriangle
                      className="h-3 w-3 shrink-0 text-amber-300"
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

          <div className="flex items-center gap-2">
            <div
              role="group"
              aria-label="Plan view mode"
              className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/70 p-0.5"
            >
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

        {/* Optional SQL preview */}
        {sql && sql.trim().length > 0 && (
          <div className="border-b border-slate-800/80 bg-slate-950/60 px-4 py-2">
            <p
              title={sql}
              className="truncate font-mono text-[11px] text-slate-400"
            >
              {sql.trim()}
            </p>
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
          ) : mode === 'tree' ? (
            plan.nodes.length > 0 ? (
              <div>
                {plan.nodes.map((node) => (
                  <PlanTreeNode key={node.id} node={node} depth={0} />
                ))}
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
