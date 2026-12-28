/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Summary statistics for a DataGrid cell selection (single or discontiguous).
 *
 * Computes count, distinct, null/non-null, numeric sum/avg/min/max,
 * lexicographic/ISO-date min/max for non-numeric selections, and average text
 * length — matching what users expect from a spreadsheet or SQL workbench
 * status bar without mutating or copying the underlying grid rows.
 */
import type { GridRange } from './copyGrid';

export interface GridSelectionStats {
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

const INT_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

const DECIMAL_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 4,
});

/**
 * Format a numeric statistic cleanly for status-bar display.
 *
 * Integers have no trailing `.00` noise; decimals keep up to 4 fractional
 * digits with trailing zeros stripped; extreme magnitudes fall back to
 * compact exponential notation so the status bar stays readable.
 */
export function formatStatNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const normalized = Object.is(n, -0) ? 0 : n;
  const abs = Math.abs(normalized);
  if (abs !== 0 && (abs >= 1e12 || abs < 1e-4)) {
    const exp = normalized.toExponential(2);
    return exp.replace(/\.?0+e/, 'e');
  }
  if (Number.isInteger(normalized)) return INT_FORMAT.format(normalized);
  return DECIMAL_FORMAT.format(normalized);
}

/**
 * Parse a cell value as a finite number when it is a numeric primitive or a
 * trimmed numeric string (drivers like `pg` return NUMERIC/BIGINT as strings).
 * Booleans and empty/whitespace strings are explicitly excluded.
 */
function parseNumericCell(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function cellToString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function distinctKey(value: unknown): string {
  if (typeof value === 'string') return `s:${value}`;
  if (typeof value === 'number') return `n:${Object.is(value, -0) ? 0 : value}`;
  if (typeof value === 'boolean') return `b:${value}`;
  if (typeof value === 'bigint') return `i:${value.toString()}`;
  if (value instanceof Date) return `d:${value.toISOString()}`;
  return `o:${cellToString(value)}`;
}

/**
 * Compute aggregate statistics over the cells covered by `selection`.
 *
 * Overlapping `GridRange` rectangles are deduplicated by `(row, visualCol)` so
 * discontiguous or overlapping selections never double-count a cell. Returns
 * `null` when zero valid cells are selected.
 */
export function computeGridSelectionStats(
  rows: readonly (readonly unknown[])[],
  order: readonly number[],
  selection: readonly GridRange[],
  resolveCellValue?: (viewRow: number, srcCol: number, rawValue: unknown) => unknown
): GridSelectionStats | null {
  if (selection.length === 0 || rows.length === 0 || order.length === 0) return null;

  const seenCells = new Set<string>();
  const rowSet = new Set<number>();
  const colSet = new Set<number>();
  const distinctValues = new Set<string>();

  let nonNullCount = 0;
  let nullCount = 0;
  let numericCount = 0;
  let rawSum = 0;
  let numMin = Infinity;
  let numMax = -Infinity;
  let strMin: string | null = null;
  let strMax: string | null = null;
  let textCount = 0;
  let totalTextLength = 0;

  for (const range of selection) {
    const r0 = Math.max(0, Math.min(range.row0, range.row1));
    const r1 = Math.min(rows.length - 1, Math.max(range.row0, range.row1));
    const c0 = Math.max(0, Math.min(range.col0, range.col1));
    const c1 = Math.min(order.length - 1, Math.max(range.col0, range.col1));
    if (r0 > r1 || c0 > c1) continue;

    for (let row = r0; row <= r1; row++) {
      const rowData = rows[row];
      for (let visualCol = c0; visualCol <= c1; visualCol++) {
        const cellKey = `${row}:${visualCol}`;
        if (seenCells.has(cellKey)) continue;
        seenCells.add(cellKey);
        rowSet.add(row);
        colSet.add(visualCol);

        const srcCol = order[visualCol]!;
        const rawValue = rowData?.[srcCol];
        const value = resolveCellValue ? resolveCellValue(row, srcCol, rawValue) : rawValue;
        if (value === null || value === undefined) {
          nullCount++;
          continue;
        }

        nonNullCount++;
        distinctValues.add(distinctKey(value));

        if (typeof value === 'string') {
          textCount++;
          totalTextLength += value.length;
        }

        const num = parseNumericCell(value);
        if (num !== null) {
          numericCount++;
          rawSum += num;
          if (num < numMin) numMin = num;
          if (num > numMax) numMax = num;
        }

        const str = cellToString(value);
        if (strMin === null || str < strMin) strMin = str;
        if (strMax === null || str > strMax) strMax = str;
      }
    }
  }

  if (seenCells.size === 0) return null;

  const allNonNullNumeric = nonNullCount > 0 && numericCount === nonNullCount;
  const min =
    nonNullCount === 0
      ? null
      : allNonNullNumeric
        ? String(Object.is(numMin, -0) ? 0 : numMin)
        : strMin;
  const max =
    nonNullCount === 0
      ? null
      : allNonNullNumeric
        ? String(Object.is(numMax, -0) ? 0 : numMax)
        : strMax;

  return {
    cellCount: seenCells.size,
    rowCount: rowSet.size,
    colCount: colSet.size,
    nonNullCount,
    nullCount,
    distinctCount: distinctValues.size,
    numericCount,
    sum: numericCount > 0 ? rawSum : null,
    avg: numericCount > 0 ? rawSum / numericCount : null,
    min,
    max,
    avgLength: textCount > 0 ? totalTextLength / textCount : null,
  };
}
