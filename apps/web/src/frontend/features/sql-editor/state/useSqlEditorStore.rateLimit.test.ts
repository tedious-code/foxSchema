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
    const statements = ['SELECT 1', 'SELECT 2', 'SELECT 3', 'SELECT 4', 'SELECT 5'];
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
    executeSql.mockImplementation(async () => {
      calls += 1;
      if (calls === 3) throw new ApiError('Too many requests', 429);
      return { results: [ok] };
    });

    await useSqlEditorStore.getState().execute();

    // Nothing is sent after the refusal: each would be refused too.
    expect(executeSql).toHaveBeenCalledTimes(3);
    const run = useSqlEditorStore.getState().resultsByTab[tab.id]!.runs[0]!;
    expect(run.status).toBe('error');
    const results = run.results ?? [];
    expect(results).toHaveLength(5);
    expect(results[0]!.ok).toBe(true);
    expect(results[1]!.ok).toBe(true);
    const refused = results[2]!;
    expect(!refused.ok && refused.error).toMatch(/request limit/i);
    for (const r of results.slice(3)) expect(!r.ok && r.error).toMatch(/not run/i);
    expect(run.error).toMatch(/statement 3/i);
    expect(run.error).toMatch(/2 statements after it did not run/i);
  });
});
