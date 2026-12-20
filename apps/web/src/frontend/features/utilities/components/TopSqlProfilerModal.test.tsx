/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TopSqlProfilerModal } from './TopSqlProfilerModal';
import * as topSqlApi from '../api/topSqlApi';
import * as clipboard from '@/shared/utils/clipboard';

const mockConnections = [
  { id: 'pg1', name: 'Prod Postgres', dialect: 'postgres', schema: 'public', hasPassword: true },
  { id: 'sq1', name: 'Local SQLite', dialect: 'sqlite', database: '/tmp/demo.db' },
];

const mockSetSql = vi.fn();
const mockEnsureConnectionSelected = vi.fn().mockResolvedValue(undefined);
const mockOpenSqlInNewTab = vi.fn();
const mockSetActiveView = vi.fn();

vi.mock('@/features/compare', () => ({
  useSyncStore: (sel: (s: { connections: typeof mockConnections }) => unknown) =>
    sel({ connections: mockConnections }),
}));

vi.mock('@/features/sql-editor/state', () => ({
  useSqlEditorStore: (sel: (s: {
    ensureConnectionSelected: typeof mockEnsureConnectionSelected;
    submitSessionPassword: (pw: string) => void;
    sessionPasswords: Record<string, string>;
    setSql: typeof mockSetSql;
    openSqlInNewTab: typeof mockOpenSqlInNewTab;
    unlockConnection: (id: string, pw: string) => void;
  }) => unknown) =>
    sel({
      ensureConnectionSelected: mockEnsureConnectionSelected,
      submitSessionPassword: vi.fn(),
      sessionPasswords: {},
      setSql: mockSetSql,
      openSqlInNewTab: mockOpenSqlInNewTab,
      unlockConnection: vi.fn(),
    }),
}));

vi.mock('@/platform/uiStore', () => ({
  useUiStore: (sel: (s: { setActiveView: typeof mockSetActiveView }) => unknown) =>
    sel({ setActiveView: mockSetActiveView }),
}));

vi.mock('../api/topSqlApi', async () => {
  const actual = await vi.importActual<typeof topSqlApi>('../api/topSqlApi');
  return {
    ...actual,
    fetchTopSql: vi.fn(),
  };
});

vi.mock('@/shared/utils/clipboard', () => ({
  writeClipboard: vi.fn().mockResolvedValue(true),
}));

describe('TopSqlProfilerModal', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockEnsureConnectionSelected.mockResolvedValue(undefined);
    vi.mocked(clipboard.writeClipboard).mockResolvedValue(true);
    localStorage.clear();
  });

  it('loads Top-SQL digests, renders KPIs, filters by search, expands rows, copies SQL, and opens in SQL Editor', async () => {
    vi.mocked(topSqlApi.fetchTopSql).mockResolvedValue({
      dialect: 'postgres',
      supported: true,
      available: true,
      sortBy: 'totalTime',
      limit: 50,
      rows: [
        {
          id: 'q-1',
          query: 'SELECT * FROM orders WHERE customer_id = $1',
          calls: 420,
          totalTimeMs: 3200.5,
          meanTimeMs: 7.62,
          rows: 840,
          sharedBlksRead: 120,
          tempBlksWritten: 4,
        },
        {
          id: 'q-2',
          query: 'UPDATE inventory SET qty = qty - $1 WHERE sku = $2',
          calls: 80,
          totalTimeMs: 640.0,
          meanTimeMs: 8.0,
          rows: 80,
          sharedBlksRead: 32,
          tempBlksWritten: 0,
        },
      ],
    });

    render(<TopSqlProfilerModal open embedded lockedConnectionId="pg1" />);

    await waitFor(() => {
      expect(screen.getByTestId('top-sql-kpi-strip')).toBeTruthy();
    });

    expect(topSqlApi.fetchTopSql).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'pg1', dialect: 'postgres' }),
      expect.objectContaining({ sortBy: 'totalTime', limit: 50 }),
    );

    // P2 wording: read counts are blocks or pages depending on the engine, not "blks".
    expect(screen.getByTestId('top-sql-row-q-2').textContent).toContain('32 reads');
    expect(screen.getByTestId('top-sql-row-q-2').textContent).not.toContain('blks');

    // Search filters digests client-side
    fireEvent.change(screen.getByTestId('top-sql-search-input'), { target: { value: 'inventory' } });
    expect(screen.queryByTestId('top-sql-row-q-1')).toBeNull();
    expect(screen.getByTestId('top-sql-row-q-2')).toBeTruthy();

    // Clear search and expand first row
    fireEvent.click(screen.getByTestId('top-sql-clear-search-btn'));
    fireEvent.click(screen.getByTestId('top-sql-row-q-1'));

    // Copy SQL
    fireEvent.click(screen.getByTestId('top-sql-copy-q-1'));
    await waitFor(() => {
      expect(clipboard.writeClipboard).toHaveBeenCalledWith(
        'SELECT * FROM orders WHERE customer_id = $1',
      );
    });

    // Open in SQL Editor
    fireEvent.click(screen.getByTestId('top-sql-open-editor-q-1'));
    // A new tab on pg1 only; the reader's current tab and its destinations stay.
    expect(mockOpenSqlInNewTab).toHaveBeenCalledWith('SELECT * FROM orders WHERE customer_id = $1', {
      connectionId: 'pg1',
    });
    expect(mockSetSql).not.toHaveBeenCalled();
    expect(mockEnsureConnectionSelected).not.toHaveBeenCalled();
    expect(mockSetActiveView).toHaveBeenCalledWith('sqlEditor');
  });

  it('re-queries when sortBy pill or limit changes', async () => {
    vi.mocked(topSqlApi.fetchTopSql).mockResolvedValue({
      dialect: 'postgres',
      supported: true,
      available: true,
      sortBy: 'totalTime',
      limit: 50,
      rows: [],
    });

    render(<TopSqlProfilerModal open embedded lockedConnectionId="pg1" />);

    await waitFor(() => {
      expect(topSqlApi.fetchTopSql).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId('top-sql-sort-meanTime'));
    await waitFor(() => {
      expect(topSqlApi.fetchTopSql).toHaveBeenLastCalledWith(
        expect.objectContaining({ connectionId: 'pg1' }),
        expect.objectContaining({ sortBy: 'meanTime', limit: 50 }),
      );
    });

    fireEvent.change(screen.getByTestId('top-sql-limit-select'), { target: { value: '25' } });
    await waitFor(() => {
      expect(topSqlApi.fetchTopSql).toHaveBeenLastCalledWith(
        expect.objectContaining({ connectionId: 'pg1' }),
        expect.objectContaining({ sortBy: 'meanTime', limit: 25 }),
      );
    });
  });

  it('shows the exact actionable hint when pg_stat_statements is not installed', async () => {
    vi.mocked(topSqlApi.fetchTopSql).mockResolvedValue({
      dialect: 'postgres',
      supported: true,
      available: false,
      hint: "Enable the pg_stat_statements extension (shared_preload_libraries = 'pg_stat_statements' and CREATE EXTENSION pg_stat_statements) to view historical query digests.",
      sortBy: 'totalTime',
      limit: 50,
      rows: [],
    });

    render(<TopSqlProfilerModal open embedded lockedConnectionId="pg1" />);

    await waitFor(() => {
      expect(screen.getByTestId('top-sql-unavailable-state')).toBeTruthy();
    });
    expect(screen.getByTestId('top-sql-unavailable-state').textContent).toContain(
      'CREATE EXTENSION pg_stat_statements',
    );
  });

  it('ignores stale out-of-order responses via monotonic requestSeqRef', async () => {
    let resolveFirst!: (value: topSqlApi.TopSqlResponse) => void;
    const firstPromise = new Promise<topSqlApi.TopSqlResponse>((resolve) => {
      resolveFirst = resolve;
    });

    vi.mocked(topSqlApi.fetchTopSql)
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({
        dialect: 'postgres',
        supported: true,
        available: true,
        sortBy: 'calls',
        limit: 50,
        rows: [
          {
            id: 'fresh-1',
            query: 'SELECT 1 -- fresh',
            calls: 999,
            totalTimeMs: 12,
            meanTimeMs: 0.01,
            rows: 999,
            sharedBlksRead: 0,
            tempBlksWritten: 0,
          },
        ],
      });

    render(<TopSqlProfilerModal open embedded lockedConnectionId="pg1" />);
    fireEvent.click(screen.getByTestId('top-sql-sort-calls'));

    await waitFor(() => {
      expect(screen.getByTestId('top-sql-row-fresh-1')).toBeTruthy();
    });

    // Resolve the stale first request after the second has already landed
    resolveFirst({
      dialect: 'postgres',
      supported: true,
      available: true,
      sortBy: 'totalTime',
      limit: 50,
      rows: [
        {
          id: 'stale-1',
          query: 'SELECT 1 -- stale',
          calls: 1,
          totalTimeMs: 1,
          meanTimeMs: 1,
          rows: 1,
          sharedBlksRead: 0,
          tempBlksWritten: 0,
        },
      ],
    });

    await waitFor(() => {
      expect(screen.getByTestId('top-sql-row-fresh-1')).toBeTruthy();
      expect(screen.queryByTestId('top-sql-row-stale-1')).toBeNull();
    });
  });
});
