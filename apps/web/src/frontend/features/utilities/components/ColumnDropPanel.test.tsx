import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ColumnDropScan } from '@/shared/lib/column-drop';

const executeSql = vi.hoisted(() => vi.fn());
const fetchScan = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/sqlApi', () => ({ executeSql: (...args: unknown[]) => executeSql(...args) }));
vi.mock('@/shared/api/schemaApi', async (original) => ({
  ...(await original<object>()),
  fetchColumnDependencies: (...args: unknown[]) => fetchScan(...args),
}));
vi.mock('@/features/compare', () => {
  const state = {
    connections: [
      { id: 'pg', name: 'Shop', dialect: 'postgres', schema: 'shop', hasPassword: true },
      { id: 'ora', name: 'Ledger', dialect: 'oracle', schema: 'LEDGER', hasPassword: true },
    ],
  };
  const useSyncStore = (sel: (s: typeof state) => unknown) => sel(state);
  useSyncStore.getState = () => state;
  return { useSyncStore };
});

import { useSqlEditorStore } from '@/features/sql-editor/state';
import { useAuthStore } from '@/platform/authStore';
import { useUiStore } from '@/platform/uiStore';
import { ColumnDropPanel } from './ColumnDropPanel';

const column = (name: string) => ({ name, type: 'integer', nullable: true, primaryKey: false });
const items = { name: 'items', objectType: 'TABLE', columns: ['id', 'qty', 'note'].map(column), indices: [], foreignKeys: [] };

const scan = (extra: Partial<ColumnDropScan> = {}): ColumnDropScan => ({
  dialect: 'postgres',
  schema: 'shop',
  table: 'items',
  column: { name: 'qty', type: 'integer', nullable: true },
  objects: [],
  gaps: [],
  limits: ['Application code, reports and scripts outside the database.'],
  style: 'statements',
  target: '"shop"."items"',
  dropColumnSql: 'ALTER TABLE "shop"."items" DROP COLUMN "qty";',
  addColumnSql: ['ALTER TABLE "shop"."items" ADD COLUMN "qty" integer;'],
  ...extra,
});
const index = {
  kind: 'index' as const, name: 'ix', certain: true, columns: ['qty', 'note'],
  dropSql: 'DROP INDEX "shop"."ix";', createSql: 'CREATE INDEX ix ON items (qty, note);', rebuildSql: 'CREATE INDEX ix ON items (note);',
};
const routine = {
  kind: 'function' as const, name: 'restock', certain: false, definition: 'UPDATE items SET qty = 1',
  references: [{ line: 1, text: 'UPDATE items SET qty = 1', matches: [{ start: 17, end: 20 }] }],
};

const okRow = { ok: true, columns: [], rows: [], rowCount: 0, truncated: false, durationMs: 1 };
const pick = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const runButton = () => screen.getByTestId('column-drop-run') as HTMLButtonElement;

async function open(found: ColumnDropScan) {
  fetchScan.mockResolvedValue(found);
  render(<ColumnDropPanel lockedConnectionId="pg" />);
  await waitFor(() => expect(screen.getByTestId('column-drop-hint')).toBeTruthy());
  pick('column-drop-table', 'items');
  pick('column-drop-column', 'qty');
  await screen.findByTestId('column-drop-impact');
}

describe('ColumnDropPanel', () => {
  beforeEach(() => {
    executeSql.mockReset();
    fetchScan.mockReset();
    useAuthStore.setState({
      user: { id: 'u1', email: 'u1@x.test', role: 'admin', permissions: ['utility.access', 'editor.ddl'] } as never,
    });
    useSqlEditorStore.setState({
      schemaCache: { pg: { status: 'ready', tables: [items] } },
      ensureSchema: async () => undefined,
      ensureConnectionSelected: () => undefined,
      safeMode: true,
    } as never);
  });

  it('shows what is found, the steps and the rollback, and runs only once Safe mode is confirmed', async () => {
    await open(scan({ objects: [index] }));
    expect(fetchScan).toHaveBeenCalledWith({ connectionId: 'pg', password: undefined }, { table: 'items', column: 'qty', schema: 'shop' });
    expect(screen.getByTestId('column-drop-item').textContent).toMatch(/ix.*Rebuilt.*Certain/);
    expect(screen.getByTestId('column-drop-warnings').textContent).toMatch(/data is lost/);
    expect(screen.getByTestId('column-drop-rollback').textContent).toContain('ADD COLUMN "qty" integer');

    fireEvent.click(runButton());
    expect(executeSql).not.toHaveBeenCalled();
    executeSql.mockResolvedValue({ results: [okRow, okRow, okRow] });
    fireEvent.click(screen.getByTestId('column-drop-confirm'));
    await waitFor(() => expect(screen.getByTestId('column-drop-run-status').textContent).toBe('Dropped items.qty.'));
    expect(executeSql).toHaveBeenCalledTimes(1);
    const [ref, statements, , , , options] = executeSql.mock.calls[0]!;
    expect(ref).toMatchObject({ connectionId: 'pg', schema: 'shop' });
    expect(statements.map((s: string) => s.replace(/;$/, ''))).toEqual([
      'DROP INDEX "shop"."ix"',
      'ALTER TABLE "shop"."items" DROP COLUMN "qty"',
      'CREATE INDEX ix ON items (note)',
    ]);
    expect(options).toEqual({ stopOnError: true, transaction: true });
  });

  it('never calls an empty scan safe, and shows what could not be checked', async () => {
    await open(scan({ gaps: ['Triggers could not be read: permission denied'] }));
    expect(screen.getByTestId('column-drop-none').textContent).toMatch(/not proof/);
    expect(screen.getByTestId('column-drop-gaps').textContent).toContain('permission denied');
    expect(screen.getByTestId('column-drop-unseen').textContent).toContain('Application code');
    expect(screen.getByTestId('column-drop-panel').textContent).not.toMatch(/\bsafe\b/i);
  });

  it('gives no script while something needs a decision', async () => {
    await open(scan({ objects: [{ kind: 'view', name: 'v_items', certain: true }, routine] }));
    expect(screen.getByTestId('column-drop-refused').textContent).toMatch(/One thing needs your decision/);
    expect(screen.queryByTestId('column-drop-steps')).toBeNull();
    expect(screen.queryByTestId('column-drop-run')).toBeNull();
    expect(screen.getAllByTestId('column-drop-item').map((e) => e.dataset.action)).toEqual(['block', 'review']);
  });

  it('keeps Run off until the possible matches are ticked as read', async () => {
    await open(scan({ objects: [routine] }));
    expect(screen.getByTestId('column-refs-function-restock-lines').textContent).toContain('SET qty = 1');
    expect(runButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('column-drop-reviewed'));
    expect(runButton().disabled).toBe(false);
  });

  it('scans again before running, and runs nothing when the answer changed', async () => {
    await open(scan());
    fetchScan.mockResolvedValue(scan({ objects: [{ kind: 'view', name: 'brand_new', certain: true }] }));
    fireEvent.click(runButton());
    fireEvent.click(screen.getByTestId('column-drop-confirm'));
    await waitFor(() => expect(screen.getByTestId('column-drop-run-error').textContent).toMatch(/changed since the scan/));
    expect(executeSql).not.toHaveBeenCalled();
    expect(screen.getByTestId('column-drop-impact').textContent).toContain('brand_new');
  });

  it('names the step that failed', async () => {
    await open(scan({ objects: [index] }));
    executeSql.mockResolvedValue({ results: [okRow, { ok: false, error: 'other objects depend on it.', durationMs: 1 }] });
    fireEvent.click(runButton());
    fireEvent.click(screen.getByTestId('column-drop-confirm'));
    await waitFor(() => expect(screen.getByTestId('column-drop-run-error').textContent).toBe('Drop qty: other objects depend on it. Nothing was changed.'));
  });

  it('drops the answer to an older scan', async () => {
    let first: (s: ColumnDropScan) => void = () => undefined;
    fetchScan.mockImplementationOnce(() => new Promise((r) => (first = r)));
    fetchScan.mockResolvedValue(scan({ objects: [{ kind: 'view', name: 'for_note', certain: true }] }));
    render(<ColumnDropPanel lockedConnectionId="pg" />);
    pick('column-drop-table', 'items');
    pick('column-drop-column', 'qty');
    pick('column-drop-column', 'note');
    await screen.findByText('for_note');
    await act(async () => first(scan({ objects: [{ kind: 'view', name: 'for_qty', certain: true }] })));
    expect(screen.queryByText('for_qty')).toBeNull();
  });

  it('opens the whole script in a tab for this connection only', async () => {
    const setActiveView = vi.spyOn(useUiStore.getState(), 'setActiveView');
    await open(scan());
    fireEvent.click(screen.getByTestId('column-drop-open-editor'));
    const editor = useSqlEditorStore.getState();
    expect(editor.activeTab().title).toBe('Drop items.qty');
    expect(editor.activeTab().sql).toMatch(/^BEGIN;\n-- Step 1: Drop qty\nALTER TABLE .*\nCOMMIT;\n$/);
    expect(editor.activeConnectionIds()).toEqual(['pg']);
    expect(setActiveView).toHaveBeenCalledWith('sqlEditor');
  });

  it('says "not yet" on an engine it does not cover, and scans nothing', () => {
    render(<ColumnDropPanel lockedConnectionId="ora" />);
    expect(screen.getByTestId('column-drop-unsupported').textContent).toMatch(/not available for Oracle.* yet/);
    expect(screen.queryByTestId('column-drop-table')).toBeNull();
    expect(fetchScan).not.toHaveBeenCalled();
  });

  it('needs the Change schema permission to run', async () => {
    useAuthStore.setState({ user: { id: 'u2', email: 'u2@x.test', role: 'viewer', permissions: ['utility.access'] } as never });
    await open(scan());
    expect(runButton().disabled).toBe(true);
  });
});
