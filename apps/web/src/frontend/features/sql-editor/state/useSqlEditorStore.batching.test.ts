/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A Run sends consecutive plain SQL statements to a destination in one
 * /sql/execute request (statements[]), not one request each.
 *
 * 2026-12-07 walks: a long script met the 60-a-minute request limit at about 55
 * statements. Batches split only where they must: around code cells, after a
 * `-- @set` (what follows may read it), and at the server's MAX_STATEMENTS.
 * Results still land on the statement they belong to.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';

const executeSql = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));
vi.mock('@/shared/api/appSecretsApi', () => ({
  resolveAppSecrets: async () => ({ secrets: {}, errors: {} }),
}));
const runCodeCell = vi.hoisted(() => vi.fn());
vi.mock('@/features/sql-editor/lib/codeCellRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/sql-editor/lib/codeCellRunner')>()),
  runCodeCell: (...args: unknown[]) => runCodeCell(...args),
}));

import { useAuthStore } from '@/platform/authStore';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from './useSqlEditorStore';
import { createTab } from './sqlEditorTabLogic';

/** Echo server: each statement's result carries its own SQL, so mapping is checkable. */
function echo() {
  executeSql.mockImplementation(async (ref: { connectionId: string }, sent: string[]) => ({
    results: sent.map((sql) => ({
      ok: true as const,
      columns: ['sql', 'conn'],
      rows: [[sql, ref.connectionId]],
      rowCount: 1,
      durationMs: 1,
    })),
  }));
}

async function arm(statements: string[], connectionIds = ['c1']) {
  useAuthStore.setState({
    user: { id: 'u', email: 'u@example.com', onboardingCompleted: true, role: 'admin', permissions: DEFAULT_ROLE_PERMISSIONS.admin },
    status: 'ready',
  } as never);
  await useSqlEditorStore.persist.rehydrate();
  const tab = createTab({
    id: 't1',
    title: 'Q',
    sql: statements.join('\n'),
    checkedStatements: statements.map((_, i) => i),
    selectedConnectionIds: connectionIds,
  });
  useSyncStore.setState({
    connections: connectionIds.map((id) => ({ id, name: id, dialect: 'postgres', hasPassword: true })) as never,
  });
  useSqlEditorStore.setState({
    tabs: [tab],
    activeTabId: tab.id,
    shareDestinations: false,
    sharedConnectionIds: [],
    runningTabId: null,
    variables: [],
    resultsByTab: {},
    safeMode: false,
    oneTransaction: false,
  });
  return tab.id;
}

const sentBatches = () => executeSql.mock.calls.map((c) => c[1] as string[]);
const cell = (r: { ok: boolean; rows?: unknown[][] } | undefined) => (r && r.ok ? r.rows?.[0]?.[0] : undefined);

beforeEach(() => {
  executeSql.mockReset();
  runCodeCell.mockReset();
});

describe('a Run batches plain SQL per destination', () => {
  it('sends 30 statements as 25 + 5, and every result lands on its own statement', async () => {
    echo();
    const statements = Array.from({ length: 30 }, (_, i) => `SELECT ${i + 1};`);
    const tabId = await arm(statements);
    await useSqlEditorStore.getState().execute();

    expect(sentBatches().map((b) => b.length)).toEqual([25, 5]);
    const state = useSqlEditorStore.getState().resultsByTab[tabId]!;
    const run = state.runs[0]!;
    expect(run.status).toBe('done');
    expect(run.results).toHaveLength(30);
    run.results!.forEach((r, i) => expect(String(cell(r))).toMatch(new RegExp(`^SELECT ${i + 1};?$`)));
    expect(state.ranStatementIndices).toEqual(statements.map((_, i) => i));
    // Paging still knows each statement's SQL.
    expect(state.pageSqlByConnection?.c1).toHaveLength(30);
    expect(state.pageSqlByConnection?.c1?.[29]).toMatch(/SELECT 30/);
    // Every batch rides the tab's session.
    for (const call of executeSql.mock.calls) expect((call[5] as { session?: { id: string } }).session?.id).toBeTruthy();
  });

  it('keeps destinations apart: one batch each, results on the right destination', async () => {
    echo();
    const tabId = await arm(['SELECT 1;', 'SELECT 2;'], ['a', 'b']);
    await useSqlEditorStore.getState().execute();
    expect(executeSql).toHaveBeenCalledTimes(2);
    for (const run of useSqlEditorStore.getState().resultsByTab[tabId]!.runs) {
      expect(run.results).toHaveLength(2);
      expect(run.results!.every((r) => r.ok && r.rows[0]![1] === run.connectionId)).toBe(true);
    }
  });

  it('splits after a -- @set, so the next statement reads the value it set', async () => {
    echo();
    executeSql.mockImplementationOnce(async () => ({
      results: [{ ok: true as const, columns: ['n'], rows: [[42]], rowCount: 1, durationMs: 1 }],
    }));
    await arm(['-- @set x\nSELECT 42 AS n;', 'SELECT ${{x}} AS y;', 'SELECT 3;']);
    await useSqlEditorStore.getState().execute();
    const batches = sentBatches();
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(1);
    expect(batches[1]![0]).toMatch(/SELECT 42 AS y/);
    expect(batches[1]).toHaveLength(2);
  });

  it('splits around a code cell and keeps the order of results', async () => {
    echo();
    runCodeCell.mockResolvedValue({
      result: { ok: true, columns: ['sql'], rows: [['cell']], rowCount: 1, durationMs: 1 },
      directives: [],
    });
    const tabId = await arm(['SELECT 1;', 'SELECT 2;', '-- @js\nreturn [];\n-- @end', 'SELECT 3;']);
    await useSqlEditorStore.getState().execute();
    expect(sentBatches().map((b) => b.length)).toEqual([2, 1]);
    const results = useSqlEditorStore.getState().resultsByTab[tabId]!.runs[0]!.results!;
    expect(results.map((r) => String(cell(r)))).toEqual([
      expect.stringMatching(/SELECT 1/),
      expect.stringMatching(/SELECT 2/),
      'cell',
      expect.stringMatching(/SELECT 3/),
    ]);
  });

  it('a failed statement inside a batch fails alone; the rest keep their results', async () => {
    executeSql.mockImplementation(async (_ref: unknown, sent: string[]) => ({
      results: sent.map((sql) =>
        /boom/.test(sql)
          ? { ok: false as const, error: 'relation "boom" does not exist', durationMs: 1 }
          : { ok: true as const, columns: ['sql'], rows: [[sql]], rowCount: 1, durationMs: 1 }
      ),
    }));
    const tabId = await arm(['SELECT 1;', 'SELECT * FROM boom;', 'SELECT 3;']);
    await useSqlEditorStore.getState().execute();
    expect(executeSql).toHaveBeenCalledTimes(1);
    const results = useSqlEditorStore.getState().resultsByTab[tabId]!.runs[0]!.results!;
    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
  });

  it('statements the server left unrun after losing the session say "Not run" and why', async () => {
    executeSql.mockImplementation(async (_ref: unknown, sent: string[]) => ({
      results: [
        { ok: true as const, columns: ['n'], rows: [[1]], rowCount: 1, durationMs: 1 },
        { ok: false as const, error: 'Connection lost', durationMs: 1 },
      ].slice(0, Math.min(2, sent.length)),
      session: { id: 's', inTransaction: false, lost: true },
    }));
    const tabId = await arm(['SELECT 1;', 'SELECT 2;', 'SELECT 3;', 'SELECT 4;']);
    await useSqlEditorStore.getState().execute();
    const results = useSqlEditorStore.getState().resultsByTab[tabId]!.runs[0]!.results!;
    expect(results).toHaveLength(4);
    for (const r of results.slice(2)) expect(!r.ok && r.error).toMatch(/^Not run: .*Connection lost/);
  });
});
