/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Where an editor write goes is decided in the editor, by the reader.
 *
 * The 2026-12-07 walks found two ways it was decided somewhere else. Ticking a
 * destination in a new tab changed every other tab's destinations, because the
 * tabs shared one list by default; a BEGIN/UPDATE typed in the first tab then
 * ran on both databases while that tab's sidebar showed one. And merely
 * unlocking or picking a connection in Utilities added it to the active tab, so
 * the next write fanned out to engines the reader had never chosen.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/api/schemaApi', () => ({
  loadSchema: vi.fn(async () => ({ tables: [] })),
}));

import { useSyncStore } from '@/features/compare';
import { resetSessionPasswordsForTests } from '@/shared/lib/sessionPasswords';
import { useSqlEditorStore } from './useSqlEditorStore';
import { createTab } from './sqlEditorTabLogic';

const CONNECTIONS = [
  { id: 'pg', name: 'PG', dialect: 'postgres', hasPassword: true },
  { id: 'ms', name: 'MSSQL', dialect: 'mssql', hasPassword: true },
  // Saved without a password: using it asks for one.
  { id: 'db2', name: 'Db2', dialect: 'db2', hasPassword: false },
  { id: 'crdb', name: 'Cockroach', dialect: 'cockroachdb', hasPassword: false },
  { id: 'yb', name: 'Yugabyte', dialect: 'yugabytedb', hasPassword: false },
];

const destinationsOf = (tabId: string) => {
  const s = useSqlEditorStore.getState();
  const tab = s.tabs.find((t) => t.id === tabId)!;
  return s.shareDestinations ? s.sharedConnectionIds : tab.selectedConnectionIds;
};

beforeEach(() => {
  resetSessionPasswordsForTests();
  useSyncStore.setState({ connections: CONNECTIONS as never });
  const first = createTab({ id: 't1', title: 'Query 1', selectedConnectionIds: ['pg'] });
  useSqlEditorStore.setState({
    tabs: [first],
    activeTabId: first.id,
    sessionPasswords: {},
    pendingPassword: null,
    sharedConnectionIds: [],
    shareDestinations: false,
    schemaCache: {},
  });
});

describe('a fresh editor', () => {
  it('keeps destinations per tab until the reader turns sharing on', () => {
    expect(useSqlEditorStore.getInitialState().shareDestinations).toBe(false);
  });

  it('ticking a connection in a new tab leaves the first tab alone', () => {
    // Start from the store's own default, not one this file chose.
    useSqlEditorStore.setState({
      shareDestinations: useSqlEditorStore.getInitialState().shareDestinations,
      sharedConnectionIds: ['pg'],
    });
    useSqlEditorStore.getState().addTab();
    const second = useSqlEditorStore.getState().activeTabId;
    useSqlEditorStore.getState().toggleConnection('ms');

    expect(destinationsOf('t1')).toEqual(['pg']);
    expect(destinationsOf(second)).toEqual(['ms']);
  });
});

describe('a saved editor from before per-tab destinations', () => {
  it('turns sharing off and gives every tab the list it was running on', () => {
    const migrate = useSqlEditorStore.persist.getOptions().migrate!;
    const migrated = migrate(
      {
        tabs: [
          { id: 'a', title: 'A', sql: '', selectedConnectionIds: [], layout: 'byCredential' },
          { id: 'b', title: 'B', sql: '', selectedConnectionIds: ['ms'], layout: 'byCredential' },
        ],
        activeTabId: 'a',
        shareDestinations: true,
        sharedConnectionIds: ['pg', 'ms'],
        recentQueries: [],
      },
      8
    ) as { shareDestinations: boolean; tabs: Array<{ selectedConnectionIds: string[] }> };

    expect(migrated.shareDestinations).toBe(false);
    // Nothing a tab ran on silently changes on upgrade; what stops is the coupling.
    expect(migrated.tabs.map((t) => t.selectedConnectionIds)).toEqual([
      ['pg', 'ms'],
      ['pg', 'ms'],
    ]);
  });

  it('leaves a per-tab snapshot as it was', () => {
    const migrate = useSqlEditorStore.persist.getOptions().migrate!;
    const migrated = migrate(
      {
        tabs: [{ id: 'a', title: 'A', sql: '', selectedConnectionIds: ['ms'], layout: 'byCredential' }],
        activeTabId: 'a',
        shareDestinations: false,
        sharedConnectionIds: ['pg'],
        recentQueries: [],
      },
      8
    ) as { shareDestinations: boolean; tabs: Array<{ selectedConnectionIds: string[] }> };

    expect(migrated.shareDestinations).toBe(false);
    expect(migrated.tabs[0]!.selectedConnectionIds).toEqual(['ms']);
  });
});

describe('a connection used outside the editor', () => {
  it('unlocking it stores the password and does not make it a destination', () => {
    useSqlEditorStore.getState().unlockConnection('db2', 'pw');

    expect(destinationsOf('t1')).toEqual(['pg']);
    expect(useSqlEditorStore.getState().sessionPasswords.db2).toBe('pw');
    expect(useSqlEditorStore.getState().pendingPassword).toBeNull();
  });

  it('answering a password prompt raised by a schema load does not make it a destination', async () => {
    await useSqlEditorStore.getState().ensureSchema('db2');
    expect(useSqlEditorStore.getState().pendingPassword?.id).toBe('db2');

    useSqlEditorStore.getState().submitSessionPassword('pw');

    expect(destinationsOf('t1')).toEqual(['pg']);
    expect(useSqlEditorStore.getState().sessionPasswords.db2).toBe('pw');
  });

  it('ticking it in the editor still asks for the password and then checks it', () => {
    useSqlEditorStore.getState().toggleConnection('db2');
    expect(useSqlEditorStore.getState().pendingPassword?.id).toBe('db2');

    useSqlEditorStore.getState().submitSessionPassword('pw');

    expect(destinationsOf('t1')).toEqual(['pg', 'db2']);
  });

  it('sending SQL to the editor opens a tab that runs on that connection only', () => {
    useSqlEditorStore.getState().openSqlInNewTab('ALTER TABLE t ADD c INT;', {
      connectionId: 'ms',
      title: 'From Utilities',
    });

    const s = useSqlEditorStore.getState();
    expect(s.tabs).toHaveLength(2);
    const opened = s.tabs.find((t) => t.id === s.activeTabId)!;
    expect(opened.id).not.toBe('t1');
    expect(opened.title).toBe('From Utilities');
    expect(opened.sql).toBe('ALTER TABLE t ADD c INT;');
    expect(destinationsOf(opened.id)).toEqual(['ms']);
    // The tab the reader was working in keeps its SQL and its destination.
    expect(destinationsOf('t1')).toEqual(['pg']);
  });

  it('with sharing turned on, sending SQL opens an unshared tab and leaves every other tab on the shared list', () => {
    const second = createTab({ id: 't2', title: 'Query 2' });
    useSqlEditorStore.setState({
      tabs: [...useSqlEditorStore.getState().tabs, second],
      shareDestinations: true,
      sharedConnectionIds: ['pg', 'db2'],
    });
    useSqlEditorStore.getState().openSqlInNewTab('SELECT 1;', { connectionId: 'ms' });

    const s = useSqlEditorStore.getState();
    const opened = s.activeTabId;
    expect(destinationsOf(opened)).toEqual(['ms']);
    // Not narrowed to `ms`: both earlier tabs still run where they ran.
    expect(destinationsOf('t1')).toEqual(['pg', 'db2']);
    expect(destinationsOf('t2')).toEqual(['pg', 'db2']);
    expect(s.shareDestinations).toBe(false);
  });

  it('a connection that needs a password is checked only after the prompt is answered', () => {
    useSqlEditorStore.getState().openSqlInNewTab('SELECT 1;', { connectionId: 'db2' });
    const opened = useSqlEditorStore.getState().activeTabId;
    expect(destinationsOf(opened)).toEqual([]);
    expect(useSqlEditorStore.getState().pendingPassword?.id).toBe('db2');

    useSqlEditorStore.getState().submitSessionPassword('pw');
    expect(destinationsOf(opened)).toEqual(['db2']);
    expect(destinationsOf('t1')).toEqual(['pg']);
  });

  it.each(['crdb', 'yb'])(
    'allows connecting passwordless saved connection (%s) with an empty session password',
    (id) => {
      useSqlEditorStore.getState().toggleConnection(id);
      expect(useSqlEditorStore.getState().pendingPassword?.id).toBe(id);

      // Submitting an empty password must not be a no-op — it unlocks the
      // connection as passwordless for this session and adds it as a destination.
      useSqlEditorStore.getState().submitSessionPassword('');
      expect(useSqlEditorStore.getState().pendingPassword).toBeNull();
      expect(destinationsOf('t1')).toEqual(['pg', id]);

      // Toggling off and back on in the same session does not re-prompt.
      useSqlEditorStore.getState().toggleConnection(id);
      useSqlEditorStore.getState().toggleConnection(id);
      expect(useSqlEditorStore.getState().pendingPassword).toBeNull();
      expect(destinationsOf('t1')).toEqual(['pg', id]);
    }
  );
});
