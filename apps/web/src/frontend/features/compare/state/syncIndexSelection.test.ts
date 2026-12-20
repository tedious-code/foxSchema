/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unticking a table removes all of its changes from the script, indexes too.
 *
 * An index change opted in on a table kept that table in the script after the
 * table was unticked: `inScriptTables` kept any table with an index opt-in,
 * `buildIncludedDiffs` deployed it as an index-only ALTER, and unticking never
 * cleared the opt-ins. The reader unticked a table and its index DDL still ran.
 *
 * The one index-only case kept is a table that is UNCHANGED apart from index
 * changes (an index rename): it has no Deploy box of its own (Select all skips
 * UNCHANGED tables), so its index checkboxes are the only way to deploy them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TableDiff } from '@/shared/lib/types';

const regenerated = vi.hoisted(() => ({ calls: [] as Array<{ indexSelection: Record<string, Record<string, boolean>> }> }));
vi.mock('./syncHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./syncHelpers')>();
  return {
    ...actual,
    regenerateSql: (_s: unknown, sel: { indexSelection: Record<string, Record<string, boolean>> }) => {
      regenerated.calls.push(sel);
      return '';
    },
  };
});

import { buildIncludedDiffs, type DeploySelections } from './syncHelpers';
import { useSyncStore } from './useSyncStore';

const table = (tableName: string, status: TableDiff['status']): TableDiff =>
  ({
    tableName,
    status,
    objectType: 'TABLE',
    columnDiffs: status === 'MODIFIED' ? [{ name: 'NOTE', status: 'ADDED', source: { name: 'NOTE', type: 'text', nullable: true } }] : [],
    indexDiffs: [{ name: 'IX_A', status: 'MODIFIED' }],
    foreignKeyDiffs: [],
    triggerDiffs: [],
  }) as unknown as TableDiff;

const sel = (over: Partial<DeploySelections>): DeploySelections => ({
  selection: {},
  memberSelection: {},
  indexSelection: {},
  ...over,
});

describe('buildIncludedDiffs and unticked tables', () => {
  it('leaves out an unticked table, whatever indexes were opted in', () => {
    const out = buildIncludedDiffs(
      [table('ORDERS', 'MODIFIED')],
      sel({ selection: { ORDERS: false }, indexSelection: { ORDERS: { IX_A: true } } })
    );
    expect(out).toEqual([]);
  });

  it('still deploys an opted-in index on a table that is UNCHANGED apart from indexes', () => {
    const [t] = buildIncludedDiffs([table('ITEMS', 'UNCHANGED')], sel({ indexSelection: { ITEMS: { IX_A: true } } }));
    expect(t!.status).toBe('MODIFIED');
    expect(t!.indexDiffs.map((i) => i.name)).toEqual(['IX_A']);
    expect(t!.columnDiffs).toEqual([]);
  });

  it('deploys the opted-in index with a ticked table', () => {
    const [t] = buildIncludedDiffs(
      [table('ORDERS', 'MODIFIED')],
      sel({ selection: { ORDERS: true }, indexSelection: { ORDERS: { IX_A: true } } })
    );
    expect(t!.indexDiffs.map((i) => i.name)).toEqual(['IX_A']);
  });
});

describe('unticking a table clears its index opt-ins', () => {
  beforeEach(() => {
    regenerated.calls = [];
    useSyncStore.setState({
      compareResult: { tables: [table('ORDERS', 'MODIFIED'), table('ITEMS', 'UNCHANGED')] } as never,
      syncSelection: { ORDERS: true },
      indexSelection: { ORDERS: { IX_A: true }, ITEMS: { IX_A: true } },
    } as never);
  });

  it('on the table checkbox', () => {
    useSyncStore.getState().toggleSyncSelection('ORDERS');
    const s = useSyncStore.getState();
    expect(s.syncSelection.ORDERS).toBe(false);
    expect(s.indexSelection.ORDERS).toBeUndefined();
    expect(s.indexSelection.ITEMS).toEqual({ IX_A: true });
    expect(regenerated.calls.at(-1)!.indexSelection.ORDERS).toBeUndefined();
  });

  it('keeps the opt-ins when a table is ticked', () => {
    useSyncStore.setState({ syncSelection: { ORDERS: false } } as never);
    useSyncStore.getState().toggleSyncSelection('ORDERS');
    expect(useSyncStore.getState().indexSelection.ORDERS).toEqual({ IX_A: true });
  });

  it('on Select none, for every table it unticks', () => {
    useSyncStore.getState().setAllSyncSelection(false);
    const s = useSyncStore.getState();
    expect(s.indexSelection.ORDERS).toBeUndefined();
    // Not unticked by Select none: it has no Deploy box.
    expect(s.indexSelection.ITEMS).toEqual({ IX_A: true });
  });
});
