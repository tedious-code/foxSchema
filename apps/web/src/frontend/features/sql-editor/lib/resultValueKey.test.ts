import { describe, expect, it } from 'vitest';
import { normalizeResultKey, normalizeResultValue, resultCellsEqual } from '@/features/sql-editor/lib/resultValueKey';
import { resultValuesEqual } from '@/features/sql-editor/lib/resultDataDiff';
import { classifyRowsByKey } from '@/features/sql-editor/lib/resultRowDiff';

describe('normalizeResultValue — dialect representations fold', () => {
  it('folds booleans onto 1/0 so pg boolean meets mysql TINYINT(1)', () => {
    expect(normalizeResultValue(true)).toBe('1');
    expect(normalizeResultValue(false)).toBe('0');
    expect(resultValuesEqual(true, 1)).toBe(true);
    expect(resultValuesEqual(false, 0)).toBe(true);
    expect(resultValuesEqual(true, '1')).toBe(true);
    // Still a real difference, not a representation one.
    expect(resultValuesEqual(true, 0)).toBe(false);
  });

  it('folds DECIMAL scale differences', () => {
    expect(resultValuesEqual('1.50', '1.5')).toBe(true);
    expect(resultValuesEqual('2.0', 2)).toBe(true);
    expect(resultValuesEqual('1.51', '1.5')).toBe(false);
  });

  it('folds bigint and Date representations', () => {
    expect(resultValuesEqual(10n, '10')).toBe(true);
    expect(resultValuesEqual(new Date('2026-01-01T00:00:00Z'), '2026-01-01T00:00:00.000Z')).toBe(
      true
    );
  });

  it('ignores JSON key order (pg jsonb reorders, json does not)', () => {
    expect(resultValuesEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(resultValuesEqual({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe('normalizeResultValue — real differences survive', () => {
  it('keeps zero-padded text distinct from its numeric value', () => {
    // The whole reason numeric folding is restricted to canonical form: '007'
    // in a text key is a different value from 7, and folding them would pair
    // unrelated rows — the bug this module was written to fix.
    expect(resultValuesEqual('007', 7)).toBe(false);
    expect(resultValuesEqual('007', '7')).toBe(false);
  });

  it('keeps exponent text distinct (never a driver numeric rendering)', () => {
    expect(resultValuesEqual('1e3', 1000)).toBe(false);
  });

  it('keeps NULL apart from empty string and zero', () => {
    expect(resultValuesEqual(null, '')).toBe(false);
    expect(resultValuesEqual(null, 0)).toBe(false);
    expect(resultValuesEqual(null, undefined)).toBe(true);
  });

  it('does not fold whitespace-padded numerics', () => {
    expect(resultValuesEqual(' 1', 1)).toBe(false);
  });
});

describe('classifyRowsByKey — object-valued keys', () => {
  const grid = (rows: unknown[][]) => ({ columns: ['id', 'v'], rows });

  it('treats distinct object keys as distinct rows', () => {
    // Regression: String({x:1}) and String({x:2}) both gave "[object Object]",
    // so these matched and produced an UPDATE that overwrote the wrong row.
    const r = classifyRowsByKey({
      source: grid([[{ x: 1 }, 'src']]),
      dest: grid([[{ x: 2 }, 'dst']]),
      keyNames: ['id'],
    });
    expect(r.updates).toHaveLength(0);
    expect(r.inserts).toHaveLength(1);
    expect(r.deletes).toHaveLength(1);
    expect(r.inserts[0]!.keyLabel).not.toContain('[object Object]');
  });

  it('still matches equal object keys regardless of property order', () => {
    const r = classifyRowsByKey({
      source: grid([[{ a: 1, b: 2 }, 'same']]),
      dest: grid([[{ b: 2, a: 1 }, 'same']]),
      keyNames: ['id'],
    });
    expect(r.totalOps).toBe(0);
  });

  it('matches a boolean key against its 1/0 counterpart across dialects', () => {
    const r = classifyRowsByKey({
      source: { columns: ['flag', 'v'], rows: [[true, 'x']] },
      dest: { columns: ['flag', 'v'], rows: [[1, 'x']] },
      keyNames: ['flag'],
    });
    expect(r.totalOps).toBe(0);
  });

  it('still refuses NULL keys', () => {
    const r = classifyRowsByKey({
      source: grid([[null, 'src']]),
      dest: grid([]),
      keyNames: ['id'],
    });
    expect(r.skippedNullKeys).toBe(1);
    expect(r.totalOps).toBe(0);
  });

  it('keeps decimal-looking text keys distinct (VARCHAR sku)', () => {
    // Regression: normalizeResultValue folded '1.50' → '1.5' for row keys too,
    // so classifyRowsByKey treated them as one row and offered an UPDATE that
    // wrote source non-key values onto the destination's '1.5' row.
    expect(normalizeResultKey('1.50')).toBe('1.50');
    expect(normalizeResultKey('1.5')).toBe('1.5');
    // Cell comparison may still fold DECIMAL scale — that is intentional.
    expect(resultValuesEqual('1.50', '1.5')).toBe(true);

    const r = classifyRowsByKey({
      source: { columns: ['sku', 'name'], rows: [['1.50', 'Widget A']] },
      dest: { columns: ['sku', 'name'], rows: [['1.5', 'Widget B']] },
      keyNames: ['sku'],
    });
    expect(r.updates).toHaveLength(0);
    expect(r.inserts).toHaveLength(1);
    expect(r.deletes).toHaveLength(1);
    expect(r.inserts[0]!.keyLabel).toContain('1.50');
    expect(r.deletes[0]!.keyLabel).toContain('1.5');
  });
});

describe('resultCellsEqual — zoneless temporals across dialects', () => {
  // Adapters return DATE / TIMESTAMP without zone as text, each in its own shape.
  it.each([
    ['PG date ↔ SQL Server ISO', '2024-01-15', '2024-01-15T00:00:00.000Z'],
    ['PG timestamp ↔ SQL Server ISO', '2024-01-15 10:20:30', '2024-01-15T10:20:30.000Z'],
    ['Oracle DATE midnight ↔ PG date', '2024-01-15 00:00:00', '2024-01-15'],
    ['Oracle ms ↔ PG µs', '2024-01-15 10:20:30.123', '2024-01-15 10:20:30.123456'],
    ['trailing zeros', '2024-01-15 10:20:30.120', '2024-01-15 10:20:30.12'],
    ['MySQL ↔ PG identical text', '2024-01-15 10:20:30', '2024-01-15 10:20:30'],
  ])('treats %s as the same value', (_label, a, b) => {
    expect(resultCellsEqual(a, b)).toBe(true);
    expect(resultCellsEqual(b, a)).toBe(true);
  });

  it.each([
    ['different day', '2024-01-15', '2024-01-16'],
    ['bare date ↔ non-midnight', '2024-01-15', '2024-01-15 10:20:30'],
    ['different second', '2024-01-15 10:20:30', '2024-01-15T10:20:31.000Z'],
    ['PG trimmed .5 is not .567', '2024-01-15 10:20:30.5', '2024-01-15 10:20:30.567'],
    ['fraction vs none', '2024-01-15 10:20:30', '2024-01-15 10:20:30.5'],
    ['a real offset is not folded', '2024-01-15T10:20:30+02:00', '2024-01-15 10:20:30'],
    ['text that only starts like a date', '2024-01-15 meeting', '2024-01-15'],
  ])('keeps %s different', (_label, a, b) => {
    expect(resultCellsEqual(a, b)).toBe(false);
  });

  it('leaves every other comparison to normalizeResultValue', () => {
    expect(resultCellsEqual('1.50', '1.5')).toBe(true);
    expect(resultCellsEqual(true, 1)).toBe(true);
    expect(resultCellsEqual(null, null)).toBe(true);
    expect(resultCellsEqual(null, '2024-01-15')).toBe(false);
    expect(resultCellsEqual('007', 7)).toBe(false);
  });
});
