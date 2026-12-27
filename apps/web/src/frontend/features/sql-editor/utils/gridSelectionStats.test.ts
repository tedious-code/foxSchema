import { describe, expect, it } from 'vitest';
import {
  computeGridSelectionStats,
  formatStatNumber,
} from '@/features/sql-editor/utils/gridSelectionStats';

describe('computeGridSelectionStats', () => {
  const rows = [
    [1, 'Alice', 100.5, '2026-01-10', null],
    [2, 'Bob', 200, '2026-03-05', '15.25'],
    [3, 'Alice', null, '2026-02-20', '24.75'],
  ];
  const order = [0, 1, 2, 3, 4];

  it('returns null for empty selection, empty rows, empty order, or out-of-bounds ranges', () => {
    expect(computeGridSelectionStats(rows, order, [])).toBeNull();
    expect(computeGridSelectionStats([], order, [{ row0: 0, row1: 0, col0: 0, col1: 0 }])).toBeNull();
    expect(computeGridSelectionStats(rows, [], [{ row0: 0, row1: 0, col0: 0, col1: 0 }])).toBeNull();
    expect(computeGridSelectionStats(rows, order, [{ row0: 10, row1: 12, col0: 0, col1: 0 }])).toBeNull();
  });

  it('computes numeric stats (sum, avg, numeric min/max, nullCount) accurately', () => {
    const stats = computeGridSelectionStats(rows, order, [
      { row0: 0, row1: 2, col0: 2, col1: 2 },
    ]);
    expect(stats).toEqual({
      cellCount: 3,
      rowCount: 3,
      colCount: 1,
      nonNullCount: 2,
      nullCount: 1,
      distinctCount: 2,
      numericCount: 2,
      sum: 300.5,
      avg: 150.25,
      min: '100.5',
      max: '200',
      avgLength: null,
    });
  });

  it('parses driver-returned numeric strings (e.g. Postgres NUMERIC) as numeric', () => {
    const stats = computeGridSelectionStats(rows, order, [
      { row0: 0, row1: 2, col0: 4, col1: 4 },
    ]);
    expect(stats).toEqual({
      cellCount: 3,
      rowCount: 3,
      colCount: 1,
      nonNullCount: 2,
      nullCount: 1,
      distinctCount: 2,
      numericCount: 2,
      sum: 40,
      avg: 20,
      min: '15.25',
      max: '24.75',
      avgLength: 5,
    });
  });

  it('computes lexicographic min/max, distinctCount, and avgLength for text selections', () => {
    const stats = computeGridSelectionStats(rows, order, [
      { row0: 0, row1: 2, col0: 1, col1: 1 },
    ]);
    expect(stats).toEqual({
      cellCount: 3,
      rowCount: 3,
      colCount: 1,
      nonNullCount: 3,
      nullCount: 0,
      distinctCount: 2,
      numericCount: 0,
      sum: null,
      avg: null,
      min: 'Alice',
      max: 'Bob',
      avgLength: (5 + 3 + 5) / 3,
    });
  });

  it('computes ISO-date min/max for date string selections', () => {
    const stats = computeGridSelectionStats(rows, order, [
      { row0: 0, row1: 2, col0: 3, col1: 3 },
    ]);
    expect(stats?.min).toBe('2026-01-10');
    expect(stats?.max).toBe('2026-03-05');
    expect(stats?.numericCount).toBe(0);
    expect(stats?.sum).toBeNull();
    expect(stats?.avg).toBeNull();
  });

  it('deduplicates overlapping GridRange rectangles and handles inverted ranges', () => {
    // Range 1: rows 0..1, col 0 (values 1, 2)
    // Range 2 (inverted, overlapping row 1): rows 2..1, col 0 (values 2, 3)
    const stats = computeGridSelectionStats(rows, order, [
      { row0: 0, row1: 1, col0: 0, col1: 0 },
      { row0: 2, row1: 1, col0: 0, col1: 0 },
    ]);
    expect(stats).toEqual({
      cellCount: 3,
      rowCount: 3,
      colCount: 1,
      nonNullCount: 3,
      nullCount: 0,
      distinctCount: 3,
      numericCount: 3,
      sum: 6,
      avg: 2,
      min: '1',
      max: '3',
      avgLength: null,
    });
  });

  it('respects display column permutation (order)', () => {
    // Reorder so visual col 0 is source col 2 (100.5, 200, null)
    const stats = computeGridSelectionStats(rows, [2, 0, 1], [
      { row0: 0, row1: 1, col0: 0, col1: 0 },
    ]);
    expect(stats?.sum).toBe(300.5);
    expect(stats?.min).toBe('100.5');
    expect(stats?.max).toBe('200');
  });

  it('handles all-NULL selections cleanly', () => {
    const stats = computeGridSelectionStats([[null, undefined]], [0, 1], [
      { row0: 0, row1: 0, col0: 0, col1: 1 },
    ]);
    expect(stats).toEqual({
      cellCount: 2,
      rowCount: 1,
      colCount: 2,
      nonNullCount: 0,
      nullCount: 2,
      distinctCount: 0,
      numericCount: 0,
      sum: null,
      avg: null,
      min: null,
      max: null,
      avgLength: null,
    });
  });

  it('excludes booleans and whitespace strings from numeric aggregation and uses string min/max on mixed types', () => {
    const mixed = [[true, '   ', 10, 2]];
    const stats = computeGridSelectionStats(mixed, [0, 1, 2, 3], [
      { row0: 0, row1: 0, col0: 0, col1: 3 },
    ]);
    expect(stats?.numericCount).toBe(2);
    expect(stats?.sum).toBe(12);
    expect(stats?.avg).toBe(6);
    // Mixed non-null types fall back to lexicographic min/max
    expect(stats?.min).toBe('   ');
    expect(stats?.max).toBe('true');
    expect(stats?.avgLength).toBe(3);
  });

  it('compares negative numbers numerically rather than lexicographically when all non-null are numeric', () => {
    const nums = [[-10], [2], [100]];
    const stats = computeGridSelectionStats(nums, [0], [
      { row0: 0, row1: 2, col0: 0, col1: 0 },
    ]);
    expect(stats?.min).toBe('-10');
    expect(stats?.max).toBe('100');
    expect(stats?.sum).toBe(92);
  });

  it('overlays staged pending cell values via optional cell value resolver', () => {
    const staged = new Map<string, unknown>([['0:1', 'Zoe'], ['1:2', 500]]);
    const statsText = computeGridSelectionStats(
      rows,
      order,
      [{ row0: 0, row1: 2, col0: 1, col1: 1 }],
      (viewRow, srcCol, rawValue) => (staged.has(`${viewRow}:${srcCol}`) ? staged.get(`${viewRow}:${srcCol}`) : rawValue)
    );
    expect(statsText?.min).toBe('Alice');
    expect(statsText?.max).toBe('Zoe');

    const statsNum = computeGridSelectionStats(
      rows,
      order,
      [{ row0: 0, row1: 2, col0: 2, col1: 2 }],
      (viewRow, srcCol, rawValue) => (staged.has(`${viewRow}:${srcCol}`) ? staged.get(`${viewRow}:${srcCol}`) : rawValue)
    );
    expect(statsNum?.min).toBe('100.5');
    expect(statsNum?.max).toBe('500');
    expect(statsNum?.sum).toBe(600.5);
  });
});

describe('formatStatNumber', () => {
  it('formats integers cleanly without trailing .00 noise', () => {
    expect(formatStatNumber(0)).toBe('0');
    expect(formatStatNumber(-0)).toBe('0');
    expect(formatStatNumber(42)).toBe('42');
    expect(formatStatNumber(1234567)).toBe('1,234,567');
  });

  it('formats decimals with compact precision and no trailing zeros', () => {
    expect(formatStatNumber(1.5)).toBe('1.5');
    expect(formatStatNumber(3.1415926)).toBe('3.1416');
    expect(formatStatNumber(10.0)).toBe('10');
    expect(formatStatNumber(-1234.25)).toBe('-1,234.25');
  });

  it('handles extreme magnitudes and non-finite values', () => {
    expect(formatStatNumber(1e15)).toBe('1e+15');
    expect(formatStatNumber(0.0000123)).toBe('1.23e-5');
    expect(formatStatNumber(Number.NaN)).toBe('NaN');
    expect(formatStatNumber(Number.POSITIVE_INFINITY)).toBe('Infinity');
  });
});
