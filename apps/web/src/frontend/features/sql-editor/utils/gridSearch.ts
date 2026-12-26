/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure in-memory substring search helpers for the SQL Editor DataGrid.
 */

export interface GridSearchMatch {
  visualRow: number;
  visualCol: number;
}

const DEFAULT_MATCH_CAP = 5000;

function cellSearchText(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/**
 * Find cells matching `query` (case-insensitive substring) in row-major order
 * across `rows` and the visible column `order`.
 *
 * `null` and `undefined` cells are matched against `'NULL'`, so searching
 * `"null"` locates NULL cells. Stops once `cap` matches have been collected
 * and sets `truncated: true` if at least one additional match exists.
 */
export function findGridMatches(
  rows: readonly (readonly unknown[])[],
  order: readonly number[],
  query: string,
  cap = DEFAULT_MATCH_CAP
): { matches: GridSearchMatch[]; truncated: boolean } {
  if (query.length === 0 || rows.length === 0 || order.length === 0) {
    return { matches: [], truncated: false };
  }

  const limit = Math.max(0, Math.floor(cap));
  const needle = query.toLowerCase();
  const matches: GridSearchMatch[] = [];

  for (let visualRow = 0; visualRow < rows.length; visualRow++) {
    const rowData = rows[visualRow];
    if (!rowData) continue;

    for (let visualCol = 0; visualCol < order.length; visualCol++) {
      const srcCol = order[visualCol]!;
      const haystack = cellSearchText(rowData[srcCol]).toLowerCase();
      if (!haystack.includes(needle)) continue;

      if (matches.length >= limit) {
        return { matches, truncated: true };
      }
      matches.push({ visualRow, visualCol });
    }
  }

  return { matches, truncated: false };
}

/**
 * Advance or rewind the active match index with clean wrap-around.
 *
 * Returns `-1` when `total <= 0`. When `current` is out of range (e.g. `-1`),
 * stepping `+1` lands on `0` and stepping `-1` lands on `total - 1`.
 */
export function stepMatchIndex(current: number, total: number, delta: -1 | 1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) {
    return delta === 1 ? 0 : total - 1;
  }
  return ((current + delta) % total + total) % total;
}
