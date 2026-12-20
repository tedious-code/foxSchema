/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A row's Defragment button ran REINDEX / ALTER INDEX … REBUILD / OPTIMIZE
 * TABLE at once (2026-12-07 walks: PostgreSQL, MySQL, SQL Server, Oracle),
 * while the bulk buttons asked first. Each of these can lock the table and run
 * for a long time, so the row button asks too, and the dialog names the SQL.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAuthStore } from '@/platform/authStore';
import type { AuthUser } from '@/shared/api/authApi';

const executeSql = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));

const connections = [{ id: 'pg1', name: 'Prod PG', dialect: 'postgres', schema: 'public', hasPassword: true }];
vi.mock('@/features/compare', () => ({
  useSyncStore: (sel: (s: { connections: typeof connections }) => unknown) => sel({ connections }),
}));

const editorState = vi.hoisted(() => ({
  ensureSchema: async () => undefined,
  unlockConnection: () => undefined,
  sessionPasswords: {},
  safeMode: false,
  schemaCache: {
    pg1: {
      status: 'ready',
      tables: [
        {
          name: 'orders',
          objectType: 'TABLE',
          columns: [],
          indices: [{ name: 'orders_customer_idx', columns: ['customer_id'], unique: false }],
        },
      ],
    },
  },
}));
vi.mock('@/features/sql-editor/state', () => {
  const useSqlEditorStore = (sel: (s: typeof editorState) => unknown) => sel(editorState);
  useSqlEditorStore.getState = () => editorState;
  return { useSqlEditorStore };
});

vi.mock('@/shared/api/schemaApi', async () => {
  const actual = await vi.importActual<typeof import('@/shared/api/schemaApi')>('@/shared/api/schemaApi');
  return {
    ...actual,
    fetchDbaUtility: vi.fn().mockResolvedValue({ sizes: [] }),
    fetchIndexFragmentationBatch: vi.fn().mockResolvedValue({
      results: [{ ok: true, table: 'orders', rows: [], defrag: {} }],
    }),
  };
});

import { IndexManagementModal } from './IndexManagementModal';

const ROW = 'index-mgmt-defragment-orders::orders_customer_idx';

describe('Index management: a row’s Defragment asks before it runs', () => {
  beforeEach(() => {
    executeSql.mockReset();
    executeSql.mockResolvedValue({ results: [{ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 1 }] });
    useAuthStore.setState({
      user: { id: 'u1', email: 'dba@x.test', role: 'owner', permissions: ['utility.access', 'editor.ddl'] } as unknown as AuthUser,
    });
  });

  it('opens the confirmation naming the SQL, and runs nothing until confirmed', async () => {
    render(<IndexManagementModal open onClose={() => undefined} />);
    const button = await screen.findByTestId(ROW);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);

    const dialog = await screen.findByTestId('index-mgmt-confirm-defrag');
    expect(executeSql).not.toHaveBeenCalled();
    expect(screen.getByTestId('index-mgmt-defrag-sql-preview').textContent).toMatch(/REINDEX/i);
    expect(dialog.textContent).toMatch(/lock/i);

    fireEvent.click(screen.getByTestId('index-mgmt-confirm-defrag-run'));
    await waitFor(() => expect(executeSql).toHaveBeenCalledTimes(1));
    expect((executeSql.mock.calls[0]![1] as string[]).join('\n')).toMatch(/REINDEX/i);
  });

  it('Cancel runs nothing', async () => {
    render(<IndexManagementModal open onClose={() => undefined} />);
    const button = await screen.findByTestId(ROW);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    fireEvent.click(await screen.findByTestId('index-mgmt-cancel'));
    expect(screen.queryByTestId('index-mgmt-confirm-defrag')).toBeNull();
    expect(executeSql).not.toHaveBeenCalled();
  });
});
