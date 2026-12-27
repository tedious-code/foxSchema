/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Integration tests for Phase 2 DataGrid enhancements:
 * - Record / Transpose view (`Grid | Record` toggle, `Alt+V`, column search,
 *   row stepper, Value Inspector Drawer handoff, reset on empty columns)
 * - Staged inline cell editing via `usePeekGridCrud` + `DataGrid`:
 *   double-click & `F2` on editable cells, PK/binary cells blocked,
 *   amber dirty state, `NULL` button, `Escape` cancel, `Revert cell edit`
 *   context menu, `PendingEditsBar` SQL preview, `Discard all`,
 *   Safe Mode `WriteConfirmDialog` confirmation, error surfacing, and
 *   open-transaction disable guard.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TableSchema } from '@/shared/lib/types';
import { DataGrid } from './DataGrid';
import { usePeekGridCrud } from './usePeekGridCrud';

const executeSqlMock = vi.fn();
vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSqlMock(...args),
}));

const writeClipboardMock = vi.fn<(text: string) => Promise<boolean>>();
vi.mock('@/shared/utils/clipboard', () => ({
  writeClipboard: (text: string) => writeClipboardMock(text),
}));

const storeState = vi.hoisted(() => ({
  safeMode: true,
  sessionPasswords: {} as Record<string, string>,
  tabSessions: {} as Record<string, Record<string, { inTransaction?: boolean }>>,
  upsertVariable: vi.fn(() => null),
  variables: [] as Array<{ name: string }>,
}));

vi.mock('@/features/sql-editor/state/useSqlEditorStore', () => ({
  // Two per request, so a three-row save takes two of them.
  SQL_EXECUTE_BATCH_STATEMENTS: 2,
  useSqlEditorStore: Object.assign(
    (selector: (state: typeof storeState) => unknown) => selector(storeState),
    {
      setState: vi.fn(),
      getState: () => storeState,
    }
  ),
}));

const connections = [{ id: 'pg-1', name: 'Local PG', dialect: 'postgres', schema: 'public' }];
vi.mock('@/features/compare', () => ({
  useSyncStore: (selector: (state: { connections: typeof connections }) => unknown) =>
    selector({ connections }),
}));

vi.mock('@/platform/authStore', () => ({
  useAuthStore: (selector: (state: { can: (perm: string) => boolean }) => unknown) =>
    selector({ can: () => true }),
}));

const SAMPLE_TABLE: TableSchema = {
  name: 'customers',
  objectType: 'TABLE',
  columns: [
    { name: 'id', type: 'integer', nullable: false, primaryKey: true },
    { name: 'name', type: 'varchar(100)', nullable: false, primaryKey: false },
    { name: 'email', type: 'varchar(200)', nullable: true, primaryKey: false },
  ],
  indices: [],
  foreignKeys: [],
  primaryKey: { columns: ['id'] },
};

const SAMPLE_RESULT = {
  ok: true as const,
  columns: ['id', 'name', 'email', 'computed_tag'],
  rows: [
    [1, 'Ada', 'ada@example.com', 'vip'],
    [2, 'Bob', 'bob@example.com', 'std'],
    [3, 'Cara', null, 'std'],
  ],
  rowCount: 3,
  truncated: false,
  durationMs: 4,
};

function EditableGridHarness({
  result = SAMPLE_RESULT,
  onAfterWrite = vi.fn(),
}: {
  result?: typeof SAMPLE_RESULT;
  onAfterWrite?: () => void | Promise<void>;
}) {
  const crud = usePeekGridCrud({
    connectionId: 'pg-1',
    dialect: 'postgres',
    tableName: 'customers',
    table: SAMPLE_TABLE,
    columns: result.columns,
    rows: result.rows,
    resultOk: result.ok,
    sessionKey: 'sess-1',
    resultEpoch: result,
    onAfterWrite,
    testId: (action) => `test-crud-${action}`,
  });

  return (
    <div style={{ height: 480 }}>
      {crud.writeErrorBanner}
      {crud.pendingEditsBar}
      <DataGrid
        result={result}
        dialect="postgres"
        tableName="customers"
        columnTypes={{
          id: 'integer',
          name: 'varchar(100)',
          email: 'varchar(200)',
          computed_tag: 'varchar(20)',
        }}
        selectedRowIndex={crud.selectedRowIndex}
        onSelectRow={crud.onSelectRow}
        inlineEdit={crud.inlineEdit}
      />
      {crud.overlays}
    </div>
  );
}

describe('DataGrid Phase 2 — Record View & Staged Inline Editing', () => {
  beforeEach(() => {
    executeSqlMock.mockReset();
    executeSqlMock.mockResolvedValue({ results: [{ ok: true, columns: [], rows: [], rowCount: 1, truncated: false, durationMs: 1 }] });
    writeClipboardMock.mockReset();
    writeClipboardMock.mockResolvedValue(true);
    storeState.safeMode = true;
    storeState.tabSessions = {};
  });

  afterEach(() => {
    cleanup();
  });

  it('toggles Grid | Record view via toolbar button and Alt+V, supports column search, row stepping, and Value Inspector', () => {
    const { rerender } = render(<DataGrid result={SAMPLE_RESULT} />);

    const toggleBtn = screen.getByTestId('sql-grid-view-mode');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('sql-record-view')).toBeNull();

    // Toggle to Record view via button
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('sql-record-view')).toBeTruthy();
    expect(screen.getByTestId('sql-record-row-indicator').textContent).toBe('Row 1 / 3');
    expect(screen.getByText('ada@example.com')).toBeTruthy();

    // Step to next row
    fireEvent.click(screen.getByTestId('sql-record-next-row'));
    expect(screen.getByTestId('sql-record-row-indicator').textContent).toBe('Row 2 / 3');
    expect(screen.getByText('bob@example.com')).toBeTruthy();

    // Filter columns by search query
    fireEvent.change(screen.getByTestId('sql-record-search'), { target: { value: 'mail' } });
    expect(screen.getByText('email')).toBeTruthy();
    expect(screen.queryByText('computed_tag')).toBeNull();

    // Inspect cell from RecordView opens ValueInspectorDrawer
    fireEvent.click(screen.getByTestId('sql-record-inspect-2'));
    expect(screen.getByTestId('sql-grid-value-inspector')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sql-inspector-close'));

    // Alt+V switches back to Grid view
    const grid = screen.getByTestId('sql-data-grid');
    fireEvent.keyDown(grid, { key: 'v', altKey: true });
    expect(screen.queryByTestId('sql-record-view')).toBeNull();
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    // Alt+V switches to Record view again, then empty columns resets to Grid view
    fireEvent.keyDown(grid, { key: 'v', altKey: true });
    expect(screen.getByTestId('sql-record-view')).toBeTruthy();
    rerender(
      <DataGrid
        result={{
          ok: true,
          columns: [],
          rows: [],
          rowCount: 0,
          truncated: false,
          durationMs: 1,
        }}
      />
    );
    expect(screen.queryByTestId('sql-record-view')).toBeNull();
    expect(screen.queryByTestId('sql-grid-view-mode')).toBeNull();
  });

  it('opens inline editor on double-click and F2 for editable columns, but blocks PK and non-editable columns', () => {
    render(<EditableGridHarness />);

    // PK cell (id = 1) double-click must NOT open inline editor
    const pkCell = screen.getByTestId('sql-row-0').querySelectorAll('td')[1]!;
    fireEvent.doubleClick(pkCell);
    expect(screen.queryByTestId('sql-grid-inline-input')).toBeNull();

    // Non-table / computed column (computed_tag) double-click must NOT open inline editor
    const computedCell = screen.getByTestId('sql-row-0').querySelectorAll('td')[4]!;
    fireEvent.doubleClick(computedCell);
    expect(screen.queryByTestId('sql-grid-inline-input')).toBeNull();

    // Editable cell (name = Ada) double-click opens inline editor
    const nameCell = screen.getByTestId('sql-row-0').querySelectorAll('td')[2]!;
    fireEvent.doubleClick(nameCell);
    const input = screen.getByTestId('sql-grid-inline-input') as HTMLInputElement;
    expect(input.value).toBe('Ada');

    // Escape cancels editing cleanly
    fireEvent.change(input, { target: { value: 'Temp' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('sql-grid-inline-input')).toBeNull();
    expect(screen.queryByTestId('sql-grid-pending-bar')).toBeNull();

    // Selecting editable cell and pressing F2 opens inline editor
    const emailCell = screen.getByTestId('sql-row-1').querySelectorAll('td')[3]!;
    fireEvent.mouseDown(emailCell, { button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.keyDown(screen.getByTestId('sql-data-grid'), { key: 'F2' });
    const f2Input = screen.getByTestId('sql-grid-inline-input') as HTMLInputElement;
    expect(f2Input.value).toBe('bob@example.com');
  });

  it('stages multiple cell edits, supports NULL button, amber dirty highlight, Revert cell edit, SQL preview, Discard all, and Safe Mode Commit', async () => {
    const onAfterWrite = vi.fn();
    render(<EditableGridHarness onAfterWrite={onAfterWrite} />);

    // 1. Edit row 0 name: Ada -> Ada Lovelace (commit via Enter)
    const row0Name = screen.getByTestId('sql-row-0').querySelectorAll('td')[2]!;
    fireEvent.doubleClick(row0Name);
    const input1 = screen.getByTestId('sql-grid-inline-input');
    fireEvent.change(input1, { target: { value: 'Ada Lovelace' } });
    fireEvent.keyDown(input1, { key: 'Enter' });

    // Cell is dirty with amber highlight and shows staged value
    const dirtyNameCell = screen.getByTestId('sql-row-0').querySelectorAll('td')[2]!;
    expect(dirtyNameCell.getAttribute('data-dirty')).toBe('true');
    expect(dirtyNameCell.className).toContain('bg-amber-500/15');
    expect(dirtyNameCell.textContent).toBe('Ada Lovelace');

    // 2. Edit row 1 email -> set to NULL via inline NULL button
    const row1Email = screen.getByTestId('sql-row-1').querySelectorAll('td')[3]!;
    fireEvent.doubleClick(row1Email);
    fireEvent.mouseDown(screen.getByTestId('sql-grid-inline-null'));
    fireEvent.click(screen.getByTestId('sql-grid-inline-null'));

    const dirtyEmailCell = screen.getByTestId('sql-row-1').querySelectorAll('td')[3]!;
    expect(dirtyEmailCell.getAttribute('data-dirty')).toBe('true');
    expect(dirtyEmailCell.textContent).toBe('NULL');

    // PendingEditsBar shows 2 pending edits across 2 rows
    const bar = screen.getByTestId('sql-grid-pending-bar');
    expect(bar.textContent).toContain('2 pending edits across 2 rows');

    // Preview SQL shows parameterized UPDATE statements
    fireEvent.click(screen.getByTestId('sql-grid-pending-preview'));
    const sqlPreview = screen.getByTestId('sql-grid-pending-sql').textContent ?? '';
    expect(sqlPreview).toContain('UPDATE');
    expect(sqlPreview).toContain('"name" = $1');
    expect(sqlPreview).toContain('"email" = $1');

    // 3. Right-click dirty cell -> Revert cell edit reverts only that cell
    fireEvent.contextMenu(dirtyEmailCell);
    const revertBtn = screen.getByTestId('sql-grid-ctx-revert-cell');
    fireEvent.click(revertBtn);
    expect(screen.getByTestId('sql-grid-pending-bar').textContent).toContain(
      '1 pending edit across 1 row'
    );
    expect(screen.getByTestId('sql-row-1').querySelectorAll('td')[3]!.getAttribute('data-dirty')).toBeNull();

    // 4. Commit with Safe Mode ON opens WriteConfirmDialog before executing
    fireEvent.click(screen.getByTestId('sql-grid-pending-commit'));
    const confirmDialog = screen.getByTestId('sql-write-confirm');
    expect(confirmDialog.textContent).toContain('UPDATE');
    expect(executeSqlMock).not.toHaveBeenCalled();

    // Confirm runs executeSql with parameterized UPDATE and datagridAction: 'update'
    fireEvent.click(screen.getByTestId('sql-write-confirm-btn'));
    await waitFor(() => expect(executeSqlMock).toHaveBeenCalledTimes(1));
    expect(executeSqlMock.mock.calls[0]![1]![0]).toContain('UPDATE');
    expect(executeSqlMock.mock.calls[0]![4]).toEqual([['Ada Lovelace', 1]]);
    expect(executeSqlMock.mock.calls[0]![5]).toEqual({ datagridAction: 'update' });
    await waitFor(() => expect(onAfterWrite).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('sql-grid-pending-bar')).toBeNull();
  });

  it('supports Discard all, surfaces execution errors in PendingEditsBar, and disables Commit during an open transaction', async () => {
    storeState.safeMode = false;
    executeSqlMock.mockResolvedValueOnce({
      results: [{ ok: false, error: 'unique constraint violation', durationMs: 2 }],
    });

    const { rerender } = render(<EditableGridHarness />);

    // Stage an edit via blur
    const row0Name = screen.getByTestId('sql-row-0').querySelectorAll('td')[2]!;
    fireEvent.doubleClick(row0Name);
    const input = screen.getByTestId('sql-grid-inline-input');
    fireEvent.change(input, { target: { value: 'Duplicate' } });
    fireEvent.blur(input);

    expect(screen.getByTestId('sql-grid-pending-bar')).toBeTruthy();

    // Commit fails -> error is surfaced inline in PendingEditsBar and edit remains staged
    fireEvent.click(screen.getByTestId('sql-grid-pending-commit'));
    await waitFor(() =>
      expect(screen.getByTestId('sql-grid-pending-error').textContent).toContain(
        'unique constraint violation'
      )
    );
    expect(screen.getByTestId('sql-grid-pending-bar')).toBeTruthy();

    // Open transaction disables Commit button with a clear tooltip
    storeState.tabSessions = { 'tab-1': { 'pg-1': { inTransaction: true } } };
    rerender(<EditableGridHarness />);
    const commitBtn = screen.getByTestId('sql-grid-pending-commit') as HTMLButtonElement;
    expect(commitBtn.disabled).toBe(true);
    expect(commitBtn.title).toContain('transaction');

    // Discard all clears staged edits and hides the bar
    fireEvent.click(screen.getByTestId('sql-grid-pending-discard'));
    expect(screen.queryByTestId('sql-grid-pending-bar')).toBeNull();
  });

  const editCell = (row: number, col: number, value: string) => {
    fireEvent.doubleClick(screen.getByTestId(`sql-row-${row}`).querySelectorAll('td')[col]!);
    const input = screen.getByTestId('sql-grid-inline-input');
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };
  const OK = { ok: true, columns: [], rows: [], rowCount: 1, truncated: false, durationMs: 1 };

  it('stages nothing when a NULL cell is opened and left alone', () => {
    render(<EditableGridHarness />);
    fireEvent.doubleClick(screen.getByTestId('sql-row-2').querySelectorAll('td')[3]!);
    fireEvent.blur(screen.getByTestId('sql-grid-inline-input'));
    expect(screen.queryByTestId('sql-grid-inline-input')).toBeNull();
    expect(screen.queryByTestId('sql-grid-pending-bar')).toBeNull();
  });

  it('writes a cleared cell as NULL, and refuses it on a NOT NULL column', async () => {
    storeState.safeMode = false;
    render(<EditableGridHarness />);
    editCell(0, 2, '');
    fireEvent.click(screen.getByTestId('sql-grid-pending-commit'));
    await waitFor(() => expect(screen.getByTestId('sql-grid-pending-error').textContent).toContain('NOT NULL'));
    expect(executeSqlMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('sql-grid-pending-discard'));

    editCell(0, 3, '');
    fireEvent.click(screen.getByTestId('sql-grid-pending-commit'));
    await waitFor(() => expect(executeSqlMock).toHaveBeenCalledTimes(1));
    expect(executeSqlMock.mock.calls[0]![4]).toEqual([[null, 1]]);
  });

  it('saves several rows in one transaction, and keeps every edit when one fails', async () => {
    storeState.safeMode = false;
    const onAfterWrite = vi.fn();
    executeSqlMock.mockResolvedValueOnce({ results: [OK, { ok: false, error: 'value too long', durationMs: 1 }] });
    render(<EditableGridHarness onAfterWrite={onAfterWrite} />);
    editCell(0, 2, 'A');
    editCell(1, 2, 'B');
    fireEvent.click(screen.getByTestId('sql-grid-pending-commit'));
    await waitFor(() =>
      expect(screen.getByTestId('sql-grid-pending-error').textContent).toBe('Nothing was saved. Row 2: value too long')
    );
    expect(executeSqlMock).toHaveBeenCalledTimes(1);
    expect(executeSqlMock.mock.calls[0]![5]).toEqual({ datagridAction: 'update', transaction: true, stopOnError: true });
    expect(onAfterWrite).not.toHaveBeenCalled();
    expect(screen.getByTestId('sql-grid-pending-bar').textContent).toContain('2 pending edits across 2 rows');
  });

  it('keeps the unsaved edits and the error when a save stops partway and the grid refreshes', async () => {
    storeState.safeMode = false;
    executeSqlMock
      .mockResolvedValueOnce({ results: [OK, OK] })
      .mockResolvedValueOnce({ results: [{ ok: false, error: 'value too long', durationMs: 1 }] });
    // The refreshed page comes back in another order: edits follow the row's key, not its place.
    const refreshed = {
      ...SAMPLE_RESULT,
      rows: [
        [3, 'Cara', null, 'std'],
        [1, 'A', 'ada@example.com', 'vip'],
        [2, 'B', 'bob@example.com', 'std'],
      ],
    };
    function Refreshing() {
      const [result, setResult] = React.useState(SAMPLE_RESULT);
      return <EditableGridHarness result={result} onAfterWrite={() => setResult(refreshed)} />;
    }
    render(<Refreshing />);
    editCell(0, 2, 'A');
    editCell(1, 2, 'B');
    editCell(2, 2, 'C');
    fireEvent.click(screen.getByTestId('sql-grid-pending-commit'));
    await waitFor(() => expect(screen.getByTestId('sql-row-0').textContent).toContain('3'));
    await waitFor(() =>
      expect(screen.getByTestId('sql-grid-pending-error').textContent).toContain('Saved 2 rows, then stopped')
    );
    expect(screen.getByTestId('sql-grid-pending-error').textContent).toContain('value too long');
    expect(screen.getByTestId('sql-grid-pending-bar').textContent).toContain('1 pending edit across 1 row');
    const cell = screen.getByTestId('sql-row-0').querySelectorAll('td')[2]!;
    expect(cell.getAttribute('data-dirty')).toBe('true');
    expect(cell.textContent).toBe('C');
  });

  it('reflects staged inline edits in GridStatusBar MIN/MAX statistics', () => {
    render(<EditableGridHarness />);
    // Stage an inline edit on row 0, col 2 ('Ada' -> 'Zelda')
    editCell(0, 2, 'Zelda');
    // Select the edited cell
    const cell = screen.getByTestId('sql-row-0').querySelectorAll('td')[2]!;
    fireEvent.mouseDown(cell, { button: 0 });
    fireEvent.mouseUp(window);

    const statusBar = screen.getByTestId('sql-grid-status-bar');
    expect(statusBar.textContent).toContain('Zelda');
    expect(statusBar.textContent).not.toContain('Ada');
  });
});
