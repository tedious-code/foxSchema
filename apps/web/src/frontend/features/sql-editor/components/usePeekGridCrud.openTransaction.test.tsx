/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Data Peek's Save runs on a connection of its own, not on an editor tab's
 * session. With a transaction open in a tab on the same connection, the save
 * commits on its own and waits for the rows that transaction locked — which
 * looked like a hang. The grid says so before anyone saves.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { TableSchema } from '@/shared/lib/types';

const editorState = vi.hoisted(() => ({
  safeMode: false,
  sessionPasswords: {},
  tabSessions: {} as Record<string, Record<string, { inTransaction: boolean }>>,
}));

vi.mock('@/features/sql-editor/state/useSqlEditorStore', () => ({
  useSqlEditorStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector(editorState),
    { setState: vi.fn() }
  ),
}));
vi.mock('@/features/compare/state/useSyncStore', () => ({
  useSyncStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ connections: [{ id: 'c1', name: 'test', dialect: 'postgres', schema: 'public' }] }),
}));
vi.mock('@/platform/authStore', () => ({
  useAuthStore: (selector: (state: { can: () => boolean }) => unknown) => selector({ can: () => true }),
}));

import { usePeekGridCrud } from './usePeekGridCrud';

const table: TableSchema = {
  name: 'public.items',
  objectType: 'TABLE',
  columns: [
    { name: 'id', type: 'integer', nullable: false, primaryKey: true },
    { name: 'label', type: 'text', nullable: false, primaryKey: false },
  ],
  indices: [],
  foreignKeys: [],
  primaryKey: { columns: ['id'] },
};

function Harness() {
  const crud = usePeekGridCrud({
    connectionId: 'c1',
    dialect: 'postgres',
    tableName: 'public.items',
    table,
    columns: ['id', 'label'],
    rows: [[1, 'seed']],
    resultOk: true,
    sessionKey: 'tx',
    resultEpoch: 1,
    onAfterWrite: vi.fn(),
    testId: (action) => `test-${action}`,
  });
  return <>{crud.writeErrorBanner}</>;
}

afterEach(() => {
  cleanup();
  editorState.tabSessions = {};
});

describe('Data Peek with a transaction open in an editor tab', () => {
  it('warns that a save runs outside it and may wait on its locks', () => {
    editorState.tabSessions = { t1: { c1: { inTransaction: true } } };
    render(<Harness />);
    expect(screen.getByTestId('test-tx-notice').textContent).toMatch(/runs outside it/);
    expect(screen.getByTestId('test-tx-notice').textContent).toMatch(/waits for any row that transaction has locked/);
  });

  it('says nothing when no tab has one open on this connection', () => {
    editorState.tabSessions = { t1: { other: { inTransaction: true } }, t2: { c1: { inTransaction: false } } };
    render(<Harness />);
    expect(screen.queryByTestId('test-tx-notice')).toBeNull();
  });
});
