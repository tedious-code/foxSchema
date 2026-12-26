/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One index's column list, collapsed when it is long.
 */
import React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import type { IndexColumnOrder } from '../../lib/tableBlueprintSql';

/** Collapse long index column lists in the blueprint index rows. */
const INDEX_COLS_COLLAPSE_AFTER = 3;

export function IndexColumnsLine(props: {
  columns: string[];
  orders?: IndexColumnOrder[];
  filter?: string;
  expanded: boolean;
  onToggle: () => void;
  testId?: string;
}): React.ReactElement {
  const { columns, orders, filter, expanded, onToggle, testId } = props;
  const formatted = columns.map((c, i) => {
    const ord = orders?.[i];
    return ord && ord !== 'ASC' ? `${c} ${ord}` : c;
  });
  const needsCollapse = formatted.length > INDEX_COLS_COLLAPSE_AFTER;
  const shown =
    !needsCollapse || expanded
      ? formatted
      : formatted.slice(0, INDEX_COLS_COLLAPSE_AFTER);
  const hidden = needsCollapse && !expanded ? formatted.length - INDEX_COLS_COLLAPSE_AFTER : 0;

  return (
    <div className="mt-1 min-w-0" data-testid={testId}>
      <div className="font-mono text-[11px] text-slate-400 break-words">
        ({shown.join(', ')}
        {hidden > 0 ? `, …` : ''}
        )
        {filter?.trim() ? (
          <span className="text-sky-300/70"> WHERE {filter.trim()}</span>
        ) : null}
      </div>
      {needsCollapse && (
        <button data-testid={`${testId}-toggle`}
          type="button"
          onClick={onToggle}
          className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] font-bold text-sky-300/90 hover:text-sky-200"
        >
          {expanded ? (
            <>
              <ChevronDown className="w-3 h-3" strokeWidth={SQL_ICON_STROKE} />
              Hide columns
            </>
          ) : (
            <>
              <ChevronRight className="w-3 h-3" strokeWidth={SQL_ICON_STROKE} />
              Show {hidden} more column{hidden === 1 ? '' : 's'}
            </>
          )}
        </button>
      )}
    </div>
  );
}
