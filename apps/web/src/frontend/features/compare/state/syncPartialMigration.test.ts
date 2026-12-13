/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A Skip-failures run that applies part of the plan ends with
 * `done { success: false, rolledBack: false, partial: true }`. The target
 * changed, so the comparison must refresh — it did not, because the run only
 * counted as "ran" on full success, and the diff list kept showing objects
 * that were already applied.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MigrationEvent } from '@foxschema/ui-shared';

const executeMigration = vi.fn();
vi.mock('@/shared/api/schemaApi', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, executeMigration: (...args: unknown[]) => executeMigration(...args) };
});

import { useSyncStore } from './useSyncStore';

const step = { objectName: 'ORDERS', objectType: 'TABLE', action: 'ALTER', statements: ['ALTER TABLE orders ADD x INT'] };
const bad = { objectName: 'V_BAD', objectType: 'VIEW', action: 'CREATE', statements: ['CREATE VIEW v_bad AS SELECT nope'] };

function serverSays(...events: MigrationEvent[]) {
  executeMigration.mockImplementation(async (_ref: unknown, _plan: unknown, onEvent: (e: MigrationEvent) => void) => {
    for (const e of events) onEvent(e);
  });
}

const partialRun: MigrationEvent[] = [
  { type: 'object', objectName: 'ORDERS', objectType: 'TABLE', action: 'ALTER', status: 'SUCCESS' } as MigrationEvent,
  { type: 'object', objectName: 'V_BAD', objectType: 'VIEW', action: 'CREATE', status: 'FAILED', error: 'no column nope' } as MigrationEvent,
  { type: 'done', success: false, rolledBack: false, partial: true },
];

const runSchemaComparison = vi.fn(async () => undefined);

beforeEach(() => {
  executeMigration.mockReset();
  runSchemaComparison.mockClear();
  useSyncStore.setState({
    continueOnError: true,
    compareResult: { tableDiffs: [] } as never,
    committedMigration: null,
    currentMigrationPlan: () => [step, bad] as never,
    runSchemaComparison,
  } as never);
});

describe('a partial (Skip failures) migration (agent X follow-up 2)', () => {
  it('refreshes the comparison after Execute, and records the run as partial, not failed or rolled back', async () => {
    serverSays(...partialRun);
    await useSyncStore.getState().applyMigration();
    expect(runSchemaComparison).toHaveBeenCalledTimes(1);
    const s = useSyncStore.getState();
    expect(s.migrationPartial).toBe(true);
    expect(s.migrationRolledBack).toBe(false);
    expect(s.migrationExecuted).toBe(true);
  });

  it('refreshes after a committed file runs partly, and still reports that it did not fully apply', async () => {
    serverSays(...partialRun);
    const ok = await useSyncStore.getState().runCommittedMigration({ repoId: 'r', branch: 'main', commit: 'c', path: 'm.json' } as never, [step, bad] as never);
    expect(ok).toBe(false);
    expect(runSchemaComparison).toHaveBeenCalledTimes(1);
  });

  it('does not refresh after a run that was rolled back', async () => {
    serverSays({ type: 'done', success: false, rolledBack: true, error: 'boom' });
    await useSyncStore.getState().applyMigration();
    expect(runSchemaComparison).not.toHaveBeenCalled();
    expect(useSyncStore.getState().migrationPartial).toBe(false);
  });
});
