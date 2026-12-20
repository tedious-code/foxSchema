/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe mode asks before every statement that changes something (2026-12-07
 * walks, "Safe-mode gaps"). INSERT and UPSERT ran without a confirmation on
 * every engine; so did MariaDB `SET STATEMENT … FOR UPDATE`, `KILL`, `DENY`,
 * CockroachDB `CANCEL`, and a SELECT of `pg_terminate_backend`. (Executable
 * comments are split per dialect: sql-splitter.safe-mode-gaps.test.ts.)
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
import { createTab, destinationDialects } from './sqlEditorTabLogic';
import { splitSqlStatements } from '@/shared/lib/sql-splitter';

async function run(dialect: string, sql: string, safeMode = true, checkedStatements: number[] = []) {
  useAuthStore.setState({
    user: { id: 'u', email: 'u@example.com', onboardingCompleted: true, role: 'admin', permissions: DEFAULT_ROLE_PERMISSIONS.admin },
    status: 'ready',
  } as never);
  await useSqlEditorStore.persist.rehydrate();
  const tab = createTab({ id: 't1', title: 'Q', sql, checkedStatements, selectedConnectionIds: ['c1'] });
  useSyncStore.setState({ connections: [{ id: 'c1', name: 'DB', dialect, hasPassword: true } as never] });
  useSqlEditorStore.setState({
    tabs: [tab],
    activeTabId: tab.id,
    shareDestinations: false,
    sharedConnectionIds: [],
    runningTabId: null,
    variables: [],
    resultsByTab: {},
    pendingWriteConfirm: null,
    safeMode,
    oneTransaction: false,
  });
  executeSql.mockImplementation(async (_ref: unknown, sqls: string[]) => ({
    results: sqls.map(() => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 1 })),
  }));
  await useSqlEditorStore.getState().execute();
  return useSqlEditorStore.getState().pendingWriteConfirm;
}


beforeEach(() => {
  executeSql.mockReset();
});

describe('Safe mode confirms every statement that changes something', () => {
  it.each([
    ['postgres', 'INSERT INTO t (id) VALUES (1)'],
    ['postgres', 'INSERT INTO t (id) VALUES (1) ON CONFLICT (id) DO NOTHING'],
    ['postgres', 'WITH x AS (SELECT 1 AS id) INSERT INTO t SELECT id FROM x'],
    ['mysql', 'INSERT INTO t (id) VALUES (1) ON DUPLICATE KEY UPDATE id = id'],
    ['cockroachdb', 'UPSERT INTO t (id) VALUES (1)'],
    ['mariadb', 'SET STATEMENT max_statement_time=1 FOR UPDATE t SET a = 1'],
    ['mysql', 'KILL 42'],
    ['sqlserver', 'KILL 53'],
    ['sqlserver', 'DENY SELECT ON t TO u'],
    ['cockroachdb', "CANCEL SESSION '1'"],
    ['postgres', 'SELECT pg_terminate_backend(pid) FROM pg_stat_activity'],
  ])('%s: %s', async (dialect, sql) => {
    const pending = await run(dialect, sql);
    expect(pending?.writeStatements).toEqual([sql]);
    expect(executeSql).not.toHaveBeenCalled();
  });

  it('runs reads and transaction control without asking', async () => {
    expect(await run('postgres', 'SELECT 1')).toBeNull();
    expect(await run('postgres', 'BEGIN')).toBeNull();
  });
});

const sent = () => executeSql.mock.calls.flatMap((call) => call[1] as string[]);

describe('a statement written only as an executable comment', () => {
  const DROP = '/*!50000 DROP TABLE t */';

  it('is sent on a MySQL tab, and Safe mode confirms it', async () => {
    expect((await run('mysql', DROP))?.writeStatements).toEqual([DROP]);
    expect(executeSql).not.toHaveBeenCalled();
    expect(await run('mysql', DROP, false)).toBeNull();
    expect(sent()).toEqual([DROP]);
  });

  it('is a comment on a PostgreSQL tab, and nothing is sent', async () => {
    expect(await run('postgres', DROP, false)).toBeNull();
    expect(sent()).toEqual([]);
  });

  it('counts as a cell where it runs, so a run check picks the statement the rail shows', async () => {
    const sql = 'SELECT 1;\n/*!50000 DROP TABLE t */;\nSELECT 2;';
    // The rail's cells come from the same split: MySQL shows three, PostgreSQL two.
    expect(splitSqlStatements(sql, destinationDialects(['c1'], [{ id: 'c1', dialect: 'mysql' }])).map((s) => s.text)).toEqual([
      'SELECT 1;',
      '/*!50000 DROP TABLE t */;',
      'SELECT 2;',
    ]);
    expect(splitSqlStatements(sql, destinationDialects(['c1'], [{ id: 'c1', dialect: 'postgres' }]))).toHaveLength(2);
    await run('mysql', sql, false, [2]);
    expect(sent()).toEqual(['SELECT 2;']);
    executeSql.mockReset();
    await run('postgres', sql, false, [1]);
    expect(sent()).toEqual(['SELECT 2;']);
  });

  it('is a comment when the destinations mix engines that do and do not run it', async () => {
    expect(splitSqlStatements(DROP, destinationDialects(['a', 'b'], [{ id: 'a', dialect: 'mysql' }, { id: 'b', dialect: 'postgres' }]))).toEqual([]);
  });
});
