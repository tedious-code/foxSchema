/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Compact status bar for DataGrid cell selections — shows live summary stats
 * (count, non-null, distinct, sum/avg/min/max) with one-click copy and quick
 * access to the cell value inspector.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Eye } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';

export interface GridStatusBarStats {
  cellCount: number;
  rowCount: number;
  colCount: number;
  nonNullCount: number;
  nullCount: number;
  distinctCount: number;
  numericCount: number;
  sum: number | null;
  avg: number | null;
  min: string | null;
  max: string | null;
  avgLength: number | null;
}

export type GridSelectionStatsLike = GridStatusBarStats;

export interface GridStatusBarProps {
  stats: GridSelectionStatsLike | null;
  onCopyStat?: (label: string, value: string) => void;
  onInspectActive?: () => void;
  canInspect?: boolean;
  emphasis?: boolean;
}

interface StatPill {
  id: string;
  label: string;
  displayValue: string;
  copyValue: string;
  truncate?: boolean;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return value.toLocaleString('en-US');
  return Number(value.toFixed(4)).toLocaleString('en-US', {
    maximumFractionDigits: 4,
  });
}

function formatSelectionCount(stats: GridSelectionStatsLike): {
  display: string;
  copy: string;
} {
  const cells = stats.cellCount.toLocaleString('en-US');
  if (stats.cellCount === 1) {
    return { display: '1 cell', copy: '1' };
  }
  const dims =
    stats.rowCount > 0 && stats.colCount > 0
      ? ` (${stats.rowCount.toLocaleString('en-US')}×${stats.colCount.toLocaleString('en-US')})`
      : '';
  return {
    display: `${cells} cells${dims}`,
    copy: String(stats.cellCount),
  };
}

export const GridStatusBar: React.FC<GridStatusBarProps> = ({
  stats,
  onCopyStat,
  onInspectActive,
  canInspect = false,
  emphasis = false,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const pills = useMemo<StatPill[]>(() => {
    if (!stats) return [];
    const items: StatPill[] = [];

    const sel = formatSelectionCount(stats);
    items.push({
      id: 'selected',
      label: 'Selected',
      displayValue: sel.display,
      copyValue: sel.copy,
    });

    items.push({
      id: 'non-null',
      label: 'Non-null',
      displayValue: stats.nonNullCount.toLocaleString('en-US'),
      copyValue: String(stats.nonNullCount),
    });

    items.push({
      id: 'distinct',
      label: 'Distinct',
      displayValue: stats.distinctCount.toLocaleString('en-US'),
      copyValue: String(stats.distinctCount),
    });

    const hasNumeric = stats.numericCount > 0;
    if (hasNumeric && stats.sum !== null) {
      const formatted = formatNumber(stats.sum);
      items.push({
        id: 'sum',
        label: 'Sum',
        displayValue: formatted,
        copyValue: formatted,
      });
    }
    if (hasNumeric && stats.avg !== null) {
      const formatted = formatNumber(stats.avg);
      items.push({
        id: 'avg',
        label: 'Avg',
        displayValue: formatted,
        copyValue: formatted,
      });
    }
    if (stats.min !== null) {
      items.push({
        id: 'min',
        label: 'Min',
        displayValue: stats.min,
        copyValue: stats.min,
        truncate: true,
      });
    }
    if (stats.max !== null) {
      items.push({
        id: 'max',
        label: 'Max',
        displayValue: stats.max,
        copyValue: stats.max,
        truncate: true,
      });
    }

    return items;
  }, [stats]);

  const handleCopy = useCallback(
    (pill: StatPill) => {
      onCopyStat?.(pill.label, pill.copyValue);
      setCopiedId(pill.id);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        setCopiedId(null);
        timerRef.current = null;
      }, 1400);
    },
    [onCopyStat]
  );

  if (!stats) return null;

  const textSize = emphasis ? 'text-[12px]' : 'text-[11px]';
  const barPadding = emphasis ? 'px-3 py-1.5' : 'px-2.5 py-1';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Selection statistics"
      data-testid="sql-grid-status-bar"
      className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-slate-800 bg-slate-950/95 text-slate-300 ${barPadding}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {pills.map((pill) => {
          const isCopied = copiedId === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              data-testid={`sql-grid-status-stat-${pill.id}`}
              title={`Click to copy ${pill.label}`}
              aria-label={`Copy ${pill.label}: ${pill.copyValue}`}
              onClick={() => handleCopy(pill)}
              className={`group inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 transition-colors accent-focus ${textSize} ${
                isCopied
                  ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-300'
                  : 'border-slate-800 bg-slate-900/80 text-slate-200 hover:border-cyan-500/40 hover:bg-slate-800/80'
              }`}
            >
              <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-slate-400 group-hover:text-slate-300">
                {pill.label}
              </span>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  pill.truncate ? 'max-w-[140px] truncate' : ''
                }`}
              >
                {pill.displayValue}
              </span>
              {isCopied && (
                <Check
                  className="h-3 w-3 shrink-0 text-emerald-400"
                  strokeWidth={SQL_ICON_STROKE}
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>

      {canInspect && onInspectActive && (
        <button
          type="button"
          data-testid="sql-grid-status-inspect"
          title="Inspect active cell value (Space)"
          aria-label="Inspect active cell value"
          onClick={onInspectActive}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/80 px-2 py-0.5 font-medium text-slate-300 transition-colors hover:border-cyan-500/40 hover:bg-slate-800/80 hover:text-cyan-300 accent-focus ${textSize}`}
        >
          <Eye className="h-3.5 w-3.5 text-cyan-400" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
          <span>Inspect</span>
          <kbd className="rounded border border-slate-700 bg-slate-950 px-1 py-0.2 font-mono text-[9px] font-semibold text-slate-400">
            Space
          </kbd>
        </button>
      )}
    </div>
  );
};
