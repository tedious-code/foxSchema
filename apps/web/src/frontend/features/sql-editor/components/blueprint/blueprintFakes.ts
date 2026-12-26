/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The stores, API calls and tables the table blueprint tests run against.
 *
 * Kept apart from `blueprintTestkit.ts` on purpose: `vi.mock` factories import
 * this file, and it must not import the modal they are standing in for.
 */
import { vi } from 'vitest';
import type { TableSchema } from '@/shared/lib/types';

export const column = (
  name: string,
  type: string,
  extra: Partial<TableSchema['columns'][number]> = {}
) => ({ name, type, nullable: true, primaryKey: false, ...extra });

export const ordersTable = (): TableSchema => ({
  name: 'orders',
  objectType: 'TABLE',
  columns: [
    column('id', 'integer', { nullable: false, primaryKey: true }),
    column('customer_id', 'integer', { nullable: false }),
    column('status', 'varchar(20)', { defaultValue: "'new'" }),
    column('total', 'decimal(10,2)'),
    column('note', 'text'),
  ],
  primaryKey: { name: 'orders_pkey', columns: ['id'] },
  indices: [
    { name: 'ix_orders_status', columns: ['status'], unique: false },
    {
      name: 'ux_orders_ref',
      columns: ['customer_id', 'status', 'total', 'note'],
      unique: true,
      constraint: true,
    },
  ],
  foreignKeys: [
    {
      name: 'fk_orders_customer',
      columns: ['customer_id'],
      referencedTable: 'customers',
      referencedColumns: ['id'],
    },
  ],
  triggers: [
    { name: 'trg_orders_audit', timing: 'AFTER', event: 'INSERT', definition: 'BEGIN SELECT 1; END' },
  ],
});

export const customersTable = (): TableSchema => ({
  name: 'customers',
  objectType: 'TABLE',
  columns: [column('id', 'integer', { nullable: false, primaryKey: true }), column('code', 'text')],
  primaryKey: { columns: ['id'] },
  indices: [],
  foreignKeys: [],
});

export const regionsTable = (): TableSchema => ({
  name: 'regions',
  objectType: 'TABLE',
  columns: [
    column('country', 'char(2)', { nullable: false, primaryKey: true }),
    column('code', 'integer', { nullable: false, primaryKey: true }),
    column('label', 'text'),
  ],
  primaryKey: { columns: ['country', 'code'] },
  indices: [],
  foreignKeys: [],
});

export const editorState = {
  sessionPasswords: {} as Record<string, string>,
  safeMode: false,
  schemaCache: {} as Record<string, { tables: TableSchema[] }>,
  ensureSchema: vi.fn(async () => undefined),
};

export const syncState = {
  connections: [{ id: 'c1', schema: '' }],
};

export const executeSql = vi.fn();
export const fetchIndexFragmentation = vi.fn();
export const insertAtCursor = vi.fn();

export function resetFakes(): void {
  editorState.sessionPasswords = {};
  editorState.safeMode = false;
  editorState.schemaCache = { c1: { tables: [ordersTable(), customersTable(), regionsTable()] } };
  editorState.ensureSchema.mockReset().mockResolvedValue(undefined);
  syncState.connections = [{ id: 'c1', schema: '' }];
  executeSql.mockReset().mockResolvedValue({ results: [] });
  fetchIndexFragmentation
    .mockReset()
    .mockResolvedValue({ rows: [], source: 'default', mode: 'physical', defrag: {} });
  insertAtCursor.mockReset();
}

/** The module stand-ins, one per `vi.mock` in a test file. */
export const moduleFakes = {
  editorStore: {
    useSqlEditorStore: (select: (s: typeof editorState) => unknown) => select(editorState),
  },
  compare: {
    useSyncStore: (select: (s: typeof syncState) => unknown) => select(syncState),
  },
  sqlApi: { executeSql },
  bridge: { insertAtCursor },
};
