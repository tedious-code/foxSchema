/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Compare data's default direction, and the Ops choice surviving a refresh.
 *
 * Grids arrive in saved-connection order, newest first, and the first grid
 * used to be the Source: create a source connection, then a target, and Data
 * migrate offered to copy the target over the source. Compare Schema's own
 * Source / Target say which way round the user means, so they decide now.
 *
 * Apply refreshes the destination, which unmounts the migrate bar while it
 * runs. The Ops checkboxes lived in the bar, so they came back as their
 * defaults — on Db2 a Delete the user had unticked was ticked again.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CredentialRun } from '@/features/sql-editor/state/useSqlEditorStore';

const syncState = vi.hoisted(() => ({
  connections: [
    { id: 'target', name: 'Target', dialect: 'postgres', schema: 'public' },
    { id: 'origin', name: 'Origin', dialect: 'postgres', schema: 'public' },
  ],
  selectedSourceConnectionId: null as string | null,
  selectedTargetConnectionId: null as string | null,
}));

type Ops = { insert: boolean; update: boolean; delete: boolean };
const migrateCapture = vi.hoisted(() => ({
  latest: null as null | {
    source: { connectionId: string };
    dest: { connectionId: string };
    opsEnabled?: Ops;
    onOpsEnabledChange?: (ops: Ops) => void;
  },
}));

vi.mock('@/shared/api/sqlApi', () => ({ executeSql: vi.fn() }));

vi.mock('@/features/compare', () => ({
  useSyncStore: (selector: (state: typeof syncState) => unknown) => selector(syncState),
}));

vi.mock('./DataMigrateBar', () => ({
  DataMigrateBar: (props: NonNullable<typeof migrateCapture.latest>) => {
    migrateCapture.latest = props;
    return null;
  },
}));

import { ResultsPanel } from './ResultsPanel';

const result = (value: string) => ({
  ok: true as const,
  columns: ['id', 'value'],
  rows: [[1, value]],
  rowCount: 1,
  truncated: false,
  durationMs: 7,
});

/** Newest connection first, as the saved-connection list orders them. */
const runs = (): CredentialRun[] => [
  { connectionId: 'target', name: 'Target', dialect: 'postgres', status: 'done', results: [result('t')] },
  { connectionId: 'origin', name: 'Origin', dialect: 'postgres', status: 'done', results: [result('o')] },
];

const panel = (r: CredentialRun[]) => (
  <ResultsPanel runs={r} statements={['SELECT id, value FROM items']} layout="sideBySide" />
);

describe('Compare data default direction', () => {
  beforeEach(() => {
    migrateCapture.latest = null;
    syncState.selectedSourceConnectionId = null;
    syncState.selectedTargetConnectionId = null;
  });

  it("follows Compare Schema's Source and Target, not the grid order", async () => {
    syncState.selectedSourceConnectionId = 'origin';
    syncState.selectedTargetConnectionId = 'target';
    render(panel(runs()));
    fireEvent.click(screen.getByTestId('sql-result-compare-toggle-0'));

    await waitFor(() => expect(migrateCapture.latest).not.toBeNull());
    expect(migrateCapture.latest!.source.connectionId).toBe('origin');
    expect(migrateCapture.latest!.dest.connectionId).toBe('target');
    expect(
      (screen.getByTestId('sql-result-compare-baseline-0') as HTMLSelectElement).value
    ).toBe('origin');
  });

  it('keeps the Ops choice when Apply refreshes the destination', async () => {
    const view = render(panel(runs()));
    fireEvent.click(screen.getByTestId('sql-result-compare-toggle-0'));
    await waitFor(() => expect(migrateCapture.latest).not.toBeNull());

    // Starts with Delete off.
    expect(migrateCapture.latest!.opsEnabled).toEqual({ insert: true, update: true, delete: false });

    // The user turns Edit off, then Apply refreshes the destination grid.
    migrateCapture.latest!.onOpsEnabledChange!({ insert: true, update: false, delete: false });
    const refreshing = runs().map((r) =>
      r.connectionId === 'target' ? { ...r, status: 'running' as const, results: undefined } : r
    );
    view.rerender(panel(refreshing));
    migrateCapture.latest = null;
    view.rerender(panel(runs()));

    await waitFor(() => expect(migrateCapture.latest).not.toBeNull());
    expect(migrateCapture.latest!.opsEnabled).toEqual({ insert: true, update: false, delete: false });
  });
});

describe('Compare data source picker', () => {
  it('lists each connection once when a connection has two grids', () => {
    // The store keeps one run per connection, but the picker must still hold
    // when two grids share one (it keys and selects options by connection id).
    const twice: CredentialRun[] = [
      ...runs(),
      { connectionId: 'target', name: 'Target', dialect: 'postgres', status: 'done', results: [result('t2')] },
    ];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(panel(twice));
    errors.mockRestore();
    fireEvent.click(screen.getByTestId('sql-result-compare-toggle-0'));
    const picker = screen.getByTestId('sql-result-compare-baseline-0') as HTMLSelectElement;
    const ids = Array.from(picker.options).map((o) => o.value);
    expect(ids).toEqual(['target', 'origin']);
  });
});
