// @vitest-environment jsdom
/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import {
  buildStagedUpdatePlans,
  cellEditKey,
  isCellInlineEditable,
  useInlineCellEdit,
  valuesEqual,
  type PendingCellEdit,
} from '@/features/sql-editor/components/grid/useInlineCellEdit';

afterEach(cleanup);
import {
  assessPeekEditability,
  type PeekEditability,
} from '@/features/sql-editor/lib/rowDml';
import type { TableSchema } from '@/shared/lib/types';

const usersTable: TableSchema = {
  name: 'public.users',
  objectType: 'TABLE',
  columns: [
    { name: 'id', type: 'integer', nullable: false, primaryKey: true, identity: true },
    { name: 'email', type: 'text', nullable: false, primaryKey: false },
    { name: 'name', type: 'text', nullable: true, primaryKey: false },
    { name: 'age', type: 'integer', nullable: true, primaryKey: false },
  ],
  indices: [],
  foreignKeys: [],
  primaryKey: { columns: ['id'] },
};

const usersEditability = assessPeekEditability({
  dialect: 'postgres',
  table: usersTable,
  resultColumns: ['id', 'email', 'name', 'age'],
});

describe('cellEditKey', () => {
  it('produces unambiguous keys for distinct coordinates', () => {
    expect(cellEditKey(0, 0)).toBe('0:0');
    expect(cellEditKey(1, 12)).not.toBe(cellEditKey(11, 2));
  });
});

describe('valuesEqual', () => {
  it('treats null and undefined as equal and distinct from empty string, zero, or false', () => {
    expect(valuesEqual(null, null)).toBe(true);
    expect(valuesEqual(undefined, undefined)).toBe(true);
    expect(valuesEqual(null, undefined)).toBe(true);
    expect(valuesEqual(undefined, null)).toBe(true);

    expect(valuesEqual(null, '')).toBe(false);
    expect(valuesEqual(null, 0)).toBe(false);
    expect(valuesEqual(null, false)).toBe(false);
    expect(valuesEqual(undefined, '')).toBe(false);
  });

  it('handles exact primitive equality, NaN, and signed zero', () => {
    expect(valuesEqual('Ada', 'Ada')).toBe(true);
    expect(valuesEqual('Ada', 'Grace')).toBe(false);
    expect(valuesEqual(42, 42)).toBe(true);
    expect(valuesEqual(0, -0)).toBe(true);
    expect(valuesEqual(Number.NaN, Number.NaN)).toBe(true);
    expect(valuesEqual(true, true)).toBe(true);
    expect(valuesEqual(true, false)).toBe(false);
  });

  it('normalizes string/number equivalence without false positives', () => {
    expect(valuesEqual(42, '42')).toBe(true);
    expect(valuesEqual('42', 42)).toBe(true);
    expect(valuesEqual(42, ' 42 ')).toBe(true);
    expect(valuesEqual(42, '42.0')).toBe(true);
    expect(valuesEqual(3.14, '3.14')).toBe(true);
    expect(valuesEqual(-7, '-7')).toBe(true);

    expect(valuesEqual(0, '')).toBe(false);
    expect(valuesEqual(0, '   ')).toBe(false);
    expect(valuesEqual(42, 'abc')).toBe(false);
    // Two strings are compared verbatim, not coerced numerically.
    expect(valuesEqual('42', '42.0')).toBe(false);
    // Integers beyond MAX_SAFE_INTEGER must not silently match rounded numbers.
    expect(valuesEqual(9007199254740992, '9007199254740993')).toBe(false);
  });

  it('compares objects structurally and handles circular references safely', () => {
    expect(valuesEqual({ a: 1 }, { a: 1 })).toBe(true);
    expect(valuesEqual({ a: 1 }, { a: 2 })).toBe(false);

    const circularA: Record<string, unknown> = {};
    circularA.self = circularA;
    const circularB: Record<string, unknown> = {};
    circularB.self = circularB;
    expect(valuesEqual(circularA, circularB)).toBe(false);
    expect(valuesEqual(circularA, circularA)).toBe(true);
  });
});

describe('isCellInlineEditable', () => {
  it('returns true for editable non-key non-binary columns (case-insensitive)', () => {
    expect(
      isCellInlineEditable({
        colName: 'email',
        editability: usersEditability,
        table: usersTable,
      })
    ).toBe(true);
    expect(
      isCellInlineEditable({
        colName: 'NAME',
        editability: usersEditability,
        table: usersTable,
      })
    ).toBe(true);
  });

  it('returns false when editability is false or column is empty / unknown', () => {
    const readOnly: PeekEditability = {
      editable: false,
      reason: 'Read-only dialect',
      keyColumns: [],
      editableColumns: ['email'],
      identityColumns: new Set(),
    };
    expect(
      isCellInlineEditable({ colName: 'email', editability: readOnly, table: usersTable })
    ).toBe(false);
    expect(
      isCellInlineEditable({ colName: '', editability: usersEditability, table: usersTable })
    ).toBe(false);
    expect(
      isCellInlineEditable({
        colName: 'computed_col',
        editability: usersEditability,
        table: usersTable,
      })
    ).toBe(false);
  });

  it('returns false for key columns (case-insensitive)', () => {
    expect(
      isCellInlineEditable({ colName: 'id', editability: usersEditability, table: usersTable })
    ).toBe(false);
    expect(
      isCellInlineEditable({ colName: 'ID', editability: usersEditability, table: usersTable })
    ).toBe(false);
  });

  it('returns false for binary columns even if present in editableColumns', () => {
    const tableWithBlob: TableSchema = {
      ...usersTable,
      columns: [
        ...usersTable.columns,
        { name: 'avatar', type: 'bytea', nullable: true, primaryKey: false },
      ],
    };
    const syntheticEditability: PeekEditability = {
      editable: true,
      keyColumns: [{ name: 'id', resultIndex: 0 }],
      editableColumns: ['id', 'email', 'avatar'],
      identityColumns: new Set(['id']),
    };
    expect(
      isCellInlineEditable({
        colName: 'avatar',
        editability: syntheticEditability,
        table: tableWithBlob,
      })
    ).toBe(false);
    expect(
      isCellInlineEditable({
        colName: 'email',
        editability: syntheticEditability,
        table: undefined,
      })
    ).toBe(true);
  });
});

describe('buildStagedUpdatePlans', () => {
  const columns = ['id', 'email', 'name', 'age'];
  const rows: unknown[][] = [
    [1, 'ada@example.com', 'Ada', 36],
    [2, 'grace@example.com', 'Grace', 85],
    [3, 'alan@example.com', 'Alan', 41],
  ];

  it('returns empty results when there are no edits', () => {
    const res = buildStagedUpdatePlans({
      edits: [],
      dialect: 'postgres',
      tableName: 'public.users',
      table: usersTable,
      columns,
      rows,
      editability: usersEditability,
    });
    expect(res).toEqual({ updates: [], errors: [] });
  });

  it('returns an error when editability is false', () => {
    const res = buildStagedUpdatePlans({
      edits: [
        { rowIdx: 0, colIdx: 2, colName: 'name', originalValue: 'Ada', nextValue: 'Ada L.' },
      ],
      dialect: 'clickhouse',
      tableName: 'public.users',
      table: usersTable,
      columns,
      rows,
      editability: assessPeekEditability({
        dialect: 'clickhouse',
        table: usersTable,
        resultColumns: columns,
      }),
    });
    expect(res.updates).toEqual([]);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toBeTruthy();
  });

  it('groups edits by rowIdx sorted ascending and generates bound UPDATE plans', () => {
    const edits: PendingCellEdit[] = [
      { rowIdx: 2, colIdx: 2, colName: 'name', originalValue: 'Alan', nextValue: 'Alan Turing' },
      { rowIdx: 0, colIdx: 1, colName: 'email', originalValue: 'ada@example.com', nextValue: 'ada@lovelace.dev' },
      { rowIdx: 0, colIdx: 2, colName: 'name', originalValue: 'Ada', nextValue: null },
    ];

    const res = buildStagedUpdatePlans({
      edits,
      dialect: 'postgres',
      tableName: 'public.users',
      table: usersTable,
      columns,
      rows,
      editability: usersEditability,
    });

    expect(res.errors).toEqual([]);
    expect(res.updates).toHaveLength(2);
    expect(res.updates.map((u) => u.rowIdx)).toEqual([0, 2]);

    const row0 = res.updates[0]!;
    expect(row0.changedCols).toEqual(['email', 'name']);
    expect(row0.plan.kind).toBe('update');
    expect(row0.plan.sql).toBe(
      'UPDATE "public"."users" SET "email" = $1, "name" = $2 WHERE "id" = $3'
    );
    expect(row0.plan.params).toEqual(['ada@lovelace.dev', null, 1]);

    const row2 = res.updates[1]!;
    expect(row2.changedCols).toEqual(['name']);
    expect(row2.plan.sql).toBe('UPDATE "public"."users" SET "name" = $1 WHERE "id" = $2');
    expect(row2.plan.params).toEqual(['Alan Turing', 3]);
  });

  it('supports dialect-specific SQL via buildPeekUpdate (MySQL & Oracle DATE)', () => {
    const mysqlRes = buildStagedUpdatePlans({
      edits: [
        { rowIdx: 1, colIdx: 2, colName: 'name', originalValue: 'Grace', nextValue: 'Grace Hopper' },
      ],
      dialect: 'mysql',
      tableName: 'users',
      schema: 'app',
      table: usersTable,
      columns,
      rows,
      editability: assessPeekEditability({
        dialect: 'mysql',
        table: usersTable,
        resultColumns: columns,
      }),
    });
    expect(mysqlRes.errors).toEqual([]);
    expect(mysqlRes.updates[0]?.plan.sql).toBe(
      'UPDATE `app`.`users` SET `name` = ? WHERE `id` = ?'
    );
    expect(mysqlRes.updates[0]?.plan.params).toEqual(['Grace Hopper', 2]);

    const oracleTable: TableSchema = {
      name: 'EVENTS',
      objectType: 'TABLE',
      columns: [
        { name: 'ID', type: 'NUMBER', nullable: false, primaryKey: true },
        { name: 'CREATED_AT', type: 'DATE', nullable: true, primaryKey: false },
      ],
      indices: [],
      foreignKeys: [],
      primaryKey: { columns: ['ID'] },
    };
    const oracleEditability = assessPeekEditability({
      dialect: 'oracle',
      table: oracleTable,
      resultColumns: ['ID', 'CREATED_AT'],
    });
    const oracleRes = buildStagedUpdatePlans({
      edits: [
        {
          rowIdx: 0,
          colIdx: 1,
          colName: 'CREATED_AT',
          originalValue: '2024-01-01 00:00:00',
          nextValue: '2025-05-06 12:30:00',
        },
      ],
      dialect: 'oracle',
      tableName: 'EVENTS',
      table: oracleTable,
      columns: ['ID', 'CREATED_AT'],
      rows: [[10, '2024-01-01 00:00:00']],
      editability: oracleEditability,
    });
    expect(oracleRes.errors).toEqual([]);
    expect(oracleRes.updates[0]?.plan.sql).toContain('TO_DATE(');
    expect(oracleRes.updates[0]?.plan.params).toEqual(['2025-05-06 12:30:00', 10]);
  });

  it('skips no-op edits that match the original row value', () => {
    const res = buildStagedUpdatePlans({
      edits: [
        { rowIdx: 0, colIdx: 3, colName: 'age', originalValue: 36, nextValue: '36' },
      ],
      dialect: 'postgres',
      tableName: 'public.users',
      table: usersTable,
      columns,
      rows,
      editability: usersEditability,
    });
    expect(res).toEqual({ updates: [], errors: [] });
  });

  it('reports errors for missing rows, NULL keys, key columns, and unknown columns', () => {
    const rowsWithNullKey: unknown[][] = [
      [null, 'ada@example.com', 'Ada', 36],
      [2, 'grace@example.com', 'Grace', 85],
    ];
    const res = buildStagedUpdatePlans({
      edits: [
        // NULL primary key on row 0 -> buildPeekUpdate rejects
        { rowIdx: 0, colIdx: 2, colName: 'name', originalValue: 'Ada', nextValue: 'Ada L.' },
        // Key column edit on row 1 -> rejected by isCellInlineEditable
        { rowIdx: 1, colIdx: 0, colName: 'id', originalValue: 2, nextValue: 99 },
        // Unknown column on row 1
        { rowIdx: 1, colIdx: 9, colName: 'nonexistent', originalValue: 'x', nextValue: 'y' },
        // Out-of-bounds row
        { rowIdx: 5, colIdx: 2, colName: 'name', originalValue: 'Ghost', nextValue: 'Gone' },
      ],
      dialect: 'postgres',
      tableName: 'public.users',
      table: usersTable,
      columns,
      rows: rowsWithNullKey,
      editability: usersEditability,
    });

    expect(res.updates).toEqual([]);
    expect(res.errors).toHaveLength(4);
    expect(res.errors[0]).toMatch(/Row 1:.*NULL/i);
    expect(res.errors[1]).toMatch(/Row 2:.*cannot be edited inline/i);
    expect(res.errors[2]).toMatch(/Row 2:.*not in the result set/i);
    expect(res.errors[3]).toMatch(/Row 6.*no longer present/i);
  });
});

describe('useInlineCellEdit', () => {
  it('starts empty and stages, updates, reverts, and discards edits', () => {
    const { result } = renderHook(({ key }) => useInlineCellEdit(key), {
      initialProps: { key: 'session-1' as unknown },
    });

    expect(result.current.edits.size).toBe(0);
    expect(result.current.editList).toEqual([]);
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.dirtyRowCount).toBe(0);
    expect(result.current.isDirty(0, 1)).toBe(false);
    expect(result.current.getCellEdit(0, 1)).toBeUndefined();

    // Stage two edits in row 1 and one edit in row 0
    act(() => {
      result.current.stageCell({
        rowIdx: 1,
        colIdx: 2,
        colName: 'name',
        originalValue: 'Grace',
        nextValue: 'Grace Hopper',
      });
      result.current.stageCell({
        rowIdx: 1,
        colIdx: 1,
        colName: 'email',
        originalValue: 'grace@example.com',
        nextValue: 'grace@navy.mil',
      });
      result.current.stageCell({
        rowIdx: 0,
        colIdx: 3,
        colName: 'age',
        originalValue: 36,
        nextValue: '37',
      });
    });

    expect(result.current.pendingCount).toBe(3);
    expect(result.current.dirtyRowCount).toBe(2);
    expect(result.current.isDirty(1, 2)).toBe(true);
    expect(result.current.getCellEdit(1, 2)?.nextValue).toBe('Grace Hopper');
    // editList is deterministically sorted by (rowIdx, colIdx)
    expect(result.current.editList.map((e) => `${e.rowIdx}:${e.colIdx}`)).toEqual([
      '0:3',
      '1:1',
      '1:2',
    ]);

    // Reverting a single cell leaves the others intact
    act(() => {
      result.current.revertCell(1, 1);
    });
    expect(result.current.pendingCount).toBe(2);
    expect(result.current.dirtyRowCount).toBe(2);
    expect(result.current.isDirty(1, 1)).toBe(false);

    // Reverting a non-dirty cell is a safe no-op
    act(() => {
      result.current.revertCell(99, 99);
    });
    expect(result.current.pendingCount).toBe(2);

    // Discarding all clears everything
    act(() => {
      result.current.discardAll();
    });
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.dirtyRowCount).toBe(0);
    expect(result.current.editList).toEqual([]);
  });

  it('auto-clears a cell edit when edited back to its original value (including string/number equivalence)', () => {
    const { result } = renderHook(() => useInlineCellEdit('session-1'));

    // No-op numeric equivalence does not stage a phantom edit
    act(() => {
      result.current.stageCell({
        rowIdx: 0,
        colIdx: 3,
        colName: 'age',
        originalValue: 42,
        nextValue: '42',
      });
    });
    expect(result.current.pendingCount).toBe(0);

    // Edit -> re-edit -> edit back to baseline clears the dirty state
    act(() => {
      result.current.stageCell({
        rowIdx: 0,
        colIdx: 3,
        colName: 'age',
        originalValue: 42,
        nextValue: '43',
      });
    });
    expect(result.current.pendingCount).toBe(1);

    act(() => {
      result.current.stageCell({
        rowIdx: 0,
        colIdx: 3,
        colName: 'age',
        // Even if caller passes the intermediate value, hook preserves the true baseline (42)
        originalValue: '43',
        nextValue: '42',
      });
    });
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.isDirty(0, 3)).toBe(false);
  });

  it('resets cleanly when sessionKey changes and does not resurrect prior edits', () => {
    const { result, rerender } = renderHook(({ key }) => useInlineCellEdit(key), {
      initialProps: { key: 'query-1' },
    });

    act(() => {
      result.current.stageCell({
        rowIdx: 0,
        colIdx: 1,
        colName: 'email',
        originalValue: 'ada@example.com',
        nextValue: 'ada@new.dev',
      });
    });
    expect(result.current.pendingCount).toBe(1);

    // Switching sessionKey clears immediately
    rerender({ key: 'query-2' });
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.dirtyRowCount).toBe(0);
    expect(result.current.editList).toEqual([]);
    expect(result.current.isDirty(0, 1)).toBe(false);

    // Switching back to the original sessionKey must not resurrect old edits
    rerender({ key: 'query-1' });
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.isDirty(0, 1)).toBe(false);
  });
});
