/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * "Open in SQL Editor" from Access → Users, with a password typed.
 *
 * The Password field promises the value is not stored, sent anywhere or kept in
 * history. Opening the statement in the editor used to hand it the
 * password-substituted SQL, so the editor tab — saved to localStorage — and,
 * once run, the Runs list both held `CREATE ROLE … PASSWORD 'the-password'`.
 * These tests use the real editor store and look at what it would save.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';

const executeSql = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));
vi.mock('@/shared/api/appSecretsApi', () => ({
  resolveAppSecrets: async () => ({ secrets: {}, errors: {} }),
}));
const fetchDbAccess = vi.fn();
vi.mock('@/shared/api/schemaApi', () => ({
  fetchDbAccess: (...args: unknown[]) => fetchDbAccess(...args),
  fetchSchemaList: async () => ['public'],
  loadSchema: async () => ({ tables: [] }),
}));

import { useAuthStore } from '@/platform/authStore';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from '@/features/sql-editor/state';
import { AccessView } from './AccessView';

const PASSWORD = 'Walk-QA-pw-123';

/** Exactly what the editor store writes to localStorage. */
const persisted = () =>
  JSON.stringify(useSqlEditorStore.persist.getOptions().partialize!(useSqlEditorStore.getState()));

beforeEach(() => {
  executeSql.mockReset().mockResolvedValue({
    results: [{ ok: true, columns: [], rows: [], rowCount: 0, truncated: false, durationMs: 1 }],
  });
  fetchDbAccess.mockReset().mockResolvedValue({
    dialect: 'postgres',
    schema: 'public',
    mode: 'native',
    support: { mode: 'native', query: true, grant: true, hint: '' },
    principals: [],
    privileges: [],
  });
  useAuthStore.setState({
    user: {
      id: 'owner',
      email: 'owner@example.com',
      onboardingCompleted: true,
      role: 'owner',
      permissions: [...DEFAULT_ROLE_PERMISSIONS.owner],
    },
    status: 'ready',
    error: null,
    busy: false,
    refreshMe: vi.fn(async () => {}),
  });
  useSyncStore.setState({
    connections: [
      {
        id: 'c1',
        name: 'Demo PG',
        dialect: 'postgres',
        database: 'app',
        schema: 'public',
        host: '127.0.0.1',
        port: 5432,
        username: 'foxuser',
        hasPassword: true,
      },
    ] as never,
  });
  useSqlEditorStore.setState({
    tabs: useSqlEditorStore.getInitialState().tabs,
    activeTabId: useSqlEditorStore.getInitialState().activeTabId,
    shareDestinations: false,
    sharedConnectionIds: [],
    recentQueries: [],
    resultsByTab: {},
    runningTabId: null,
    pendingWriteConfirm: null,
    variables: [],
  });
});

async function openWithPasswordTyped() {
  render(<AccessView />);
  fireEvent.click(screen.getByTestId('access-tab-users'));
  fireEvent.change(screen.getByTestId('user-connection'), { target: { value: 'c1' } });
  await waitFor(() => expect(screen.getByTestId('user-add-user')).toBeTruthy());
  fireEvent.click(screen.getByTestId('user-add-user'));
  fireEvent.change(screen.getByTestId('user-name'), { target: { value: 'walk_qa' } });
  await waitFor(() => expect(screen.getByTestId('user-sql-password')).toBeTruthy());
  fireEvent.change(screen.getByTestId('user-sql-password'), { target: { value: PASSWORD } });
  // The preview on screen does show it; that is what the field is for.
  await waitFor(() => expect(screen.getByTestId('user-sql').textContent).toContain(PASSWORD));
  fireEvent.click(screen.getByTestId('user-open-sql'));
}

describe('Open in SQL Editor with a typed password', () => {
  it('hands the editor the statement with the <password> placeholder', async () => {
    await openWithPasswordTyped();

    const s = useSqlEditorStore.getState();
    const tab = s.tabs.find((t) => t.id === s.activeTabId)!;
    expect(tab.sql).toMatch(/CREATE (ROLE|USER)/i);
    expect(tab.sql).toContain('<password>');
    expect(tab.sql).not.toContain(PASSWORD);
    expect(tab.selectedConnectionIds).toEqual(['c1']);
  });

  it('keeps the password out of everything the editor saves, before and after a run', async () => {
    await openWithPasswordTyped();
    expect(persisted()).not.toContain(PASSWORD);

    await useSqlEditorStore.getState().execute({ confirmedWrites: true });
    expect(useSqlEditorStore.getState().recentQueries.length).toBeGreaterThan(0);
    expect(persisted()).not.toContain(PASSWORD);
  });

  it('tells the reader, in the editor, to put the password in themselves', async () => {
    // They land in the editor, so the note has to be there, not on Access.
    await openWithPasswordTyped();
    const s = useSqlEditorStore.getState();
    const tab = s.tabs.find((t) => t.id === s.activeTabId)!;
    expect(tab.sql.split('\n')[0]).toMatch(/^-- .*replace <password>/i);
  });
});
