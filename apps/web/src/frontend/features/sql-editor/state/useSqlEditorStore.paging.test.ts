/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Next page is offered for a statement the destination's engine reads as one
 * pageable SELECT.
 *
 * The run asked `isPageableStatement(sql)` with no dialect, and an unnamed
 * dialect reads SQL Server's batch rules: `backup`, `open`, `close` and
 * `checkpoint` start T-SQL statements, so on PostgreSQL `SELECT * FROM backup
 * ORDER BY id` counted as two statements and Next page stayed disabled.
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

const PG_READS = ['SELECT * FROM backup ORDER BY id', 'SELECT id, open, close FROM candles', 'SELECT * FROM checkpoint'];

async function run(dialect: string, statements: string[], oneTransaction = false) {
  useAuthStore.setState({
    user: { id: 'u', email: 'u@example.com', onboardingCompleted: true, role: 'editor', permissions: DEFAULT_ROLE_PERMISSIONS.editor },
    status: 'ready',
  } as never);
  await useSqlEditorStore.persist.rehydrate();
  const tab = createTab({
    id: 't1',
    title: 'Q',
    sql: statements.map((s) => `${s};`).join('\n'),
    checkedStatements: statements.map((_, i) => i),
    selectedConnectionIds: ['c1'],
  });
  useSyncStore.setState({ connections: [{ id: 'c1', name: 'DB', dialect, hasPassword: true } as never] });
  useSqlEditorStore.setState({
    tabs: [tab],
    activeTabId: tab.id,
    shareDestinations: false,
    sharedConnectionIds: [],
    runningTabId: null,
    variables: [],
    resultsByTab: {},
    safeMode: false,
    oneTransaction,
  });
  executeSql.mockImplementation(async (_ref: unknown, sqls: string[]) => ({
    results: sqls.map(() => ({ ok: true, columns: ['id'], rows: [[1]], rowCount: 1, truncated: true, durationMs: 1 })),
  }));
  await useSqlEditorStore.getState().execute();
  return useSqlEditorStore.getState().resultsByTab[tab.id]?.pageSqlByConnection?.c1 ?? [];
}

beforeEach(() => {
  executeSql.mockReset();
});

describe('paging reads each statement as the destination does (review S2)', () => {
  it('pages PostgreSQL reads whose names are T-SQL keywords, statement by statement', async () => {
    expect(await run('postgres', PG_READS)).toEqual(PG_READS.map((s) => `${s};`));
  });

  it('pages them in a One transaction run too', async () => {
    expect(await run('postgres', PG_READS, true)).toEqual(PG_READS.map((s) => `${s};`));
  });

  it('does not page a SQL Server cell that is two statements', async () => {
    expect(await run('sqlserver', ['SELECT 1 DROP TABLE t'])).toEqual(['']);
  });

  it('hands the Safe-mode dialog the destinations’ engines, so it reads the writes as they do', async () => {
    await run('postgres', ['SELECT 1']);
    useSqlEditorStore.setState({ safeMode: true });
    useSqlEditorStore.getState().setSql('UPDATE t SET flags = flags # 4 WHERE id = 1;');
    await useSqlEditorStore.getState().execute();
    expect(useSqlEditorStore.getState().pendingWriteConfirm?.dialects).toEqual(['postgres']);
  });
});

