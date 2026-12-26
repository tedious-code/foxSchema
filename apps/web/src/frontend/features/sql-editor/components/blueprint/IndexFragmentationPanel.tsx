/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Why the fragmentation probe fell short, and a place to give it another SELECT.
 */
import React from 'react';
import { Play } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { IndexFragmentation } from './useIndexFragmentation';

export function IndexFragmentationPanel({
  fragmentation,
}: {
  fragmentation: IndexFragmentation;
}): React.ReactElement {
  const {
    error,
    warning,
    support,
    showCustom,
    customSql,
    setCustomSql,
    status,
    load,
    toggleCustom,
  } = fragmentation;
  return (
    <div
      className="mb-2 rounded-lg border border-amber-500/30 bg-amber-950/25 px-2.5 py-2 text-[11px] text-amber-100/90 space-y-1.5"
      data-testid="blueprint-frag-custom"
    >
      {error ? <p className="text-rose-200/90">{error}</p> : null}
      {warning ? <p>{warning}</p> : null}
      <p className="text-slate-400">
        Default probe failed or unsupported — paste a SELECT that returns{' '}
        <span className="font-mono text-slate-300">index_name</span>,{' '}
        <span className="font-mono text-slate-300">fragmentation_percent</span>
        {support.customSqlHint ? `. ${support.customSqlHint}` : '.'}
      </p>
      <button data-testid="blueprint-frag-custom-show"
        type="button"
        className="text-[11px] font-bold text-sky-300 hover:text-sky-200"
        onClick={toggleCustom}
      >
        {showCustom ? 'Hide custom SQL' : 'Use custom SQL'}
      </button>
      {showCustom && (
        <div className="space-y-1.5">
          <textarea
            data-testid="blueprint-frag-custom-sql"
            value={customSql}
            onChange={(e) => setCustomSql(e.target.value)}
            rows={6}
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-200 outline-none accent-focus"
            spellCheck={false}
          />
          <button
            type="button"
            data-testid="blueprint-frag-run-custom"
            disabled={status === 'loading' || !customSql.trim()}
            onClick={() => void load({ customSql, preferCustom: true })}
            className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] font-bold text-sky-100 hover:bg-sky-500/25 disabled:opacity-50"
          >
            <Play className="w-3 h-3" strokeWidth={SQL_ICON_STROKE} />
            Run custom probe
          </button>
        </div>
      )}
    </div>
  );
}
