/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A long script hits the /sql/execute request limit (2026-12-07 walks: past
 * about 55 statements). The editor kept sending every statement after the
 * first 429, each refused too, and the run ended as one "Too many requests"
 * error with no word on which statement it was or what had run. It stops at
 * the refused statement, keeps what ran, and says what did not.
 *
 * Plain statements now go in batches of up to MAX_STATEMENTS (25) per
 * request, so a refusal lands on a whole batch: its first statement is the
 * refused one, and it and everything after it did not run.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';
import { ApiError } from '@/shared/api/client';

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

beforeEach(() => {
  executeSql.mockReset();
});

describe('a run that hits the request limit', () => {
  it('stops at the refused statement, keeps what ran, and names what did not run', async () => {
    useAuthStore.setState({
      user: { id: 'u', email: 'u@example.com', onboardingCompleted: true, role: 'admin', permissions: DEFAULT_ROLE_PERMISSIONS.admin },
      status: 'ready',
    } as never);
    await useSqlEditorStore.persist.rehydrate();
    const statements = Array.from({ length: 30 }, (_, i) => `SELECT ${i + 1}`);
    const tab = createTab({
      id: 't1',
      title: 'Q',
      sql: statements.map((s) => `${s};`).join('\n'),
      checkedStatements: statements.map((_, i) => i),
      selectedConnectionIds: ['c1'],
    });
    useSyncStore.setState({ connections: [{ id: 'c1', name: 'DB', dialect: 'postgres', hasPassword: true } as never] });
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
    let calls = 0;
    executeSql.mockImplementation(async (_ref: unknown, sent: string[]) => {
      calls += 1;
      if (calls === 2) throw new ApiError('Too many requests', 429);
      return { results: sent.map(() => ok) };
    });

    await useSqlEditorStore.getState().execute();

    // The first 25 went in one request; the second batch was refused.
    expect(executeSql).toHaveBeenCalledTimes(2);
    expect((executeSql.mock.calls[0]![1] as string[]).length).toBe(25);
    const run = useSqlEditorStore.getState().resultsByTab[tab.id]!.runs[0]!;
    expect(run.status).toBe('error');
    const results = run.results ?? [];
    expect(results).toHaveLength(30);
    for (const r of results.slice(0, 25)) expect(r.ok).toBe(true);
    const refused = results[25]!;
    expect(!refused.ok && refused.error).toMatch(/request limit refused it/i);
    for (const r of results.slice(26)) expect(!r.ok && r.error).toMatch(/not run/i);
    expect(run.error).toMatch(/statement 26/i);
    expect(run.error).toMatch(/4 statements after it did not run/i);
    expect(run.error).toMatch(/The 25 before it ran/i);
  });
});
