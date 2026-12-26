/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { TableDiff } from '@/shared/lib/types';
import { omittedIndexChanges } from './omittedIndexes';

const table = (tableName: string, status: string, indexDiffs: unknown[]) =>
  ({ tableName, objectType: 'TABLE', status, indexDiffs }) as unknown as TableDiff;

const tables = [
  table('ORDERS', 'MODIFIED', [
    { name: 'IDX_A', status: 'ADDED', source: { name: 'idx_a' } },
    { name: 'IDX_B', status: 'REMOVED', target: { name: 'idx_b' } },
    { name: 'IDX_SAME', status: 'UNCHANGED' },
    { name: 'IDX_RENAMED', status: 'ADDED', nameOnly: true },
  ]),
  table('NEW_ONE', 'ADDED', [{ name: 'IDX_N', status: 'ADDED' }]),
  table('NOT_TICKED', 'MODIFIED', [{ name: 'IDX_C', status: 'ADDED' }]),
];

describe('index changes a deploy leaves out', () => {
  it('names them, for ticked tables that already exist', () => {
    expect(omittedIndexChanges(tables, { ORDERS: true, NEW_ONE: true }, {})).toEqual([
      { tableName: 'ORDERS', indexes: ['idx_a', 'idx_b'] },
    ]);
  });

  it('stops naming the ones that are ticked', () => {
    expect(omittedIndexChanges(tables, { ORDERS: true }, { ORDERS: { IDX_A: true } })).toEqual([
      { tableName: 'ORDERS', indexes: ['idx_b'] },
    ]);
    expect(omittedIndexChanges(tables, { ORDERS: true }, { ORDERS: { IDX_A: true, IDX_B: true } })).toEqual([]);
  });
});
