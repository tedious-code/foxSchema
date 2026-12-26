/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DbaHealthScorecardModal } from './DbaHealthScorecardModal';
import * as schemaApi from '@/shared/api/schemaApi';
import * as clipboard from '@/shared/utils/clipboard';

const mockConnections = [
  { id: 'pg1', name: 'Prod Postgres', dialect: 'postgres', schema: 'public', hasPassword: true },
  { id: 'sq1', name: 'Local SQLite', dialect: 'sqlite', database: '/tmp/demo.db' },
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
    fetchEarlyWarnings: vi.fn(),
    fetchSessionLocks: vi.fn(),
    fetchTableHealth: vi.fn(),
    loadSchema: vi.fn(),
    fetchIndexFragmentationBatch: vi.fn(),
  };
});

vi.mock('@/shared/utils/clipboard', () => ({
  writeClipboard: vi.fn().mockResolvedValue(true),
}));

describe('DbaHealthScorecardModal', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(clipboard.writeClipboard).mockResolvedValue(true);
    localStorage.clear();
    const skipped = { status: 'skipped', reason: 'Not on this engine.' } as const;
    vi.mocked(schemaApi.fetchEarlyWarnings).mockResolvedValue({
      'id-capacity': skipped,
      'transaction-wraparound': skipped,
      'recent-backup': skipped,
      'invalid-objects': skipped,
      'missing-primary-key': skipped,
    });
  });

  it('fans out read-only probes, renders the score ring, and supports Copy Markdown', async () => {
    vi.mocked(schemaApi.fetchDbaUtility).mockImplementation(async (_ref, opts) => {
      if (opts.kind === 'pool') {
        return {
          kind: 'pool',
          dialect: 'postgres',
          schema: 'public',
          mode: 'native',
          pool: {
            maxConnections: 100,
            currentConnections: 88,
            activeConnections: 40,
            availableConnections: 12,
            waitCount: 2,
            details: [],
          },
        };
      }
      if (opts.kind === 'sessions') {
        return {
          kind: 'sessions',
          dialect: 'postgres',
          schema: 'public',
          mode: 'native',
          sessions: [
            {
              sessionId: '501',
              userName: 'api',
              clientHost: null,
              databaseName: 'prod',
              state: 'idle in transaction',
              waitEvent: null,
              queryText: 'BEGIN',
              connectedAt: null,
              applicationName: 'web',
            },
          ],
        };
      }
      if (opts.kind === 'system') {
        return {
          kind: 'system',
          dialect: 'postgres',
          schema: 'public',
          mode: 'native',
          system: {
            cpuCount: 8,
            cpuUsagePercent: 25,
            memoryTotalBytes: null,
            memoryUsedBytes: null,
            memoryAvailableBytes: null,
            storageTotalBytes: null,
            storageUsedBytes: null,
            storageAvailableBytes: null,
            uptimeSeconds: 86400,
            serverVersion: 'PostgreSQL 16.4',
            details: [],
          },
        };
      }
      return { kind: 'sizes', dialect: 'postgres', schema: 'public', mode: 'native', sizes: [] };
    });

    vi.mocked(schemaApi.fetchSessionLocks).mockResolvedValue({
      support: { supported: true, canCancelQuery: true, canTerminateSession: true, hint: '' },
      locks: [],
      chains: [],
    });

    vi.mocked(schemaApi.fetchTableHealth).mockResolvedValue({
      support: {
        supported: true,
        canAnalyze: true,
        canVacuum: true,
        canOptimize: false,
        canInspectHealth: true,
        hint: '',
      },
      tables: [],
    });

    vi.mocked(schemaApi.loadSchema).mockResolvedValue({ tables: [] });

    render(<DbaHealthScorecardModal open embedded lockedConnectionId="pg1" />);

    fireEvent.click(screen.getByTestId('dba-scorecard-run'));

    await waitFor(() => {
      expect(screen.getByTestId('dba-scorecard-score-ring')).toBeTruthy();
    });

    // Pool critical (-25) + 1 idle-in-tx warning (-5) = 70
    expect(screen.getByTestId('dba-scorecard-score-ring').textContent).toContain('70');
    expect(screen.getByTestId('dba-scorecard-export-md')).toBeTruthy();
    expect(screen.getByTestId('dba-scorecard-export-json')).toBeTruthy();
    expect(screen.getByTestId('dba-scorecard-export-html')).toBeTruthy();

    fireEvent.click(screen.getByTestId('dba-scorecard-copy-md'));
    await waitFor(() => {
      expect(clipboard.writeClipboard).toHaveBeenCalledTimes(1);
    });
    const copiedText = vi.mocked(clipboard.writeClipboard).mock.calls[0]![0];
    expect(copiedText).toContain('DBA Health Scorecard — Prod Postgres');
    expect(copiedText).toContain('70 / 100');
  });

  it('shows an early warning opened, with what to do about it', async () => {
    const answer = await schemaApi.fetchEarlyWarnings({ connectionId: 'sq1' });
    vi.mocked(schemaApi.fetchEarlyWarnings).mockResolvedValue({
      ...answer,
      'missing-primary-key': { status: 'ok', rows: [{ schemaName: 'main', tableName: 'audit_log' }], truncated: false },
    });

    render(<DbaHealthScorecardModal open embedded lockedConnectionId="sq1" />);
    fireEvent.click(screen.getByTestId('dba-scorecard-run'));

    const row = await screen.findByTestId('dba-scorecard-check-missing-primary-key');
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('main.audit_log')).toBeTruthy();
    expect(screen.getByText(/Add a primary key/)).toBeTruthy();
  });

  it('degrades gracefully with Skipped checks on SQLite without failing', async () => {
    render(<DbaHealthScorecardModal open embedded lockedConnectionId="sq1" />);
    fireEvent.click(screen.getByTestId('dba-scorecard-run'));

    await waitFor(() => {
      expect(screen.getByTestId('dba-scorecard-score-ring')).toBeTruthy();
    });

    // P2: five skipped checks are not a perfect score.
    expect(screen.getByTestId('dba-scorecard-score-ring').textContent).toContain('not scored');
    expect(screen.getByTestId('dba-scorecard-score-ring').textContent).not.toContain('100');
    expect(screen.getByTestId('dba-scorecard-score-basis').textContent).toMatch(/Not scored: all 10 checks were skipped/);
    expect(screen.getByText(/Skipped: 10/)).toBeTruthy();
    // Non-expandable checks (no details/recommendation) render as static <div>, not <button>.
    expect(screen.getByTestId('dba-scorecard-check-connection-pool').tagName).toBe('DIV');
  });

  it('resets running state on close so reopening leaves Run Health Audit enabled', async () => {
    let resolvePool: ((v: schemaApi.DbaUtilityResponse) => void) | null = null;
    vi.mocked(schemaApi.fetchDbaUtility).mockImplementation((_ref, opts) => {
      if (opts.kind === 'pool') {
        return new Promise<schemaApi.DbaUtilityResponse>((resolve) => {
          resolvePool = resolve;
        });
      }
      return Promise.resolve({ kind: opts.kind, dialect: 'postgres', schema: 'public', mode: 'native' });
    });
    vi.mocked(schemaApi.fetchSessionLocks).mockResolvedValue({
      support: { supported: true, canCancelQuery: true, canTerminateSession: true, hint: '' },
      locks: [],
      chains: [],
    });
    vi.mocked(schemaApi.fetchTableHealth).mockResolvedValue({
      support: { supported: true, canAnalyze: true, canVacuum: true, canOptimize: false, canInspectHealth: true, hint: '' },
      tables: [],
    });
    vi.mocked(schemaApi.loadSchema).mockResolvedValue({ tables: [] });

    const { rerender } = render(<DbaHealthScorecardModal open lockedConnectionId="pg1" />);
    fireEvent.click(screen.getByTestId('dba-scorecard-run'));

    await waitFor(() => {
      expect(resolvePool).not.toBeNull();
      expect((screen.getByTestId('dba-scorecard-run') as HTMLButtonElement).disabled).toBe(true);
    });

    // Close modal while audit is still in flight, then reopen.
    rerender(<DbaHealthScorecardModal open={false} lockedConnectionId="pg1" />);
    rerender(<DbaHealthScorecardModal open lockedConnectionId="pg1" />);

    expect((screen.getByTestId('dba-scorecard-run') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('dba-scorecard-score-ring')).toBeNull();

    // Resolving the aborted audit must not overwrite the reopened modal.
    await act(async () => {
      resolvePool?.({
        kind: 'pool',
        dialect: 'postgres',
        schema: 'public',
        mode: 'native',
        pool: {
          maxConnections: 100,
          currentConnections: 95,
          activeConnections: 50,
          availableConnections: 5,
          waitCount: 0,
          details: [],
        },
      });
    });

    expect(screen.queryByTestId('dba-scorecard-score-ring')).toBeNull();
  });

  it('aborts connection A audit when switching connections mid-audit via the dropdown', async () => {
    let resolvePoolA: ((v: schemaApi.DbaUtilityResponse) => void) | null = null;
    vi.mocked(schemaApi.fetchDbaUtility).mockImplementation((_ref, opts) => {
      if (opts.kind === 'pool') {
        return new Promise<schemaApi.DbaUtilityResponse>((resolve) => {
          resolvePoolA = resolve;
        });
      }
      return Promise.resolve({ kind: opts.kind, dialect: 'postgres', schema: 'public', mode: 'native' });
    });
    vi.mocked(schemaApi.fetchSessionLocks).mockResolvedValue({
      support: { supported: true, canCancelQuery: true, canTerminateSession: true, hint: '' },
      locks: [],
      chains: [],
    });
    vi.mocked(schemaApi.fetchTableHealth).mockResolvedValue({
      support: { supported: true, canAnalyze: true, canVacuum: true, canOptimize: false, canInspectHealth: true, hint: '' },
      tables: [],
    });
    vi.mocked(schemaApi.loadSchema).mockResolvedValue({ tables: [] });

    render(<DbaHealthScorecardModal open />);
    fireEvent.click(screen.getByTestId('dba-scorecard-run'));

    await waitFor(() => {
      expect(resolvePoolA).not.toBeNull();
      expect((screen.getByTestId('dba-scorecard-run') as HTMLButtonElement).disabled).toBe(true);
    });

    // Switch dropdown to connection B (sq1) while connection A (pg1) is still in flight.
    fireEvent.change(screen.getByTestId('dba-scorecard-connection'), {
      target: { value: 'sq1' },
    });

    expect((screen.getByTestId('dba-scorecard-run') as HTMLButtonElement).disabled).toBe(false);

    // Resolving connection A's stale probe must NOT render a report for connection A over B.
    await act(async () => {
      resolvePoolA?.({
        kind: 'pool',
        dialect: 'postgres',
        schema: 'public',
        mode: 'native',
        pool: {
          maxConnections: 100,
          currentConnections: 95,
          activeConnections: 50,
          availableConnections: 5,
          waitCount: 0,
          details: [],
        },
      });
    });

    expect(screen.queryByTestId('dba-scorecard-score-ring')).toBeNull();
    expect(screen.getByText(/Ready to audit Local SQLite/)).toBeTruthy();
  });
});
