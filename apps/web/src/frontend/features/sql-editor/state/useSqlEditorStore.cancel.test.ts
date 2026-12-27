/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tests for in-flight query cancellation (`cancelRun()`):
 * - Aborts the active `AbortSignal` passed to `executeSql`
 * - Clears `runningTabId` immediately
 * - Marks running destinations as `status: 'error'` with what Stop can promise on that engine
 * - Prevents late-settling aborted promises from overwriting the cancelled state
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const executeSql = vi.hoisted(() => vi.fn());

vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));
vi.mock('@/shared/api/appSecretsApi', () => ({
  resolveAppSecrets: async () => ({ secrets: {}, errors: {} }),
}));

import { useSyncStore } from '@/features/compare';
import { stoppedMessage, useSqlEditorStore } from './useSqlEditorStore';
import { createTab } from './sqlEditorTabLogic';

async function arm(sql: string, connectionIds = ['c1', 'c2']) {
  await useSqlEditorStore.persist.rehydrate();
  const tab = createTab({
    id: 't-cancel',
    title: 'Slow Query',
    sql,
    checkedStatements: [],
    selectedConnectionIds: connectionIds,
  });
  useSyncStore.setState({
    connections: connectionIds.map(
      (id, idx) =>
        ({
          id,
          name: `DB ${idx + 1}`,
          dialect: 'postgres',
          hasPassword: true,
        }) as never
    ),
  });
  useSqlEditorStore.setState({
    tabs: [tab],
    activeTabId: tab.id,
    oneTransaction: false,
    shareDestinations: false,
    sharedConnectionIds: [],
    safeMode: true,
    runningTabId: null,
    variables: [],
    resultsByTab: {},
  });
  return tab.id;
}

describe('useSqlEditorStore.cancelRun()', () => {
  beforeEach(() => {
    executeSql.mockReset();
  });

  it('aborts the in-flight AbortSignal, clears runningTabId, and marks running destinations as cancelled', async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<() => void> = [];

    executeSql.mockImplementation((_ref, _stmts, _max, _offset, _params, opts) => {
      const signal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      if (signal) signals.push(signal);
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        resolvers.push(() =>
          resolve({
            results: [
              { ok: true, columns: ['n'], rows: [[1]], rowCount: 1, truncated: false, durationMs: 5 },
            ],
          })
        );
      });
    });

    const tabId = await arm('SELECT pg_sleep(30);', ['c1', 'c2']);
    const runPromise = useSqlEditorStore.getState().execute();

    // Wait for executeSql to be invoked for both connections.
    await vi.waitFor(() => {
      expect(executeSql).toHaveBeenCalledTimes(2);
    });

    expect(useSqlEditorStore.getState().runningTabId).toBe(tabId);
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => !s.aborted)).toBe(true);

    // Cancel the in-flight run.
    useSqlEditorStore.getState().cancelRun();

    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(useSqlEditorStore.getState().runningTabId).toBeNull();

    const runsAfterCancel = useSqlEditorStore.getState().resultsByTab[tabId]?.runs ?? [];
    expect(runsAfterCancel).toHaveLength(2);
    for (const run of runsAfterCancel) {
      expect(run.status).toBe('error');
      expect(run.error).toContain('asked the database to cancel');
    }

    // Even after the underlying promise settles, cancelled state must not be overwritten.
    await runPromise;

    expect(useSqlEditorStore.getState().runningTabId).toBeNull();
    const runsAfterSettle = useSqlEditorStore.getState().resultsByTab[tabId]?.runs ?? [];
    for (const run of runsAfterSettle) {
      expect(run.status).toBe('error');
      expect(run.error).toContain('asked the database to cancel');
    }
  });

  it('preserves already-finished destinations when cancelling a multi-destination run', async () => {
    let secondSignal: AbortSignal | undefined;

    executeSql.mockImplementation((ref, _stmts, _max, _offset, _params, opts) => {
      const connId = (ref as { connectionId: string }).connectionId;
      if (connId === 'c1') {
        return Promise.resolve({
          results: [
            { ok: true, columns: ['n'], rows: [[42]], rowCount: 1, truncated: false, durationMs: 2 },
          ],
        });
      }
      secondSignal = (opts as { signal?: AbortSignal } | undefined)?.signal;
      return new Promise((_resolve, reject) => {
        secondSignal?.addEventListener(
          'abort',
          () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })),
          { once: true }
        );
      });
    });

    const tabId = await arm('SELECT 42;', ['c1', 'c2']);
    const runPromise = useSqlEditorStore.getState().execute();

    // Wait until c1 finishes while c2 is still running.
    await vi.waitFor(() => {
      const runs = useSqlEditorStore.getState().resultsByTab[tabId]?.runs ?? [];
      expect(runs.find((r) => r.connectionId === 'c1')?.status).toBe('done');
      expect(runs.find((r) => r.connectionId === 'c2')?.status).toBe('running');
    });

    useSqlEditorStore.getState().cancelRun();
    await runPromise;

    expect(secondSignal?.aborted).toBe(true);
    const runs = useSqlEditorStore.getState().resultsByTab[tabId]?.runs ?? [];
    expect(runs.find((r) => r.connectionId === 'c1')?.status).toBe('done');
    expect(runs.find((r) => r.connectionId === 'c2')?.status).toBe('error');
    expect(runs.find((r) => r.connectionId === 'c2')?.error).toContain('asked the database to cancel');
  });

  it('promises only what the engine allows', () => {
    expect(stoppedMessage('postgres')).toContain('asked the database to cancel');
    expect(stoppedMessage('sqlserver')).toContain('may still finish');
    expect(stoppedMessage('postgres', { mayHoldTransaction: true })).toContain('COMMIT or ROLLBACK');
    expect(stoppedMessage('postgres', { codeCell: true })).toContain('may still finish');
  });
});
