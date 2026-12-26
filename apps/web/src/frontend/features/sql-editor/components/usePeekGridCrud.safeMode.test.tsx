/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe mode confirms every grid write, Add row included.
 *
 * 2026-12-07 walks: rows added through Data Peek's Add row with Safe mode ON
 * ran with no Safe-mode prompt — the hook skipped it for `insert`, so the
 * "Safe mode ON" badge did not mean every write was confirmed. The confirm is
 * the row editor's own preview step (no second modal stacked on it), and it
 * shows the exact statement that runs, schema and all.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TableSchema } from '@/shared/lib/types';
import { usePeekGridCrud } from './usePeekGridCrud';

const executeSql = vi.fn();
vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));

const storeState = vi.hoisted(() => ({ safeMode: true, sessionPasswords: {} as Record<string, string> }));
vi.mock('@/features/sql-editor/state/useSqlEditorStore', () => ({
  useSqlEditorStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(storeState),
    { setState: vi.fn(), getState: () => ({ recordRecentQuery: vi.fn() }) }
  ),
}));

const connections = [{ id: 'mssql', name: 'mssql', dialect: 'sqlserver', schema: 'demo_b' }];
vi.mock('@/features/compare', () => ({
  useSyncStore: (selector: (state: Record<string, unknown>) => unknown) => selector({ connections }),
}));

vi.mock('@/platform/authStore', () => ({
  useAuthStore: (selector: (state: { can: () => boolean }) => unknown) => selector({ can: () => true }),
}));

const table: TableSchema = {
  name: 'customers',
  objectType: 'TABLE',
  columns: [
    { name: 'id', type: 'int', nullable: false, primaryKey: true },
    { name: 'email', type: 'varchar(100)', nullable: true, primaryKey: false },
  ],
  indices: [],
  foreignKeys: [],
  primaryKey: { columns: ['id'] },
};

function Harness() {
  const crud = usePeekGridCrud({
    connectionId: 'mssql',
    dialect: 'sqlserver',
    tableName: 'customers',
    table,
    columns: ['id', 'email'],
    rows: [[7, 'a@example.com']],
    resultOk: true,
    sessionKey: 'k',
    resultEpoch: 1,
    onAfterWrite: vi.fn(),
    testId: (action) => `t-${action}`,
  });
  return (
    <>
      <button data-testid="t-select" onClick={() => crud.onSelectRow?.(0)}>
        select
      </button>
      {crud.crudButtons}
      {crud.overlays}
    </>
  );
}

afterEach(() => {
  cleanup();
  executeSql.mockReset();
  storeState.safeMode = true;
});

describe('Safe mode on grid writes', () => {
  it('Add row: the preview is the Safe-mode confirm, shows the exact INSERT, and nothing runs before it', async () => {
    executeSql.mockResolvedValue({ results: [{ ok: true }] });
    render(<Harness />);
    fireEvent.click(screen.getByTestId('t-add'));
    fireEvent.change(screen.getByTestId('peek-row-field-id'), { target: { value: '9' } });
    fireEvent.change(screen.getByTestId('peek-row-field-email'), { target: { value: 'z@example.com' } });
    fireEvent.click(screen.getByTestId('peek-row-submit'));

    expect(screen.getByTestId('peek-row-safe-mode-confirm').textContent).toMatch(/safe mode/i);
    // The SQL confirmed is the SQL that runs: schema-qualified on SQL Server.
    expect(screen.getByTestId('peek-row-preview-sql').textContent).toMatch(/^INSERT INTO \[demo_b\]\.\[customers\]/);
    // With the values, not the placeholders they are sent under.
    expect(screen.getByTestId('peek-row-preview-sql').textContent).toContain("'z@example.com'");
    expect(screen.getByTestId('peek-row-preview-sql').textContent).not.toMatch(/@p\d/);
    expect(executeSql).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('peek-row-save'));
    // Confirmed inline: no second modal stacked on the row editor.
    expect(screen.queryByTestId('sql-write-confirm')).toBeNull();
    await waitFor(() => expect(executeSql).toHaveBeenCalledTimes(1));
    expect(executeSql.mock.calls[0]![1]![0]).toMatch(/^INSERT INTO \[demo_b\]\.\[customers\]/);
    expect(executeSql.mock.calls[0]![5]).toEqual({ datagridAction: 'insert' });
  });

  it('Add row with Safe mode off: the preview carries no Safe-mode notice', () => {
    storeState.safeMode = false;
    render(<Harness />);
    fireEvent.click(screen.getByTestId('t-add'));
    fireEvent.change(screen.getByTestId('peek-row-field-id'), { target: { value: '9' } });
    fireEvent.click(screen.getByTestId('peek-row-submit'));
    expect(screen.getByTestId('peek-row-preview')).toBeTruthy();
    expect(screen.queryByTestId('peek-row-safe-mode-confirm')).toBeNull();
  });

  it('Edit row: confirmed the same way, inline', async () => {
    executeSql.mockResolvedValue({ results: [{ ok: true }] });
    render(<Harness />);
    fireEvent.click(screen.getByTestId('t-select'));
    fireEvent.click(screen.getByTestId('t-edit'));
    fireEvent.change(screen.getByTestId('peek-row-field-email'), { target: { value: 'b@example.com' } });
    fireEvent.click(screen.getByTestId('peek-row-submit'));
    expect(screen.getByTestId('peek-row-safe-mode-confirm')).toBeTruthy();
    expect(screen.getByTestId('peek-row-preview-sql').textContent).toMatch(/^UPDATE \[demo_b\]\.\[customers\]/);
    expect(screen.getByTestId('peek-row-preview-sql').textContent).toMatch(/'b@example\.com'.*WHERE .*= 7/);
    fireEvent.click(screen.getByTestId('peek-row-save'));
    expect(screen.queryByTestId('sql-write-confirm')).toBeNull();
    await waitFor(() => expect(executeSql).toHaveBeenCalledTimes(1));
  });

  it('Delete row: still asks in the Safe-mode dialog before it runs', async () => {
    executeSql.mockResolvedValue({ results: [{ ok: true }] });
    render(<Harness />);
    fireEvent.click(screen.getByTestId('t-select'));
    fireEvent.click(screen.getByTestId('t-delete'));
    expect(screen.getByTestId('sql-write-confirm').textContent).toMatch(/WHERE \[id\] = 7/);
    expect(executeSql).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('sql-write-confirm-btn'));
    await waitFor(() => expect(executeSql).toHaveBeenCalledTimes(1));
  });
});
