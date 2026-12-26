/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Vertical single-record inspector view for DataGrid — displays one row at a
 * time as a searchable Column | Type | Value table with row stepping, one-click
 * copy, and optional cell value inspection.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Rows3,
  Search,
  X,
} from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';

export interface RecordViewProps {
  columns: readonly string[];
  columnKinds?: readonly string[];
  rows: readonly unknown[][];
  rowIndex: number; // 0-based visible row index
  onStepRow: (delta: -1 | 1) => void;
  onCopyValue?: (colName: string, value: unknown) => void;
  onInspectCell?: (colIdx: number, rowIndex: number) => void;
  emphasis?: boolean;
}

type KindBadge = 'num' | 'text' | 'date' | 'bool' | 'bin';

const ISO_DATE_RE =
  // eslint-disable-next-line security/detect-unsafe-regex -- false positive: fully anchored, bounded optional groups
  /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const BINARY_RE = /^0x[0-9a-fA-F…]+$/;

const BADGE_CLASS: Record<KindBadge, string> = {
  num: 'border-cyan-500/30 bg-cyan-950/40 text-cyan-300',
  date: 'border-violet-500/30 bg-violet-950/40 text-violet-300',
  bool: 'border-amber-500/30 bg-amber-950/40 text-amber-300',
  bin: 'border-rose-500/30 bg-rose-950/40 text-rose-300',
  text: 'border-slate-700/80 bg-slate-900/70 text-slate-400',
};

function isBinaryBufferLike(value: unknown): boolean {
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return true;
  if (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'Buffer' &&
    Array.isArray((value as { data?: unknown }).data)
  ) {
    return true;
  }
  return false;
}

function toHexPreview(value: unknown): string {
  const bytes =
    value instanceof Uint8Array
      ? value
      : value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array((value as { data: number[] }).data);
  const limit = Math.min(bytes.length, 64);
  const parts: string[] = [];
  for (let i = 0; i < limit; i++) {
    parts.push(bytes[i].toString(16).padStart(2, '0'));
  }
  const suffix = bytes.length > limit ? ` … (${bytes.length} B)` : '';
  return `0x${parts.join('')}${suffix}`;
}

function isJsonString(text: string): boolean {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === 'object' && parsed !== null;
    } catch {
      return false;
    }
  }
  return false;
}

function resolveKindBadge(rawKind: string | undefined, value: unknown): KindBadge {
  if (rawKind) {
    const k = rawKind.trim().toLowerCase();
    if (k === 'num' || k === 'number' || k.includes('int') || k.includes('dec') || k.includes('float') || k.includes('double') || k.includes('numeric')) {
      return 'num';
    }
    if (k === 'bool' || k === 'boolean' || k === 'bit') {
      return 'bool';
    }
    if (k === 'date' || k === 'datetime' || k.includes('time') || k.includes('date')) {
      return 'date';
    }
    if (k === 'bin' || k === 'binary' || k.includes('blob') || k.includes('bytea') || k.includes('varbinary')) {
      return 'bin';
    }
    if (k === 'text' || k === 'string') {
      return 'text';
    }
  }

  if (typeof value === 'number' || typeof value === 'bigint') return 'num';
  if (typeof value === 'boolean') return 'bool';
  if (value instanceof Date) return 'date';
  if (isBinaryBufferLike(value)) return 'bin';
  if (typeof value === 'string') {
    if (ISO_DATE_RE.test(value)) return 'date';
    if (BINARY_RE.test(value)) return 'bin';
  }
  return 'text';
}

interface FormattedRecordValue {
  isNull: boolean;
  display: string;
  useMono: boolean;
}

function formatRecordValue(value: unknown, kind: KindBadge): FormattedRecordValue {
  if (value === null || value === undefined) {
    return { isNull: true, display: 'NULL', useMono: false };
  }
  if (isBinaryBufferLike(value)) {
    return { isNull: false, display: toHexPreview(value), useMono: true };
  }
  if (value instanceof Date) {
    return { isNull: false, display: value.toISOString(), useMono: true };
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return { isNull: false, display: String(value), useMono: true };
  }
  if (typeof value === 'boolean') {
    return { isNull: false, display: value ? 'true' : 'false', useMono: true };
  }
  if (typeof value === 'object') {
    try {
      return { isNull: false, display: JSON.stringify(value), useMono: true };
    } catch {
      return { isNull: false, display: String(value), useMono: true };
    }
  }
  const str = String(value);
  const useMono =
    kind === 'num' ||
    kind === 'date' ||
    kind === 'bin' ||
    kind === 'bool' ||
    isJsonString(str);
  return { isNull: false, display: str, useMono };
}

interface RecordEntry {
  colIdx: number;
  name: string;
  kind: KindBadge;
  rawValue: unknown;
  formatted: FormattedRecordValue;
}

export const RecordView: React.FC<RecordViewProps> = ({
  columns,
  columnKinds,
  rows,
  rowIndex,
  onStepRow,
  onCopyValue,
  onInspectCell,
  emphasis = false,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedColIdx, setCopiedColIdx] = useState<number | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const totalRows = rows.length;
  const hasRows = totalRows > 0;
  const safeRowIndex = hasRows ? Math.min(Math.max(rowIndex, 0), totalRows - 1) : 0;
  const currentRow = hasRows ? rows[safeRowIndex] : undefined;

  const canPrev = hasRows && safeRowIndex > 0;
  const canNext = hasRows && safeRowIndex < totalRows - 1;

  const entries = useMemo<RecordEntry[]>(() => {
    if (!currentRow) return [];
    const needle = searchQuery.trim().toLowerCase();
    const list: RecordEntry[] = [];
    for (let colIdx = 0; colIdx < columns.length; colIdx++) {
      const name = columns[colIdx];
      if (needle && !name.toLowerCase().includes(needle)) continue;
      const rawValue = currentRow[colIdx];
      const kind = resolveKindBadge(columnKinds?.[colIdx], rawValue);
      list.push({
        colIdx,
        name,
        kind,
        rawValue,
        formatted: formatRecordValue(rawValue, kind),
      });
    }
    return list;
  }, [columns, columnKinds, currentRow, searchQuery]);

  const handleCopy = useCallback(
    (colIdx: number, colName: string, value: unknown) => {
      onCopyValue?.(colName, value);
      setCopiedColIdx(colIdx);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedColIdx(null);
        copyTimerRef.current = null;
      }, 1400);
    },
    [onCopyValue]
  );

  const cellTextSize = emphasis ? 'text-xs' : 'text-[11px]';
  const rowPadding = emphasis ? 'py-2' : 'py-1.5';

  return (
    <div
      data-testid="sql-record-view"
      className="flex h-full min-h-0 flex-col bg-slate-950 text-slate-200"
    >
      {/* Top header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/80 p-0.5">
            <button
              type="button"
              data-testid="sql-record-prev-row"
              disabled={!canPrev}
              onClick={() => onStepRow(-1)}
              title="Previous row"
              aria-label="Previous row"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 accent-focus"
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
              <span>Prev</span>
            </button>
            <span
              data-testid="sql-record-row-indicator"
              className="px-2 font-mono text-[11px] font-semibold tabular-nums text-slate-200"
            >
              {hasRows ? `Row ${safeRowIndex + 1} / ${totalRows}` : 'Row 0 / 0'}
            </span>
            <button
              type="button"
              data-testid="sql-record-next-row"
              disabled={!canNext}
              onClick={() => onStepRow(1)}
              title="Next row"
              aria-label="Next row"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 accent-focus"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            </button>
          </div>
          {hasRows && (
            <span className="text-[11px] text-slate-400">
              {searchQuery.trim()
                ? `${entries.length} of ${columns.length} columns`
                : `${columns.length} ${columns.length === 1 ? 'column' : 'columns'}`}
            </span>
          )}
        </div>

        <div className="relative flex min-w-[180px] max-w-[260px] flex-1 items-center">
          <Search
            className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500"
            strokeWidth={SQL_ICON_STROKE}
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter columns…"
            aria-label="Filter columns"
            data-testid="sql-record-search"
            disabled={!hasRows}
            className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1 pl-8 pr-7 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 accent-focus"
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              data-testid="sql-record-search-clear"
              onClick={() => setSearchQuery('')}
              title="Clear column filter"
              aria-label="Clear column filter"
              className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 accent-focus"
            >
              <X className="h-3 w-3" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {!hasRows ? (
        <div
          data-testid="sql-record-empty"
          className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-slate-900/80 text-slate-400">
            <Rows3 className="h-5 w-5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-slate-200">No rows to inspect</p>
          <p className="max-w-sm text-xs text-slate-400">
            Run a query that returns rows or clear active grid filters to view a record column by column.
          </p>
        </div>
      ) : entries.length === 0 ? (
        <div
          data-testid="sql-record-filter-empty"
          className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
        >
          <p className="text-xs font-medium text-slate-300">
            No columns match &ldquo;{searchQuery.trim()}&rdquo;
          </p>
          <button
            type="button"
            data-testid="sql-record-search-clear-empty"
            onClick={() => setSearchQuery('')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-500/40 hover:bg-slate-800 accent-focus"
          >
            <X className="h-3 w-3" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
            <span>Clear filter</span>
          </button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 text-[10px] font-semibold uppercase tracking-wider text-slate-400 backdrop-blur-sm">
              <tr>
                <th scope="col" className="w-[28%] min-w-[140px] px-3 py-2">
                  Column
                </th>
                <th scope="col" className="w-[72px] px-2 py-2">
                  Type
                </th>
                <th scope="col" className="px-3 py-2">
                  Value
                </th>
                <th scope="col" className="w-[84px] px-2 py-2 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {entries.map((entry) => {
                const isCopied = copiedColIdx === entry.colIdx;
                return (
                  <tr
                    key={entry.colIdx}
                    className="group transition-colors hover:bg-slate-900/60"
                  >
                    <td
                      className={`align-top px-3 font-medium text-slate-200 ${rowPadding} ${cellTextSize}`}
                    >
                      <span className="break-words">{entry.name}</span>
                    </td>
                    <td className={`align-top px-2 ${rowPadding}`}>
                      <span
                        className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase leading-none ${BADGE_CLASS[entry.kind]}`}
                      >
                        {entry.kind}
                      </span>
                    </td>
                    <td
                      className={`align-top px-3 ${rowPadding} ${cellTextSize}`}
                    >
                      {entry.formatted.isNull ? (
                        <span className="italic text-slate-500">NULL</span>
                      ) : (
                        <span
                          className={`block max-w-full whitespace-pre-wrap break-words ${
                            entry.formatted.useMono
                              ? 'font-mono tabular-nums text-slate-100'
                              : 'text-slate-200'
                          }`}
                        >
                          {entry.formatted.display}
                        </span>
                      )}
                    </td>
                    <td className={`align-top px-2 text-right ${rowPadding}`}>
                      <div className="inline-flex items-center justify-end gap-1 opacity-80 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          data-testid={`sql-record-copy-${entry.colIdx}`}
                          onClick={() =>
                            handleCopy(entry.colIdx, entry.name, entry.rawValue)
                          }
                          title={isCopied ? 'Copied' : `Copy ${entry.name} value`}
                          aria-label={`Copy ${entry.name} value`}
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition-colors accent-focus ${
                            isCopied
                              ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-400'
                              : 'border-slate-800 bg-slate-900/80 text-slate-400 hover:border-cyan-500/40 hover:bg-slate-800 hover:text-slate-100'
                          }`}
                        >
                          {isCopied ? (
                            <Check
                              className="h-3.5 w-3.5"
                              strokeWidth={SQL_ICON_STROKE}
                              aria-hidden="true"
                            />
                          ) : (
                            <Copy
                              className="h-3.5 w-3.5"
                              strokeWidth={SQL_ICON_STROKE}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                        {onInspectCell && (
                          <button
                            type="button"
                            data-testid={`sql-record-inspect-${entry.colIdx}`}
                            onClick={() => onInspectCell(entry.colIdx, safeRowIndex)}
                            title={`Inspect ${entry.name} value`}
                            aria-label={`Inspect ${entry.name} value`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-800 bg-slate-900/80 text-slate-400 transition-colors hover:border-cyan-500/40 hover:bg-slate-800 hover:text-cyan-300 accent-focus"
                          >
                            <Eye
                              className="h-3.5 w-3.5"
                              strokeWidth={SQL_ICON_STROKE}
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
