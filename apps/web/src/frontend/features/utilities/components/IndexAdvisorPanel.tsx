/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe Index Advisor panel rendered inside IndexManagementModal.
 *
 * 100% read-only analysis with SQL previews and lock-impact badges.
 * Never auto-executes: Drop routes through IndexManagementModal's confirmed
 * drop flow (requiring utility.index.drop + editor.ddl), and CREATE INDEX
 * requires editor.ddl plus an explicit confirmation preview dialog.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Database,
  HardDrive,
  Info,
  Link2,
  Loader2,
  Play,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { formatBytes } from '@foxschema/ui-shared';
import { toast } from '@/platform/toastStore';
import { writeClipboard } from '@/shared/utils/clipboard';
import { sectionLabelCls } from '@/shared/components/surfaces';
import type {
  IndexAdvisorFinding,
  IndexAdvisorFindingKind,
  IndexAdvisorLockTone,
  IndexAdvisorResult,
  IndexAdvisorSeverity,
} from '../lib/indexAdvisor';

export type AdvisorCategoryFilter = 'all' | IndexAdvisorFindingKind;

export interface IndexAdvisorPanelProps {
  dialect: string;
  connectionName?: string;
  analysis: IndexAdvisorResult;
  loadingSchema?: boolean;
  loadingFrag?: boolean;
  /** True only when user has both utility.index.drop and editor.ddl. */
  canDropIndexes: boolean;
  /** True only when user has editor.ddl. */
  canCreateIndexes: boolean;
  runningAction?: boolean;
  safeMode?: boolean;
  onRequestDropIndex?: (finding: IndexAdvisorFinding) => void;
  onExecuteCreateSql?: (finding: IndexAdvisorFinding) => Promise<void> | void;
}

function severityBadgeCls(severity: IndexAdvisorSeverity): string {
  if (severity === 'high') {
    return 'border-rose-500/40 bg-rose-500/15 text-rose-200';
  }
  if (severity === 'medium') {
    return 'border-amber-500/40 bg-amber-500/15 text-amber-200';
  }
  return 'border-slate-600 bg-slate-800 text-slate-300';
}

function categoryBadgeLabel(finding: IndexAdvisorFinding): string {
  if (finding.kind === 'unused') return 'Unused';
  if (finding.kind === 'missing-fk') return 'Unindexed FK';
  return finding.duplicateReason === 'exact' ? 'Exact Duplicate' : 'Redundant Prefix';
}

function categoryBadgeCls(kind: IndexAdvisorFindingKind): string {
  if (kind === 'missing-fk') {
    return 'border-sky-500/40 bg-sky-500/15 text-sky-200';
  }
  if (kind === 'duplicate') {
    return 'border-violet-500/40 bg-violet-500/15 text-violet-200';
  }
  return 'border-amber-500/40 bg-amber-500/15 text-amber-200';
}

function lockBadgeCls(tone: IndexAdvisorLockTone): string {
  if (tone === 'online') {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200';
  }
  if (tone === 'brief') {
    return 'border-amber-500/40 bg-amber-500/10 text-amber-200';
  }
  return 'border-rose-500/40 bg-rose-500/10 text-rose-200';
}

export const IndexAdvisorPanel: React.FC<IndexAdvisorPanelProps> = ({
  dialect,
  connectionName,
  analysis,
  loadingSchema = false,
  loadingFrag = false,
  canDropIndexes,
  canCreateIndexes,
  runningAction = false,
  safeMode = false,
  onRequestDropIndex,
  onExecuteCreateSql,
}) => {
  const [category, setCategory] = useState<AdvisorCategoryFilter>('all');
  const [confirmCreate, setConfirmCreate] = useState<IndexAdvisorFinding | null>(null);
  const [runningCreate, setRunningCreate] = useState(false);
  const cancelCreateBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!confirmCreate) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelCreateBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !runningCreate) {
        e.preventDefault();
        setConfirmCreate(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [confirmCreate, runningCreate]);

  const visibleFindings = useMemo(() => {
    if (category === 'all') return analysis.findings;
    return analysis.findings.filter((f) => f.kind === category);
  }, [analysis.findings, category]);

  const { summary } = analysis;

  const filterTabs: Array<{
    id: AdvisorCategoryFilter;
    label: string;
    count: number;
    testId: string;
  }> = [
    { id: 'all', label: 'All', count: summary.total, testId: 'index-advisor-filter-all' },
    { id: 'unused', label: 'Unused', count: summary.unusedCount, testId: 'index-advisor-filter-unused' },
    {
      id: 'duplicate',
      label: 'Duplicate / Redundant',
      count: summary.duplicateCount,
      testId: 'index-advisor-filter-duplicate',
    },
    {
      id: 'missing-fk',
      label: 'Unindexed FKs',
      count: summary.missingFkCount,
      testId: 'index-advisor-filter-missing-fk',
    },
  ];

  const handleCopySql = (sql: string, label: string) => {
    void writeClipboard(sql).then((ok) =>
      toast({
        tone: ok ? 'success' : 'warning',
        title: ok ? `${label} copied` : 'Copy failed',
      }),
    );
  };

  const handleConfirmCreateRun = async () => {
    if (!confirmCreate || !onExecuteCreateSql || !canCreateIndexes) return;
    setRunningCreate(true);
    try {
      await onExecuteCreateSql(confirmCreate);
    } finally {
      setRunningCreate(false);
      setConfirmCreate(null);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-4" data-testid="index-advisor-panel">
      {/* Filter pills + Reclaimable storage summary */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Advisor categories">
          {filterTabs.map((tab) => {
            const active = category === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={tab.testId}
                onClick={() => setCategory(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                  active
                    ? 'border-amber-500/50 bg-amber-500/20 text-amber-100'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] tabular-nums ${
                    active ? 'bg-amber-500/30 text-amber-100' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {summary.hasSizeData && summary.reclaimableBytes > 0 && (
            <span
              data-testid="index-advisor-reclaimable"
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-200 tabular-nums"
              title="Estimated disk space reclaimable by dropping unused and duplicate indexes (deduplicated)"
            >
              <HardDrive className="h-3.5 w-3.5" />
              Reclaimable: {formatBytes(summary.reclaimableBytes)}
            </span>
          )}
          {!canDropIndexes && !canCreateIndexes && (
            <span
              data-testid="index-advisor-readonly-badge"
              className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-400"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-slate-400" />
              Read-only preview
            </span>
          )}
        </div>
      </div>

      {/* Dialect unsupported notice (e.g. Redshift / ClickHouse) */}
      {analysis.unsupportedReason ? (
        <div
          data-testid="index-advisor-unsupported"
          className="flex items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-5 text-xs text-slate-300"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div className="space-y-1">
            <p className="font-semibold text-slate-100">
              Safe Index Advisor is not applicable to {dialect || 'this engine'}
            </p>
            <p className="text-slate-400">{analysis.unsupportedReason}</p>
          </div>
        </div>
      ) : (
        <>
      {/* Info banner when usage stats are not yet available */}
      {!loadingSchema && !loadingFrag && !summary.hasUsageStats && (category === 'all' || category === 'unused') && (
        <div
          data-testid="index-advisor-no-usage-note"
          className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-400"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span>
            Index scan counts are not loaded or not exposed by{' '}
            <span className="font-mono text-slate-300">{dialect || 'this engine'}</span>. Duplicate/redundant
            index and unindexed foreign key checks still run directly from schema metadata.
          </span>
        </div>
      )}

      {/* Findings list or empty state */}
      {loadingSchema ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
          Analyzing schema indexes…
        </div>
      ) : visibleFindings.length === 0 ? (
        <div
          data-testid="index-advisor-empty"
          className="flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-900/40 px-6 py-10 text-center"
        >
          <CheckCircle2 className="h-7 w-7 text-emerald-400" />
          <p className="text-sm font-semibold text-slate-200">
            {summary.total === 0
              ? 'No index recommendations right now'
              : `No findings in "${filterTabs.find((t) => t.id === category)?.label}"`}
          </p>
          <p className="max-w-md text-xs text-slate-400">
            {summary.total === 0
              ? 'Your loaded schema has no duplicate/redundant prefix indexes, unindexed foreign keys, or detected zero-scan secondary indexes.'
              : 'Switch to another category pill above to inspect other recommendations.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3" data-testid="index-advisor-list">
          {visibleFindings.map((finding) => {
            const isDropCandidate = finding.kind === 'unused' || finding.kind === 'duplicate';
            const showDropBtn =
              isDropCandidate &&
              canDropIndexes &&
              !finding.isConstraintBacked &&
              Boolean(onRequestDropIndex);
            const showCreateBtn =
              finding.kind === 'missing-fk' &&
              canCreateIndexes &&
              Boolean(onExecuteCreateSql);

            return (
              <article
                key={finding.id}
                data-testid={`index-advisor-card-${finding.id}`}
                className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 space-y-2.5"
              >
                {/* Header row */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${categoryBadgeCls(finding.kind)}`}
                      >
                        {categoryBadgeLabel(finding)}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${severityBadgeCls(finding.severity)}`}
                      >
                        {finding.severity}
                      </span>
                      <span
                        data-testid={`index-advisor-lock-${finding.id}`}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${lockBadgeCls(finding.lockImpactTone)}`}
                        title="Expected locking behavior when running this DDL"
                      >
                        <Sparkles className="h-2.5 w-2.5" />
                        {finding.lockImpactLabel}
                      </span>
                      {finding.reclaimableBytes != null && finding.reclaimableBytes > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 tabular-nums">
                          <HardDrive className="h-2.5 w-2.5" />
                          {formatBytes(finding.reclaimableBytes)}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <Database className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      <span className="font-mono font-semibold text-slate-100">{finding.tableName}</span>
                      <span className="text-slate-500">·</span>
                      <span className="font-mono font-semibold text-amber-200">
                        {finding.kind === 'missing-fk' ? finding.foreignKeyName : finding.indexName}
                      </span>
                      {finding.columns.length > 0 && (
                        <span className="font-mono text-[11px] text-slate-400">
                          ({finding.columns.join(', ')})
                        </span>
                      )}
                      {finding.kind === 'missing-fk' && finding.referencedTable && (
                        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-300">
                          <Link2 className="h-3 w-3" />
                          {finding.referencedTable}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Plain-English explanation */}
                <p className="text-xs leading-relaxed text-slate-300">{finding.explanation}</p>

                {/* SQL Preview & Actions */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={sectionLabelCls}>
                      Safe SQL Preview
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`index-advisor-copy-${finding.id}`}
                        onClick={() =>
                          handleCopySql(
                            finding.sql,
                            finding.kind === 'missing-fk' ? 'CREATE INDEX SQL' : 'DROP INDEX SQL',
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
                      >
                        <Copy className="h-3 w-3" />
                        {finding.kind === 'missing-fk' ? 'Copy CREATE SQL' : 'Copy SQL'}
                      </button>

                      {showDropBtn && (
                        <button
                          type="button"
                          data-testid={`index-advisor-drop-${finding.id}`}
                          disabled={runningAction || runningCreate}
                          onClick={() => onRequestDropIndex?.(finding)}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-bold text-rose-100 hover:border-rose-400/70 hover:bg-rose-500/20 disabled:opacity-40"
                        >
                          <Trash2 className="h-3 w-3" />
                          Drop index
                        </button>
                      )}

                      {showCreateBtn && (
                        <button
                          type="button"
                          data-testid={`index-advisor-create-${finding.id}`}
                          disabled={runningAction || runningCreate}
                          onClick={() => setConfirmCreate(finding)}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-100 hover:border-emerald-400/70 hover:bg-emerald-500/25 disabled:opacity-40"
                        >
                          <Play className="h-3 w-3" />
                          Run CREATE SQL
                        </button>
                      )}
                    </div>
                  </div>

                  <pre
                    data-testid={`index-advisor-sql-${finding.id}`}
                    className="overflow-x-auto rounded-md border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all"
                  >
                    {finding.sql}
                  </pre>
                </div>
              </article>
            );
          })}
        </div>
      )}
        </>
      )}

      {/* Explicit Confirmation Preview Dialog for Run CREATE SQL */}
      {confirmCreate &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4"
            onClick={() => !runningCreate && setConfirmCreate(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="index-advisor-confirm-create-title"
              className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-3"
              onClick={(e) => e.stopPropagation()}
              data-testid="index-advisor-confirm-create"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                <h3
                  id="index-advisor-confirm-create-title"
                  className="text-sm font-bold text-slate-100"
                >
                  Confirm CREATE INDEX
                </h3>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                Create supporting index{' '}
                <span className="font-mono font-semibold text-amber-200">{confirmCreate.indexName}</span>{' '}
                on <span className="font-mono font-semibold text-slate-100">{confirmCreate.tableName}</span>
                {connectionName ? (
                  <>
                    {' '}
                    using <span className="font-mono text-amber-200">{connectionName}</span>
                  </>
                ) : null}
                ?
              </p>

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold ${lockBadgeCls(confirmCreate.lockImpactTone)}`}
                >
                  Lock impact: {confirmCreate.lockImpactLabel}
                </span>
                {safeMode && (
                  <span className="text-amber-300">
                    Safe mode is on — verify the exact SQL below before executing.
                  </span>
                )}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase text-slate-500">Exact SQL to execute</span>
                  <button
                    type="button"
                    data-testid="index-advisor-confirm-create-copy"
                    onClick={() => handleCopySql(confirmCreate.sql, 'CREATE INDEX SQL')}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-300 hover:bg-slate-800"
                  >
                    <Copy className="h-3 w-3" />
                    Copy SQL
                  </button>
                </div>
                <pre
                  data-testid="index-advisor-confirm-create-sql"
                  className="max-h-40 overflow-auto rounded-md border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-emerald-200 whitespace-pre-wrap break-all"
                >
                  {confirmCreate.sql}
                </pre>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  ref={cancelCreateBtnRef}
                  type="button"
                  data-testid="index-advisor-confirm-create-cancel"
                  disabled={runningCreate}
                  onClick={() => setConfirmCreate(null)}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-400 hover:text-slate-200 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="index-advisor-confirm-create-run"
                  disabled={runningCreate}
                  onClick={() => void handleConfirmCreateRun()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/50 bg-emerald-500/20 px-3 py-1.5 text-xs font-bold text-emerald-50 hover:bg-emerald-500/30 disabled:opacity-50"
                >
                  {runningCreate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Run CREATE INDEX
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
