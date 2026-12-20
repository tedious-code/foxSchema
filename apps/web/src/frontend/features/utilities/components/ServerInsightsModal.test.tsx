/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ServerInsightsModal } from './ServerInsightsModal';
import { useAuthStore } from '@/platform/authStore';
import type { AuthUser } from '@/shared/api/authApi';
import * as schemaApi from '@/shared/api/schemaApi';

const mockConnections = [
  { id: 'pg1', name: 'Prod Postgres', dialect: 'postgres', schema: 'public', hasPassword: true },
  { id: 'ora1', name: 'Prod Oracle', dialect: 'oracle', schema: 'FOXUSER', hasPassword: true },
  { id: 'my1', name: 'Prod MySQL', dialect: 'mysql', schema: 'demo_a', hasPassword: true },
];

vi.mock('@/features/compare', () => ({
  useSyncStore: (sel: (s: { connections: typeof mockConnections }) => unknown) =>
    sel({ connections: mockConnections }),
}));

vi.mock('@/features/sql-editor/state', () => ({
  useSqlEditorStore: (sel: (s: {
    ensureConnectionSelected: (id: string) => Promise<void>;
    submitSessionPassword: (pw: string) => void;
    sessionPasswords: Record<string, string>;
  }) => unknown) =>
    sel({
      ensureConnectionSelected: vi.fn().mockResolvedValue(undefined),
      submitSessionPassword: vi.fn(),
      sessionPasswords: {},
    }),
}));

vi.mock('@/shared/api/schemaApi', async () => {
  const actual = await vi.importActual<typeof schemaApi>('@/shared/api/schemaApi');
  return {
    ...actual,
    fetchDbaUtility: vi.fn(),
    fetchSessionLocks: vi.fn(),
    fetchTableHealth: vi.fn(),
    runSessionControl: vi.fn(),
    runTableMaintenance: vi.fn(),
  };
});

describe('ServerInsightsModal — quick filters & live auto-refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'dba@x.test',
        role: 'owner',
        permissions: ['utility.access', 'utility.dba.control'],
      } as unknown as AuthUser,
    });

    vi.mocked(schemaApi.fetchDbaUtility).mockResolvedValue({
      kind: 'sessions',
      dialect: 'postgres',
      schema: 'public',
      mode: 'native',
      sessions: [
        {
          sessionId: '101',
          userName: 'migrator',
          clientHost: '10.0.0.1',
          databaseName: 'app',
          state: 'active',
          waitEvent: null,
          queryText: 'ALTER TABLE orders ADD COLUMN x int',
          connectedAt: null,
          applicationName: 'cli',
        },
        {
          sessionId: '202',
          userName: 'api',
          clientHost: '10.0.0.2',
          databaseName: 'app',
          state: 'idle in transaction',
          waitEvent: 'Lock',
          queryText: 'UPDATE orders SET y = 1',
          connectedAt: null,
          applicationName: 'web',
        },
        {
          sessionId: '303',
          userName: 'worker',
          clientHost: '10.0.0.3',
          databaseName: 'app',
          state: 'IDLE_IN_TRANSACTION',
          waitEvent: null,
          queryText: 'BEGIN',
          connectedAt: null,
          applicationName: 'job',
        },
      ],
    });

    vi.mocked(schemaApi.fetchSessionLocks).mockResolvedValue({
      support: { supported: true, canCancelQuery: true, canTerminateSession: true, hint: '' },
      locks: [
        {
          blockedSessionId: '202',
          blockingSessionId: '101',
          blockedUser: 'api',
          blockingUser: 'migrator',
          lockMode: 'RowExclusiveLock',
          lockedObject: 'public.orders',
          waitSeconds: 12,
          blockedQuery: 'UPDATE orders SET y = 1',
          blockingQuery: 'ALTER TABLE orders ADD COLUMN x int',
        },
      ],
      chains: [
        {
          rootBlockerSessionId: '101',
          blockerUser: 'migrator',
          blockerQuery: 'ALTER TABLE orders ADD COLUMN x int',
          directBlockedIds: ['202'],
          allBlockedIds: ['202'],
          blockedCount: 1,
          maxWaitSeconds: 12,
        },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('filters sessions by All, Active, Blocking, and Idle in transaction with live counts', async () => {
    render(<ServerInsightsModal open embedded initialTab="sessions" lockedConnectionId="pg1" />);

    await waitFor(() => {
      expect(screen.getByTestId('server-insights-session-filter-all')).toBeTruthy();
    });

    expect(screen.getByTestId('server-insights-session-filter-all').textContent).toContain('3');
    expect(screen.getByTestId('server-insights-session-filter-active').textContent).toContain('1');
    expect(screen.getByTestId('server-insights-session-filter-blocking').textContent).toContain('2');
    expect(screen.getByTestId('server-insights-session-filter-idle-tx').textContent).toContain('2');

    fireEvent.click(screen.getByTestId('server-insights-session-filter-idle-tx'));
    expect(screen.queryByText('migrator')).toBeNull();
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.getByText('worker')).toBeTruthy();

    fireEvent.click(screen.getByTestId('server-insights-session-filter-blocking'));
    expect(screen.getByText('migrator')).toBeTruthy();
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.queryByText('worker')).toBeNull();
  });

  it('auto-refreshes on interval and pauses while a Cancel/Kill confirmation dialog is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    render(<ServerInsightsModal open embedded initialTab="sessions" lockedConnectionId="pg1" />);

    await waitFor(() => {
      expect(schemaApi.fetchDbaUtility).toHaveBeenCalledTimes(1);
    });

    fireEvent.change(screen.getByTestId('server-insights-auto-refresh'), {
      target: { value: '5000' },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_100);
    });
    expect(schemaApi.fetchDbaUtility).toHaveBeenCalledTimes(2);

    // Open Kill Session confirmation dialog -> auto-refresh must pause
    fireEvent.click(screen.getByTestId('server-insights-blocker-kill-101'));
    expect(screen.getByTestId('server-insights-confirm-action')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(schemaApi.fetchDbaUtility).toHaveBeenCalledTimes(2);
  });

  it('ignores a stale slow response that resolves after switching tabs', async () => {
    let resolveSlowSessions: ((value: schemaApi.DbaUtilityResponse) => void) | null = null;
    vi.mocked(schemaApi.fetchDbaUtility).mockImplementation((_ref, opts) => {
      if (opts.kind === 'sessions') {
        return new Promise<schemaApi.DbaUtilityResponse>((resolve) => {
          resolveSlowSessions = resolve;
        });
      }
      return Promise.resolve({
        kind: 'pool',
        dialect: 'postgres',
        schema: 'public',
        mode: 'native',
        pool: {
          maxConnections: 100,
          currentConnections: 42,
          activeConnections: 10,
          availableConnections: 58,
          waitCount: 0,
          details: [],
        },
      });
    });

    render(<ServerInsightsModal open embedded initialTab="sessions" lockedConnectionId="pg1" />);

    await waitFor(() => {
      expect(resolveSlowSessions).not.toBeNull();
    });

    // Switch to Connection Pool tab before the slow sessions response arrives.
    fireEvent.click(screen.getByTestId('server-insights-tab-pool'));

    await waitFor(() => {
      expect(screen.getByText('42')).toBeTruthy();
    });

    // Now resolve the stale sessions request; pool view must remain intact.
    await act(async () => {
      resolveSlowSessions?.({
        kind: 'sessions',
        dialect: 'postgres',
        schema: 'public',
        mode: 'native',
        sessions: [
          {
            sessionId: '999',
            userName: 'stale_user',
            clientHost: null,
            databaseName: 'app',
            state: 'active',
            waitEvent: null,
            queryText: 'SELECT 1',
            connectedAt: null,
            applicationName: null,
          },
        ],
      });
    });

    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.queryByText('stale_user')).toBeNull();
  });

  it('P2: System Info lists engine figures under their own names (MySQL buffer pool is not "RAM total")', async () => {
    vi.mocked(schemaApi.fetchDbaUtility).mockResolvedValue({
      kind: 'system',
      dialect: 'mysql',
      schema: 'demo_a',
      mode: 'native',
      system: {
        cpuCount: null,
        cpuUsagePercent: null,
        memoryTotalBytes: null,
        memoryUsedBytes: null,
        memoryAvailableBytes: null,
        storageTotalBytes: null,
        storageUsedBytes: 49152,
        storageAvailableBytes: null,
        uptimeSeconds: 100,
        serverVersion: '8.4.13',
        details: [
          { key: 'innodb_buffer_pool_bytes', value: '134217728' },
          { key: 'innodb_buffer_pool_instances', value: '1' },
        ],
      },
    });
    render(<ServerInsightsModal open embedded initialTab="system" lockedConnectionId="my1" />);
    const details = await screen.findByTestId('server-insights-system-details');
    expect(details.textContent).toContain('innodb_buffer_pool_bytes');
    expect(details.textContent).toContain('128 MB');
    expect(details.textContent).toContain('innodb_buffer_pool_instances');
  });

  it('P2: labels Oracle\'s segment shrink "Shrink", not "Vacuum"', async () => {
    vi.mocked(schemaApi.fetchTableHealth).mockResolvedValue({
      support: { supported: true, canAnalyze: true, canVacuum: true, canOptimize: false, canInspectHealth: true, hint: '' },
      tables: [
        { schemaName: 'FOXUSER', tableName: 'ORDERS', liveRows: 10, deadRows: null, deadRatioPct: null, bloatBytes: null, staleStats: false, lastAnalyzed: null, lastVacuumed: null },
      ],
    } as unknown as Awaited<ReturnType<typeof schemaApi.fetchTableHealth>>);
    render(<ServerInsightsModal open embedded initialTab="health" lockedConnectionId="ora1" />);
    const btn = await screen.findByTestId('server-insights-health-vacuum-ORDERS');
    expect(btn.textContent).toBe('Shrink');
  });
});

