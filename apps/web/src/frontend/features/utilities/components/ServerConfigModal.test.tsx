/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ServerConfigModal } from './ServerConfigModal';
import * as serverConfigApi from '../api/serverConfigApi';
import * as clipboard from '@/shared/utils/clipboard';

const mockConnections = [
  { id: 'sq-a', name: 'Demo SQLite A', dialect: 'sqlite', database: '/tmp/a.db' },
  { id: 'sq-b', name: 'Demo SQLite B', dialect: 'sqlite', database: '/tmp/b.db' },
  { id: 'pg-prod', name: 'Prod Postgres', dialect: 'postgres', schema: 'public', hasPassword: true },
];

vi.mock('@/features/compare', () => ({
  useSyncStore: (sel: (s: { connections: typeof mockConnections }) => unknown) =>
    sel({ connections: mockConnections }),
}));

vi.mock('@/features/sql-editor/state', () => ({
  useSqlEditorStore: (sel: (s: {
    ensureConnectionSelected: (id: string) => void;
    submitSessionPassword: (pw: string) => void;
    sessionPasswords: Record<string, string>;
  }) => unknown) =>
    sel({
      ensureConnectionSelected: vi.fn(),
      submitSessionPassword: vi.fn(),
      sessionPasswords: {},
    }),
}));

vi.mock('../api/serverConfigApi', async () => {
  const actual = await vi.importActual<typeof serverConfigApi>('../api/serverConfigApi');
  return {
    ...actual,
    fetchServerConfig: vi.fn(),
  };
});

vi.mock('@/shared/utils/clipboard', () => ({
  writeClipboard: vi.fn().mockResolvedValue(true),
}));

describe('ServerConfigModal', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(clipboard.writeClipboard).mockResolvedValue(true);
    localStorage.clear();
  });

  it('loads parameters in Inspect mode, renders [REDACTED] and Pending restart badges, and filters by category, search, and non-default', async () => {
    vi.mocked(serverConfigApi.fetchServerConfig).mockResolvedValue({
      dialect: 'postgres',
      supported: true,
      available: true,
      parameters: [
        {
          name: 'shared_buffers',
          value: '262144',
          defaultValue: '16384',
          unit: '8kB',
          category: 'Memory',
          source: 'configuration file',
          description: 'Sets the number of shared memory buffers used by the server.',
          nonDefault: true,
          pendingRestart: true,
          redacted: false,
        },
        {
          name: 'work_mem',
          value: '4096',
          defaultValue: '4096',
          unit: 'kB',
          category: 'Memory',
          source: 'default',
          description: null,
          nonDefault: false,
          pendingRestart: false,
          redacted: false,
        },
        {
          name: 'ssl_key_file',
          value: '[REDACTED]',
          defaultValue: '[REDACTED]',
          unit: null,
          category: 'Security & TLS',
          source: 'configuration file',
          description: null,
          nonDefault: true,
          pendingRestart: false,
          redacted: true,
        },
      ],
    });

    render(<ServerConfigModal open embedded lockedConnectionId="pg-prod" />);

    await waitFor(() => {
      expect(screen.getByTestId('server-config-inspect-kpis')).toBeTruthy();
    });

    expect(screen.getByTestId('server-config-row-shared-buffers')).toBeTruthy();
    expect(screen.getByTestId('server-config-restart-shared-buffers')).toBeTruthy();
    expect(screen.getByTestId('server-config-redacted-ssl-key-file')).toBeTruthy();

    // Filter by Non-default only hides work_mem
    fireEvent.click(screen.getByTestId('server-config-non-default-toggle'));
    expect(screen.queryByTestId('server-config-row-work-mem')).toBeNull();
    expect(screen.getByTestId('server-config-row-shared-buffers')).toBeTruthy();

    // Filter by Security & TLS category
    fireEvent.click(screen.getByTestId('server-config-cat-security-tls'));
    expect(screen.queryByTestId('server-config-row-shared-buffers')).toBeNull();
    expect(screen.getByTestId('server-config-row-ssl-key-file')).toBeTruthy();

    // Reset category & search
    fireEvent.click(screen.getByTestId('server-config-cat-all'));
    fireEvent.change(screen.getByTestId('server-config-search-input'), {
      target: { value: 'shared' },
    });
    expect(screen.getByTestId('server-config-row-shared-buffers')).toBeTruthy();
    expect(screen.queryByTestId('server-config-row-ssl-key-file')).toBeNull();
  });

  it('switches to Compare Environments mode, diffs A vs B, supports Swap, and copies Markdown', async () => {
    vi.mocked(serverConfigApi.fetchServerConfig).mockImplementation(async (ref) => {
      if (ref.connectionId === 'sq-a') {
        return {
          dialect: 'sqlite',
          supported: true,
          available: true,
          parameters: [
            {
              name: 'journal_mode',
              value: 'wal',
              defaultValue: null,
              unit: null,
              category: 'WAL & Replication',
              source: 'pragma',
              description: null,
              nonDefault: false,
              pendingRestart: false,
              redacted: false,
            },
            {
              name: 'page_size',
              value: '4096',
              defaultValue: null,
              unit: 'B',
              category: 'Memory',
              source: 'pragma',
              description: null,
              nonDefault: false,
              pendingRestart: false,
              redacted: false,
            },
          ],
        };
      }
      return {
        dialect: 'sqlite',
        supported: true,
        available: true,
        parameters: [
          {
            name: 'journal_mode',
            value: 'delete',
            defaultValue: null,
            unit: null,
            category: 'WAL & Replication',
            source: 'pragma',
            description: null,
            nonDefault: false,
            pendingRestart: false,
            redacted: false,
          },
          {
            name: 'page_size',
            value: '4096',
            defaultValue: null,
            unit: 'B',
            category: 'Memory',
            source: 'pragma',
            description: null,
            nonDefault: false,
            pendingRestart: false,
            redacted: false,
          },
        ],
      };
    });

    render(<ServerConfigModal open embedded lockedConnectionId="sq-a" />);

    await waitFor(() => {
      expect(screen.getByTestId('server-config-inspect-kpis')).toBeTruthy();
    });

    // Switch to Compare Environments
    fireEvent.click(screen.getByTestId('server-config-mode-compare'));

    await waitFor(() => {
      expect(screen.getByTestId('server-config-compare-kpis')).toBeTruthy();
    });

    // Default diff filter is 'different': journal_mode is shown, identical page_size is hidden
    expect(screen.getByTestId('server-config-diff-row-journal-mode')).toBeTruthy();
    expect(screen.queryByTestId('server-config-diff-row-page-size')).toBeNull();

    // Switch diff filter to All -> page_size appears
    fireEvent.click(screen.getByTestId('server-config-diff-filter-all'));
    expect(screen.getByTestId('server-config-diff-row-page-size')).toBeTruthy();

    // Copy Markdown
    fireEvent.click(screen.getByTestId('server-config-copy-md-btn'));
    await waitFor(() => {
      expect(clipboard.writeClipboard).toHaveBeenCalledWith(
        expect.stringContaining('# Server Configuration Drift Report'),
      );
    });

    // Swap environments A <-> B
    const selectA = screen.getByTestId('server-config-conn-a-select') as HTMLSelectElement;
    const selectB = screen.getByTestId('server-config-conn-b-select') as HTMLSelectElement;
    expect(selectA.value).toBe('sq-a');
    expect(selectB.value).toBe('sq-b');

    fireEvent.click(screen.getByTestId('server-config-swap-btn'));
    await waitFor(() => {
      expect(selectA.value).toBe('sq-b');
      expect(selectB.value).toBe('sq-a');
    });
  });

  it('ignores stale out-of-order responses via monotonic requestSeqRef', async () => {
    let resolveFirst!: (val: serverConfigApi.ServerConfigResponse) => void;
    const firstPromise = new Promise<serverConfigApi.ServerConfigResponse>((resolve) => {
      resolveFirst = resolve;
    });

    vi.mocked(serverConfigApi.fetchServerConfig)
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({
        dialect: 'sqlite',
        supported: true,
        available: true,
        parameters: [
          {
            name: 'fresh_param',
            value: '1',
            defaultValue: null,
            unit: null,
            category: 'Other',
            source: 'pragma',
            description: null,
            nonDefault: false,
            pendingRestart: false,
            redacted: false,
          },
        ],
      });

    render(<ServerConfigModal open />);
    fireEvent.change(screen.getByTestId('server-config-connection-select'), {
      target: { value: 'sq-b' },
    });

    await waitFor(() => {
      expect(screen.getByTestId('server-config-row-fresh-param')).toBeTruthy();
    });

    resolveFirst({
      dialect: 'sqlite',
      supported: true,
      available: true,
      parameters: [
        {
          name: 'stale_param',
          value: '0',
          defaultValue: null,
          unit: null,
          category: 'Other',
          source: 'pragma',
          description: null,
          nonDefault: false,
          pendingRestart: false,
          redacted: false,
        },
      ],
    });

    await waitFor(() => {
      expect(screen.getByTestId('server-config-row-fresh-param')).toBeTruthy();
      expect(screen.queryByTestId('server-config-row-stale-param')).toBeNull();
    });
  });

  it('preserves compare data when lockedConnectionId changes and disables Swap when A === B', async () => {
    vi.mocked(serverConfigApi.fetchServerConfig).mockResolvedValue({
      dialect: 'sqlite',
      supported: true,
      available: true,
      parameters: [
        {
          name: 'journal_mode',
          value: 'wal',
          defaultValue: null,
          unit: null,
          category: 'WAL & Replication',
          source: 'pragma',
          description: null,
          nonDefault: false,
          pendingRestart: false,
          redacted: false,
        },
      ],
    });

    const { rerender } = render(<ServerConfigModal open embedded lockedConnectionId="sq-a" />);
    await waitFor(() => {
      expect(screen.getByTestId('server-config-inspect-kpis')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('server-config-mode-compare'));
    await waitFor(() => {
      expect(screen.getByTestId('server-config-compare-kpis')).toBeTruthy();
    });

    const callsBeforeRerender = vi.mocked(serverConfigApi.fetchServerConfig).mock.calls.length;
    rerender(<ServerConfigModal open embedded lockedConnectionId="sq-b" />);
    // Compare data stays visible and no redundant refetch happens on lockedConnectionId change
    expect(screen.getByTestId('server-config-compare-kpis')).toBeTruthy();
    expect(vi.mocked(serverConfigApi.fetchServerConfig).mock.calls.length).toBe(callsBeforeRerender);

    // Selecting the same connection for B disables Swap
    fireEvent.change(screen.getByTestId('server-config-conn-b-select'), {
      target: { value: 'sq-a' },
    });
    const swapBtn = screen.getByTestId('server-config-swap-btn') as HTMLButtonElement;
    expect(swapBtn.disabled).toBe(true);
  });
});
