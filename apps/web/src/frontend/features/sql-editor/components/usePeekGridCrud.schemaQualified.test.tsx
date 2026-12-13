/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The grid's writes carry the connection schema to the builders.
 *
 * SQL Server walk 2026-12-07: Save in Data Peek and in the result grid failed
 * with "Invalid object name 'customers'". The grid knows the table bare, as the
 * catalog lists it; SQL Server has no session schema to resolve it against.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TableSchema } from '@/shared/lib/types';
import { usePeekGridCrud } from './usePeekGridCrud';

const executeSql = vi.fn();
vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));

vi.mock('@/features/sql-editor/state/useSqlEditorStore', () => ({
  useSqlEditorStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({ safeMode: false, sessionPasswords: {} }),
    { setState: vi.fn(), getState: () => ({ recordRecentQuery: vi.fn() }) }
  ),
}));

const connections = [
  { id: 'mssql', name: 'mssql', dialect: 'sqlserver', schema: 'demo_b' },
  { id: 'ora', name: 'ora', dialect: 'oracle', schema: 'demo_b' },
];
vi.mock('@/features/compare', () => ({
  useSyncStore: (selector: (state: Record<string, unknown>) => unknown) => selector({ connections }),
}));

vi.mock('@/platform/authStore', () => ({
  useAuthStore: (selector: (state: { can: () => boolean }) => unknown) =>
    selector({ can: () => true }),
}));

const table = (name: string): TableSchema => ({
  name,
  objectType: 'TABLE',
  columns: [
    { name: 'id', type: 'int', nullable: false, primaryKey: true },
    { name: 'email', type: 'varchar(100)', nullable: true, primaryKey: false },
  ],
  indices: [],
  foreignKeys: [],
  primaryKey: { columns: ['id'] },
});

function Harness({ connectionId, dialect, tableName }: { connectionId: string; dialect: string; tableName: string }) {
  const crud = usePeekGridCrud({
    connectionId,
    dialect,
    tableName,
    table: table(tableName),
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
});

describe('usePeekGridCrud writes into the connection schema', () => {
  it.each([
    ['mssql', 'sqlserver', 'customers', 'DELETE FROM [demo_b].[customers] WHERE [id] = @p0'],
    ['ora', 'oracle', 'CUSTOMERS', 'DELETE FROM "DEMO_B"."CUSTOMERS" WHERE "id" = :1'],
  ])('%s: Delete row names the schema', async (connectionId, dialect, tableName, expected) => {
    executeSql.mockResolvedValue({ results: [{ ok: true }] });
    render(<Harness connectionId={connectionId} dialect={dialect} tableName={tableName} />);
    fireEvent.click(screen.getByTestId('t-select'));
    fireEvent.click(screen.getByTestId('t-delete'));
    await waitFor(() => expect(executeSql).toHaveBeenCalled());
    expect(executeSql.mock.calls[0]![1]).toEqual([expected]);
  });
});
