/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Compact inline find bar for DataGrid results — supports instant query input,
 * match count/truncation indicator, keyboard stepping (Enter / Shift+Enter /
 * Escape), and Prev/Next/Close controls.
 */
import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';

export interface GridSearchBarProps {
  open: boolean;
  query: string;
  matchIndex: number;
  matchCount: number;
  truncated?: boolean;
  onQueryChange: (q: string) => void;
  onStep: (delta: -1 | 1) => void;
  onClose: () => void;
}

export const GridSearchBar: React.FC<GridSearchBarProps> = ({
  open,
  query,
  matchIndex,
  matchCount,
  truncated = false,
  onQueryChange,
  onStep,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;
  const hasMatches = matchCount > 0;
  const countText = hasMatches
    ? `${matchIndex + 1} of ${matchCount}${truncated ? '+' : ''}`
    : hasQuery
      ? 'No matches'
      : '';

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onStep(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <div
      role="search"
      aria-label="Find in results"
      data-testid="sql-grid-search-bar"
      className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/95 px-3 py-1.5 text-xs text-slate-200"
    >
      <div className="relative flex min-w-48 max-w-sm flex-1 items-center">
        <Search
          className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400"
          strokeWidth={SQL_ICON_STROKE}
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Find in results…"
          aria-label="Find in results"
          data-testid="sql-grid-search-input"
          className="w-full rounded-md border border-slate-700/80 bg-slate-950/80 py-1 pr-2.5 pl-8 text-xs text-slate-100 placeholder-slate-500 transition-colors focus:border-cyan-500/70 accent-focus"
        />
      </div>

      <span
        data-testid="sql-grid-search-count"
        aria-live="polite"
        className={`min-w-20 font-mono text-[11px] tabular-nums ${
          hasQuery && !hasMatches ? 'text-amber-300' : 'text-slate-400'
        }`}
      >
        {countText}
      </span>

      <div className="flex items-center gap-1">
        <button
          type="button"
          data-testid="sql-grid-search-prev"
          disabled={!hasMatches}
          onClick={() => onStep(-1)}
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/80 text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45 accent-focus"
        >
          <ChevronUp className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
        </button>

        <button
          type="button"
          data-testid="sql-grid-search-next"
          disabled={!hasMatches}
          onClick={() => onStep(1)}
          aria-label="Next match"
          title="Next match (Enter)"
          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/80 text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45 accent-focus"
        >
          <ChevronDown className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
        </button>

        <button
          type="button"
          data-testid="sql-grid-search-close"
          onClick={onClose}
          aria-label="Close find bar"
          title="Close (Esc)"
          className="ml-0.5 inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-700/80 bg-slate-800/80 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-700 hover:text-slate-100 accent-focus"
        >
          <X className="h-3.5 w-3.5" strokeWidth={SQL_ICON_STROKE} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
