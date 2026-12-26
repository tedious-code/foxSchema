/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Right-side drawer for inspecting full DataGrid cell values — detects JSON
 * objects/arrays for pretty-printing, supports line search/highlighting, row
 * stepping, copy, and file download.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Search,
  X,
} from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';

export interface InspectedCell {
  columnName: string;
  columnType?: string;
  rowIndex: number; // 0-based visible row index
  totalRows: number;
  value: unknown;
}

export interface ValueInspectorDrawerProps {
  cell: InspectedCell | null;
  onClose: () => void;
  onStepRow?: (delta: -1 | 1) => void;
  onCopy?: (text: string) => void;
}

type DetectedFormat = 'NULL' | 'JSON' | 'Text' | 'Number' | 'Boolean' | 'Binary';

interface ParsedCellContent {
  isNull: boolean;
  isJson: boolean;
  format: DetectedFormat;
  rawText: string;
  formattedText: string;
  byteLength: number;
  charLength: number;
  lineCount: number;
}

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

function toHexString(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

function computeUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

function parseCellValue(value: unknown, columnType?: string): ParsedCellContent {
  if (value === null || value === undefined) {
    return {
      isNull: true,
      isJson: false,
      format: 'NULL',
      rawText: '',
      formattedText: '',
      byteLength: 0,
      charLength: 0,
      lineCount: 0,
    };
  }

  if (isBinaryBufferLike(value)) {
    const bytes =
      value instanceof Uint8Array
        ? value
        : value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new Uint8Array((value as { data: number[] }).data);
    const hex = toHexString(bytes);
    return {
      isNull: false,
      isJson: false,
      format: 'Binary',
      rawText: hex,
      formattedText: hex,
      byteLength: bytes.byteLength,
      charLength: hex.length,
      lineCount: countLines(hex),
    };
  }

  if (typeof value === 'boolean') {
    const raw = String(value);
    return {
      isNull: false,
      isJson: false,
      format: 'Boolean',
      rawText: raw,
      formattedText: raw,
      byteLength: raw.length,
      charLength: raw.length,
      lineCount: 1,
    };
  }

  if (typeof value === 'number' || typeof value === 'bigint') {
    const raw = String(value);
    return {
      isNull: false,
      isJson: false,
      format: 'Number',
      rawText: raw,
      formattedText: raw,
      byteLength: raw.length,
      charLength: raw.length,
      lineCount: 1,
    };
  }

  if (value instanceof Date) {
    const raw = value.toISOString();
    return {
      isNull: false,
      isJson: false,
      format: 'Text',
      rawText: raw,
      formattedText: raw,
      byteLength: raw.length,
      charLength: raw.length,
      lineCount: 1,
    };
  }

  if (typeof value === 'object') {
    const raw = JSON.stringify(value);
    const formatted = JSON.stringify(value, null, 2);
    return {
      isNull: false,
      isJson: true,
      format: 'JSON',
      rawText: raw,
      formattedText: formatted,
      byteLength: computeUtf8ByteLength(raw),
      charLength: raw.length,
      lineCount: countLines(formatted),
    };
  }

  const str = String(value);
  const trimmed = str.trim();
  const looksLikeJsonContainer =
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'));

  if (looksLikeJsonContainer) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object') {
        const formatted = JSON.stringify(parsed, null, 2);
        return {
          isNull: false,
          isJson: true,
          format: 'JSON',
          rawText: str,
          formattedText: formatted,
          byteLength: computeUtf8ByteLength(str),
          charLength: str.length,
          lineCount: countLines(formatted),
        };
      }
    } catch {
      // Fall through to plain text/binary detection.
    }
  }

  const isBinaryCol =
    typeof columnType === 'string' &&
    /\b(blob|bytea|binary|varbinary|image)\b/i.test(columnType);

  return {
    isNull: false,
    isJson: false,
    format: isBinaryCol ? 'Binary' : 'Text',
    rawText: str,
    formattedText: str,
    byteLength: computeUtf8ByteLength(str),
    charLength: str.length,
    lineCount: countLines(str),
  };
}

function sanitizeFilenameSegment(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'cell';
}

function highlightLine(line: string, queryLower: string): React.ReactNode {
  if (!queryLower) return line || '\u00A0';
  const lower = line.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lower.indexOf(queryLower, cursor);
  let key = 0;

  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      parts.push(line.slice(cursor, matchIdx));
    }
    const end = matchIdx + queryLower.length;
    parts.push(
      <mark
        key={key++}
        className="rounded-sm bg-amber-400/30 px-0.5 text-amber-200 ring-1 ring-amber-400/40"
      >
        {line.slice(matchIdx, end)}
      </mark>
    );
    cursor = end;
    matchIdx = lower.indexOf(queryLower, cursor);
  }

  if (cursor < line.length) {
    parts.push(line.slice(cursor));
  }
  return parts.length > 0 ? parts : '\u00A0';
}

const FORMAT_BADGE_CLASS: Record<DetectedFormat, string> = {
  NULL: 'border-slate-700 bg-slate-900 text-slate-400',
  JSON: 'border-cyan-500/40 bg-cyan-950/40 text-cyan-300',
  Text: 'border-slate-700 bg-slate-900 text-slate-300',
  Number: 'border-indigo-500/40 bg-indigo-950/40 text-indigo-300',
  Boolean: 'border-violet-500/40 bg-violet-950/40 text-violet-300',
  Binary: 'border-amber-500/40 bg-amber-950/40 text-amber-300',
};

export const ValueInspectorDrawer: React.FC<ValueInspectorDrawerProps> = ({
  cell,
  onClose,
  onStepRow,
  onCopy,
}) => {
  const [viewMode, setViewMode] = useState<'formatted' | 'raw'>('formatted');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cellKey = cell ? `${cell.columnName}::${cell.rowIndex}` : null;

  useEffect(() => {
    setViewMode('formatted');
    setSearch('');
    setCopied(false);
  }, [cellKey]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!cell) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cell, onClose]);

  const parsed = useMemo(
    () => (cell ? parseCellValue(cell.value, cell.columnType) : null),
    [cell]
  );

  const activeText = useMemo(() => {
    if (!parsed || parsed.isNull) return '';
    return parsed.isJson && viewMode === 'formatted'
      ? parsed.formattedText
      : parsed.rawText;
  }, [parsed, viewMode]);

  const activeLineCount = useMemo(() => countLines(activeText), [activeText]);

  const { visibleLines, matchCount } = useMemo(() => {
    if (!parsed || parsed.isNull) {
      return {
        visibleLines: [] as Array<{ lineNumber: number; text: string }>,
        matchCount: 0,
      };
    }
    const allLines = activeText.split(/\r\n|\r|\n/);
    const q = search.trim().toLowerCase();
    if (!q) {
      return {
        visibleLines: allLines.map((text, idx) => ({
          lineNumber: idx + 1,
          text,
        })),
        matchCount: 0,
      };
    }

    const matched: Array<{ lineNumber: number; text: string }> = [];
    let totalMatches = 0;
    for (let i = 0; i < allLines.length; i++) {
      const line = allLines[i];
      const lower = line.toLowerCase();
      let idx = lower.indexOf(q);
      if (idx !== -1) {
        matched.push({ lineNumber: i + 1, text: line });
        while (idx !== -1) {
          totalMatches += 1;
          idx = lower.indexOf(q, idx + q.length);
        }
      }
    }
    return { visibleLines: matched, matchCount: totalMatches };
  }, [parsed, activeText, search]);

  const handleCopy = useCallback(() => {
    if (!parsed) return;
    const textToCopy = parsed.isNull ? 'NULL' : activeText;
    if (onCopy) {
      onCopy(textToCopy);
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(textToCopy);
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1400);
  }, [parsed, activeText, onCopy]);

  const handleDownload = useCallback(() => {
    if (!cell || !parsed || parsed.isNull) return;
    const ext = parsed.isJson ? 'json' : 'txt';
    const mime = parsed.isJson
      ? 'application/json;charset=utf-8'
      : 'text/plain;charset=utf-8';
    const filename = `${sanitizeFilenameSegment(cell.columnName)}_row${cell.rowIndex + 1}.${ext}`;
    const blob = new Blob([activeText], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [cell, parsed, activeText]);

  if (!cell || !parsed) return null;

  const canPrev = Boolean(onStepRow) && cell.rowIndex > 0;
  const canNext = Boolean(onStepRow) && cell.rowIndex < cell.totalRows - 1;
  const queryLower = search.trim().toLowerCase();
  const showLineNumbers = visibleLines.length > 1 || queryLower.length > 0;

  return (
    <aside
      role="dialog"
      aria-label="Cell value inspector"
      data-testid="sql-grid-value-inspector"
      className="flex h-full w-96 max-w-full shrink-0 flex-col border-l border-slate-800 bg-slate-950 text-slate-200 shadow-2xl"
    >
      {/* Header */}
      <header className="flex items-start justify-between gap-2 border-b border-slate-800 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h2
              title={cell.columnName}
              className="truncate font-mono text-xs font-semibold text-slate-100"
            >
              {cell.columnName}
            </h2>
            {cell.columnType && (
              <span
                data-testid="sql-inspector-column-type"
                className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-400"
              >
                {cell.columnType}
              </span>
            )}
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">
            <span className="tabular-nums" data-testid="sql-inspector-row-indicator">
              Row {cell.rowIndex + 1} / {cell.totalRows}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="sql-inspector-prev-row"
            aria-label="Previous row"
            title="Previous row"
            disabled={!canPrev}
            onClick={() => onStepRow?.(-1)}
            className="rounded border border-slate-800 bg-slate-900 p-1 text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 accent-focus"
          >
            <ChevronUp className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} />
          </button>
          <button
            type="button"
            data-testid="sql-inspector-next-row"
            aria-label="Next row"
            title="Next row"
            disabled={!canNext}
            onClick={() => onStepRow?.(1)}
            className="rounded border border-slate-800 bg-slate-900 p-1 text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 accent-focus"
          >
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} />
          </button>
          <button
            type="button"
            data-testid="sql-inspector-close"
            aria-label="Close inspector"
            title="Close (Esc)"
            onClick={onClose}
            className="ml-0.5 rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 accent-focus"
          >
            <X className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} />
          </button>
        </div>
      </header>

      {/* Metadata strip */}
      <div
        data-testid="sql-inspector-meta"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-3 py-1.5 text-[11px]"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="sql-inspector-format-badge"
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide ${FORMAT_BADGE_CLASS[parsed.format]}`}
          >
            {parsed.format}
          </span>
          {!parsed.isNull && (
            <span className="tabular-nums text-slate-400">
              {parsed.charLength.toLocaleString('en-US')}{' '}
              {parsed.charLength === 1 ? 'char' : 'chars'} ·{' '}
              {formatByteSize(parsed.byteLength)} ·{' '}
              {activeLineCount.toLocaleString('en-US')}{' '}
              {activeLineCount === 1 ? 'line' : 'lines'}
            </span>
          )}
        </div>

        {parsed.isJson && (
          <div
            role="group"
            aria-label="Display format"
            className="inline-flex rounded-md border border-slate-800 bg-slate-950 p-0.5"
          >
            <button
              type="button"
              data-testid="sql-inspector-mode-formatted"
              aria-pressed={viewMode === 'formatted'}
              onClick={() => setViewMode('formatted')}
              className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors accent-focus ${
                viewMode === 'formatted'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Formatted
            </button>
            <button
              type="button"
              data-testid="sql-inspector-mode-raw"
              aria-pressed={viewMode === 'raw'}
              onClick={() => setViewMode('raw')}
              className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors accent-focus ${
                viewMode === 'raw'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Raw
            </button>
          </div>
        )}
      </div>

      {/* Search bar */}
      {!parsed.isNull && (
        <div className="flex items-center gap-1.5 border-b border-slate-800/70 px-3 py-2">
          <div className="relative flex flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-slate-500"
              strokeWidth={SQL_ICON_STROKE}
              aria-hidden="true"
            />
            <input
              type="text"
              data-testid="sql-inspector-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter lines…"
              aria-label="Search cell value"
              className="w-full rounded-md border border-slate-700 bg-slate-900 py-1 pl-7 pr-7 text-[11px] text-slate-100 placeholder-slate-500 outline-none accent-focus"
            />
            {search.length > 0 && (
              <button
                type="button"
                data-testid="sql-inspector-search-clear"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute right-1.5 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 accent-focus"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          {queryLower.length > 0 && (
            <span
              data-testid="sql-inspector-search-count"
              className="shrink-0 rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-slate-300"
            >
              {matchCount} {matchCount === 1 ? 'match' : 'matches'}
            </span>
          )}
        </div>
      )}

      {/* Value body */}
      <div
        data-testid="sql-inspector-body"
        className="min-h-0 flex-1 overflow-auto bg-slate-950 p-3 font-mono text-xs leading-relaxed"
      >
        {parsed.isNull ? (
          <div
            data-testid="sql-inspector-null-state"
            className="flex flex-col items-start gap-1 rounded-lg border border-dashed border-slate-800 bg-slate-900/40 p-3 font-sans"
          >
            <span className="font-mono text-xs font-semibold italic text-slate-400">
              NULL
            </span>
            <p className="text-[11px] text-slate-500">
              This cell has no stored value.
            </p>
          </div>
        ) : visibleLines.length === 0 ? (
          <div
            data-testid="sql-inspector-no-match"
            className="flex flex-col items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/40 p-3 font-sans"
          >
            <p className="text-xs text-slate-400">
              No lines match <span className="font-mono text-slate-200">“{search.trim()}”</span>.
            </p>
            <button
              type="button"
              data-testid="sql-inspector-search-reset"
              onClick={() => setSearch('')}
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-cyan-300 hover:border-cyan-500/40 hover:bg-slate-800 accent-focus"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="space-y-0.5">
            {visibleLines.map((line) => (
              <div key={line.lineNumber} className="flex items-start gap-2">
                {showLineNumbers && (
                  <span className="w-8 shrink-0 select-none text-right text-[10px] tabular-nums text-slate-600">
                    {line.lineNumber}
                  </span>
                )}
                <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs text-slate-200">
                  {highlightLine(line.text, queryLower)}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer actions */}
      <footer className="flex items-center justify-between gap-2 border-t border-slate-800 bg-slate-950 px-3 py-2">
        <button
          type="button"
          data-testid="sql-inspector-copy"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition-colors hover:border-cyan-500/40 hover:bg-slate-800 hover:text-cyan-300 accent-focus"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" strokeWidth={SQL_ICON_STROKE} />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5 text-slate-400" strokeWidth={SQL_ICON_STROKE} />
              <span>Copy</span>
            </>
          )}
        </button>

        <button
          type="button"
          data-testid="sql-inspector-download"
          disabled={parsed.isNull}
          onClick={handleDownload}
          title={
            parsed.isNull
              ? 'Nothing to download for NULL'
              : `Download as .${parsed.isJson ? 'json' : 'txt'}`
          }
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition-colors hover:border-cyan-500/40 hover:bg-slate-800 hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-40 accent-focus"
        >
          <Download className="h-3.5 w-3.5 text-slate-400" strokeWidth={SQL_ICON_STROKE} />
          <span>Download {parsed.isJson ? '.json' : '.txt'}</span>
        </button>
      </footer>
    </aside>
  );
};
