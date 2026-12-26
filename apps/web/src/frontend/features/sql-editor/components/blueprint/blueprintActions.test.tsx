/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the table blueprint does with its SQL (insert, apply, drop), how it
 * reads index fragmentation, and when it starts over.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/react';
import { TableBlueprintModal } from '../TableBlueprintModal';
import { addColumn, byId, click, insertedSql, maybe, openCreate, openEdit, pickRefTable, type } from './blueprintTestkit';
import {
  editorState,
  executeSql,
  fetchIndexFragmentation,
  insertAtCursor,
  ordersTable,
  resetFakes,
} from './blueprintFakes';

vi.mock('@/features/sql-editor/state/useSqlEditorStore', async () => (await import('./blueprintFakes')).moduleFakes.editorStore);
vi.mock('@/features/compare', async () => (await import('./blueprintFakes')).moduleFakes.compare);
vi.mock('@/shared/api/sqlApi', async () => (await import('./blueprintFakes')).moduleFakes.sqlApi);
vi.mock('@/features/sql-editor/lib/sqlEditorBridge', async () => (await import('./blueprintFakes')).moduleFakes.bridge);
vi.mock('@/shared/api/schemaApi', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchIndexFragmentation: (await import('./blueprintFakes')).fetchIndexFragmentation,
}));

beforeEach(resetFakes);

const modal = () => byId('table-blueprint-modal').textContent ?? '';
const sees = (words: string) => waitFor(() => expect(modal()).toContain(words));

describe('insert and apply', () => {
  it('inserts the statements at the cursor and says so', () => {
    openEdit('postgres');
    addColumn('nickname');
    expect(insertedSql()).toMatch(/nickname.*\n$/);
    expect(modal()).toContain('SQL inserted at cursor');
  });

  it('applies directly, refreshes the schema and stays open', async () => {
    const onClose = vi.fn();
    editorState.sessionPasswords = { c1: 'pw' };
    openEdit('postgres', onClose);
    addColumn('nickname');
    const sql = insertedSql().trim();
    click('blueprint-apply');
    await sees('Applied — schema refreshed');
    expect(executeSql).toHaveBeenCalledWith({ connectionId: 'c1', password: 'pw' }, [sql]);
    expect(editorState.ensureSchema).toHaveBeenCalledWith('c1', { force: true });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes after creating a table', async () => {
    const onClose = vi.fn();
    openCreate('postgres', onClose);
    type('blueprint-table-name', 't');
    addColumn('id');
    click('blueprint-apply');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('asks first in safe mode', async () => {
    editorState.safeMode = true;
    openEdit('postgres');
    addColumn('nickname');
    click('blueprint-apply');
    expect(executeSql).not.toHaveBeenCalled();
    click('sql-write-confirm-cancel');
    expect(maybe('sql-write-confirm')).toBeNull();
    click('blueprint-apply');
    click('sql-write-confirm-btn');
    await waitFor(() => expect(executeSql).toHaveBeenCalledTimes(1));
  });

  it('shows a failed statement and keeps the pending change', async () => {
    executeSql.mockResolvedValue({ results: [{ ok: false, error: 'no such table' }] });
    openEdit('postgres');
    addColumn('nickname');
    click('blueprint-apply');
    await waitFor(() => expect(byId('blueprint-error').textContent).toBe('no such table'));
    expect(editorState.ensureSchema).not.toHaveBeenCalled();
    expect(insertedSql()).toContain('nickname');
  });

  it('shows a request that threw', async () => {
    executeSql.mockRejectedValue(new Error('offline'));
    openEdit('postgres');
    addColumn('nickname');
    click('blueprint-apply');
    await waitFor(() => expect(byId('blueprint-error').textContent).toBe('offline'));
  });

  it('runs what it can and counts what a dialect cannot do', async () => {
    openEdit('sqlite');
    addColumn('nickname');
    click('blueprint-add-fk');
    await pickRefTable('customers');
    click('blueprint-fk-save');
    click('blueprint-apply');
    await sees('1 skipped, not supported on this dialect');
    expect(executeSql.mock.calls[0]?.[1]).toHaveLength(1);
  });

  it('refuses a batch that is only review comments', async () => {
    openEdit('sqlite');
    click('blueprint-add-fk');
    await pickRefTable('customers');
    click('blueprint-fk-save');
    click('blueprint-apply');
    expect(byId('blueprint-error').textContent).toContain('Nothing executable to apply');
    expect(executeSql).not.toHaveBeenCalled();
  });

  it('confirms a drop even outside safe mode, then closes', async () => {
    const onClose = vi.fn();
    openEdit('postgres', onClose);
    click('blueprint-drop-table');
    expect(executeSql).not.toHaveBeenCalled();
    click('sql-write-confirm-btn');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(executeSql.mock.calls[0]?.[1]).toEqual(['DROP TABLE IF EXISTS orders;']);
  });

  it('closes from the header, the footer and the backdrop, not the panel', () => {
    const onClose = vi.fn();
    openEdit('postgres', onClose);
    fireEvent.click(byId('table-blueprint-modal').firstElementChild!);
    expect(onClose).not.toHaveBeenCalled();
    click('blueprint-close');
    click('blueprint-footer-close');
    click('table-blueprint-modal');
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('index fragmentation', () => {
  it('probes an edited table and shows the percentage', async () => {
    fetchIndexFragmentation.mockResolvedValue({
      rows: [{ indexName: 'IX_ORDERS_STATUS', fragmentationPercent: 42.4, pageCount: 9 }],
      source: 'default',
      mode: 'physical',
      defrag: { ix_orders_status: ['ALTER INDEX ix_orders_status REBUILD;'] },
    });
    openEdit('sqlserver');
    await waitFor(() =>
      expect(byId('blueprint-index-frag-ix_orders_status').textContent).toBe('42%')
    );
    expect(byId('blueprint-index-frag-ux_orders_ref').textContent).toBe('n/a');
    expect(byId('blueprint-frag-legend').textContent).toContain('physical');
    expect(maybe('blueprint-frag-custom')).toBeNull();
    click('blueprint-index-defrag-ix_orders_status');
    expect(insertAtCursor).toHaveBeenCalledWith('ALTER INDEX ix_orders_status REBUILD;\n');
    expect(modal()).toContain('Defragment SQL inserted into editor');
  });

  it('does not probe a table being created', () => {
    openCreate('postgres');
    expect(fetchIndexFragmentation).not.toHaveBeenCalled();
  });

  it('offers a custom probe when the default one fails', async () => {
    fetchIndexFragmentation.mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), {
        payload: { customSqlTemplate: 'SELECT 1 AS index_name' },
      })
    );
    openEdit('postgres');
    await sees('permission denied');
    const sql = () => maybe('blueprint-frag-custom-sql') as HTMLTextAreaElement | null;
    expect(sql()?.value).toBe('SELECT 1 AS index_name');
    click('blueprint-frag-custom-show');
    expect(sql()).toBeNull();
    click('blueprint-frag-custom-show');
    type('blueprint-frag-custom-sql', '  ');
    expect((byId('blueprint-frag-run-custom') as HTMLButtonElement).disabled).toBe(true);
    type('blueprint-frag-custom-sql', 'SELECT 2');
    click('blueprint-frag-run-custom');
    await waitFor(() => expect(maybe('blueprint-frag-custom-sql')).not.toBeNull());
    expect(fetchIndexFragmentation).toHaveBeenLastCalledWith(
      expect.objectContaining({ connectionId: 'c1' }),
      expect.objectContaining({ table: 'orders', customSql: 'SELECT 2', preferCustom: true })
    );
  });

  it('refreshes on demand', async () => {
    openEdit('postgres');
    await sees('physical');
    fetchIndexFragmentation.mockClear();
    click('blueprint-refresh-frag');
    await waitFor(() => expect(fetchIndexFragmentation).toHaveBeenCalledTimes(1));
  });
});

describe('when the table is reloaded', () => {
  it('drops pending changes and shows the new columns', () => {
    const table = ordersTable();
    const props = { connectionId: 'c1', dialect: 'postgres', table, onClose: () => undefined };
    const view = openEdit('postgres');
    addColumn('nickname');
    click('blueprint-add-index');
    click('blueprint-index-save');
    click('blueprint-fk-drop-fk_orders_customer');
    click('blueprint-add-trigger');
    const fresh = ordersTable();
    fresh.columns = [...fresh.columns, { name: 'added', type: 'text', nullable: true, primaryKey: false }];
    editorState.schemaCache = { c1: { tables: [fresh] } };
    view.rerender(React.createElement(TableBlueprintModal, props));
    expect(maybe('blueprint-column-edit-added')).not.toBeNull();
    expect(maybe('blueprint-column-edit-nickname')).toBeNull();
    expect(maybe('blueprint-trigger-form')).toBeNull();
    expect(insertedSql()).toBe('');
  });
});
