// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The editor store loads the theme store, which reads the colour scheme.
window.matchMedia ??= ((media: string) => ({
  matches: false,
  media,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const saved = (version: number, recentQueries: unknown[]) =>
  localStorage.setItem('foxschema-sql-editor', JSON.stringify({ version, state: { recentQueries } }));

const query = { id: 'r1', sql: 'SELECT 1', title: 'Ping', selectedConnectionIds: [], ranAt: 1 };

describe('recent queries for the shell', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('reads the saved list without loading the SQL editor store', async () => {
    saved(9, [query]);
    const { useRecentQueries } = await import('./recentQueries');
    expect(useRecentQueries.getState().recentQueries).toEqual([query]);
  });

  it('ignores a snapshot from an older version, which the editor store migrates', async () => {
    saved(8, [{ sql: 'SELECT 1' }]);
    const { useRecentQueries } = await import('./recentQueries');
    expect(useRecentQueries.getState().recentQueries).toEqual([]);
  });

  it('follows the editor store once it loads, and opens queries through it', async () => {
    const { useRecentQueries, openRecentQuery } = await import('./recentQueries');
    const { useSqlEditorStore } = await import('./useSqlEditorStore');
    useSqlEditorStore.setState({ recentQueries: [query] });
    expect(useRecentQueries.getState().recentQueries).toEqual([query]);

    const open = vi.spyOn(useSqlEditorStore.getState(), 'openRecentQuery');
    await openRecentQuery('r1');
    expect(open).toHaveBeenCalledWith('r1');
  });

  it('opens SQL from another screen in a new tab on that connection only', async () => {
    const { openSqlInEditor } = await import('./recentQueries');
    const { useSqlEditorStore } = await import('./useSqlEditorStore');
    const { createTab } = await import('./sqlEditorTabLogic');
    const mine = createTab({ id: 'mine', sql: 'SELECT 1;', selectedConnectionIds: ['a', 'b'] });
    useSqlEditorStore.setState({ tabs: [mine], activeTabId: 'mine', shareDestinations: false });

    await openSqlInEditor('ALTER TABLE t ADD c INT;', 'c');

    const s = useSqlEditorStore.getState();
    const opened = s.tabs.find((t) => t.id === s.activeTabId)!;
    expect(opened.id).not.toBe('mine');
    expect(opened.sql).toBe('ALTER TABLE t ADD c INT;');
    expect(opened.selectedConnectionIds).toEqual(['c']);
    expect(s.tabs.find((t) => t.id === 'mine')).toMatchObject({
      sql: 'SELECT 1;',
      selectedConnectionIds: ['a', 'b'],
    });
  });

  it('links workflow SQL tabs by origin, reuses matching tabs without duplicating, and supports unlinking', async () => {
    const { openSqlInEditor } = await import('./recentQueries');
    const { useSqlEditorStore } = await import('./useSqlEditorStore');
    const { createTab } = await import('./sqlEditorTabLogic');
    const mine = createTab({ id: 'mine', sql: 'SELECT 1;', selectedConnectionIds: ['a'] });
    useSqlEditorStore.setState({ tabs: [mine], activeTabId: 'mine', shareDestinations: false });

    const origin = {
      workflowId: 'daily-audit',
      workflowName: 'Daily Audit',
      targetKind: 'pipe' as const,
      nodeId: 'main::run_sql',
      label: 'Run SQL Query',
      connectionId: 'conn-1',
    };

    await openSqlInEditor('SELECT COUNT(*) FROM orders;', 'conn-1', origin);
    const afterFirst = useSqlEditorStore.getState();
    expect(afterFirst.tabs).toHaveLength(2);
    const linked = afterFirst.tabs.find((t) => t.id === afterFirst.activeTabId)!;
    expect(linked.title).toBe('Daily Audit · Run SQL Query');
    expect(linked.workflowOrigin).toEqual(origin);

    // Opening the exact same step again reuses the tab and updates its SQL.
    await openSqlInEditor('SELECT COUNT(*) FROM orders WHERE status = 1;', 'conn-1', origin);
    const afterSecond = useSqlEditorStore.getState();
    expect(afterSecond.tabs).toHaveLength(2);
    expect(afterSecond.activeTabId).toBe(linked.id);
    expect(afterSecond.tabs.find((t) => t.id === linked.id)?.sql).toBe(
      'SELECT COUNT(*) FROM orders WHERE status = 1;'
    );

    // Unlinking clears workflowOrigin.
    afterSecond.setTabWorkflowOrigin(linked.id, null);
    expect(useSqlEditorStore.getState().tabs.find((t) => t.id === linked.id)?.workflowOrigin).toBeNull();
  });
});
