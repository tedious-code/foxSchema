/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { findGridMatches, stepMatchIndex } from './gridSearch';

describe('findGridMatches', () => {
  const rows: unknown[][] = [
    [1, 'Alice', null, true],
    [2, 'Bob', 'alice@example.com', false],
    [3, undefined, { role: 'admin' }, new Date('2026-01-15T12:00:00.000Z')],
  ];

  it('returns empty matches when query, rows, or order is empty', () => {
    expect(findGridMatches(rows, [0, 1, 2, 3], '')).toEqual({ matches: [], truncated: false });
    expect(findGridMatches([], [0, 1], 'alice')).toEqual({ matches: [], truncated: false });
    expect(findGridMatches(rows, [], 'alice')).toEqual({ matches: [], truncated: false });
  });

  it('performs case-insensitive substring search in row-major visual order', () => {
    // Reorder columns so col 2 comes before col 1 visually.
    const order = [2, 1, 0];
    const res = findGridMatches(rows, order, 'ALICE');
    expect(res).toEqual({
      matches: [
        { visualRow: 0, visualCol: 1 }, // rows[0][1] === 'Alice'
        { visualRow: 1, visualCol: 0 }, // rows[1][2] === 'alice@example.com'
      ],
      truncated: false,
    });
  });

  it('treats null and undefined cells as "NULL" so searching "null" finds them', () => {
    const res = findGridMatches(rows, [0, 1, 2, 3], 'null');
    expect(res).toEqual({
      matches: [
        { visualRow: 0, visualCol: 2 },
        { visualRow: 2, visualCol: 1 },
      ],
      truncated: false,
    });

    expect(findGridMatches(rows, [0, 1, 2, 3], 'NULL').matches).toHaveLength(2);
  });

  it('matches numbers, booleans, JSON objects, and ISO dates', () => {
    expect(findGridMatches(rows, [0, 1, 2, 3], 'admin').matches).toEqual([
      { visualRow: 2, visualCol: 2 },
    ]);
    expect(findGridMatches(rows, [0, 1, 2, 3], '2026-01-15').matches).toEqual([
      { visualRow: 2, visualCol: 3 },
    ]);
    expect(findGridMatches(rows, [0, 1, 2, 3], 'FALSE').matches).toEqual([
      { visualRow: 1, visualCol: 3 },
    ]);
  });

  it('sets truncated only when matches exceed cap', () => {
    const manyRows = Array.from({ length: 5 }, () => ['match']);

    // Exactly at cap -> not truncated.
    expect(findGridMatches(manyRows, [0], 'match', 5)).toEqual({
      matches: [
        { visualRow: 0, visualCol: 0 },
        { visualRow: 1, visualCol: 0 },
        { visualRow: 2, visualCol: 0 },
        { visualRow: 3, visualCol: 0 },
        { visualRow: 4, visualCol: 0 },
      ],
      truncated: false,
    });

    // Exceeds cap -> stops at cap and sets truncated: true.
    const capped = findGridMatches(manyRows, [0], 'match', 3);
    expect(capped.matches).toHaveLength(3);
    expect(capped.truncated).toBe(true);
  });

  it('defaults cap to 5000', () => {
    const bigRows = Array.from({ length: 5005 }, () => ['x']);
    const res = findGridMatches(bigRows, [0], 'x');
    expect(res.matches).toHaveLength(5000);
    expect(res.truncated).toBe(true);
  });
});

describe('stepMatchIndex', () => {
  it('returns -1 when total is 0 or negative', () => {
    expect(stepMatchIndex(0, 0, 1)).toBe(-1);
    expect(stepMatchIndex(0, 0, -1)).toBe(-1);
    expect(stepMatchIndex(-1, -5, 1)).toBe(-1);
  });

  it('wraps cleanly at both ends', () => {
    expect(stepMatchIndex(0, 4, -1)).toBe(3);
    expect(stepMatchIndex(3, 4, 1)).toBe(0);
    expect(stepMatchIndex(1, 4, 1)).toBe(2);
    expect(stepMatchIndex(2, 4, -1)).toBe(1);
  });

  it('handles single-match lists and out-of-range initial indices', () => {
    expect(stepMatchIndex(0, 1, 1)).toBe(0);
    expect(stepMatchIndex(0, 1, -1)).toBe(0);
    expect(stepMatchIndex(-1, 5, 1)).toBe(0);
    expect(stepMatchIndex(-1, 5, -1)).toBe(4);
  });
});
