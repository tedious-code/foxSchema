/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SQL Server across schemas (2026-12-07 walks: no cross-schema data compare).
 *
 * Two connections to `demo_a` and `demo_b` in one database: SQL Server has no
 * session schema, so a bare `customers` reads the login's default schema on
 * both. Fox's own peek queries name the connection's schema; the user's SQL is
 * left as typed, and the run says — without stopping — that bare names do not
 * read the connection's schema.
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

import { useAuthStore } from '@/platform/authStore';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from './useSqlEditorStore';
import { createTab } from './sqlEditorTabLogic';

const ok = { ok: true as const, columns: ['n'], rows: [[1]], rowCount: 1, durationMs: 1 };

async function setup(sql: string, connections: Array<{ id: string; dialect: string; schema?: string }>) {
  useAuthStore.setState({
    user: { id: 'u', email: 'u@example.com', onboardingCompleted: true, role: 'admin', permissions: DEFAULT_ROLE_PERMISSIONS.admin },
    status: 'ready',
  } as never);
  await useSqlEditorStore.persist.rehydrate();
  const tab = createTab({ id: 't1', title: 'Q', sql, checkedStatements: [0], selectedConnectionIds: connections.map((c) => c.id) });
  useSyncStore.setState({
    connections: connections.map((c) => ({ ...c, name: c.id, hasPassword: true })) as never,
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
  return tab;
}

beforeEach(() => {
  executeSql.mockReset();
  executeSql.mockResolvedValue({ results: [ok] });
});

describe('freeform SQL on SQL Server with a non-dbo schema', () => {
  it('runs the SQL as typed and adds a hint naming the bare tables', async () => {
    const tab = await setup('SELECT * FROM customers', [
      { id: 'a', dialect: 'sqlserver', schema: 'demo_a' },
      { id: 'b', dialect: 'sqlserver', schema: 'demo_b' },
    ]);
    await useSqlEditorStore.getState().execute();
    expect(executeSql).toHaveBeenCalledTimes(2);
    for (const call of executeSql.mock.calls) expect(call[1]).toEqual(['SELECT * FROM customers']);
    const warnings = useSqlEditorStore.getState().resultsByTab[tab.id]!.warnings ?? [];
    expect(warnings.some((w) => /a: unqualified table name \(customers\).*"demo_a"/.test(w))).toBe(true);
    expect(warnings.some((w) => /b: .*demo_b\.customers/.test(w))).toBe(true);
  });

  it('says nothing for qualified names, dbo, or an engine with a session schema', async () => {
    let tab = await setup('SELECT * FROM demo_b.customers', [{ id: 'b', dialect: 'sqlserver', schema: 'demo_b' }]);
    await useSqlEditorStore.getState().execute();
    expect(useSqlEditorStore.getState().resultsByTab[tab.id]!.warnings ?? []).toEqual([]);

    tab = await setup('SELECT * FROM customers', [{ id: 'd', dialect: 'sqlserver', schema: 'dbo' }]);
    await useSqlEditorStore.getState().execute();
    expect(useSqlEditorStore.getState().resultsByTab[tab.id]!.warnings ?? []).toEqual([]);

    tab = await setup('SELECT * FROM customers', [{ id: 'p', dialect: 'postgres', schema: 'demo_b' }]);
    await useSqlEditorStore.getState().execute();
    expect(useSqlEditorStore.getState().resultsByTab[tab.id]!.warnings ?? []).toEqual([]);
  });
});

describe("Fox's own peek queries name the connection's schema", () => {
  it('row lookup from a joined grid', async () => {
    await setup('SELECT 1', [{ id: 'b', dialect: 'sqlserver', schema: 'demo_b' }]);
    await useSqlEditorStore.getState().openDataPeekForRow('b', 'customers', [{ column: 'id', value: 3 }]);
    const sent = executeSql.mock.calls.map((c) => String(c[1]?.[0] ?? ''));
    expect(sent.some((s) => s.includes('FROM [demo_b].[customers]'))).toBe(true);
  });

  it('FK drill-down to a parent the catalog named bare', async () => {
    await setup('SELECT 1', [{ id: 'b', dialect: 'sqlserver', schema: 'demo_b' }]);
    await useSqlEditorStore
      .getState()
      .openDataPeekFromFk('b', { name: 'fk', columns: ['cid'], referencedTable: 'customers', referencedColumns: ['id'] }, [3]);
    const sent = executeSql.mock.calls.map((c) => String(c[1]?.[0] ?? ''));
    expect(sent.some((s) => s.includes('FROM [demo_b].[customers]'))).toBe(true);
  });
});
