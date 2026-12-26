/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The outcome line under a failed migration. P0-6 (2026-12-07): a Db2 run
 * failed after an in-plan ADMIN_CMD REORG had committed a DROP, a CREATE and
 * an ALTER, and this panel said "All changes were rolled back — the target is
 * unchanged". It must only say that when it is true, and name what stayed.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MigrationProgressPanel } from './MigrationProgressPanel';

let state: Record<string, unknown> = {};

vi.mock('@/features/compare/state/useSyncStore', () => ({
  useSyncStore: (sel: (s: Record<string, unknown>) => unknown) => sel(state),
}));

const base = {
  isMigrating: false,
  migrationProgress: [
    { objectName: 'ORDERS', objectType: 'TABLE', action: 'ALTER', status: 'SUCCESS' },
    { objectName: 'BAD', objectType: 'TABLE', action: 'CREATE', status: 'FAILED', error: 'SQL0204N' },
  ],
  snapshotDdl: null,
  migrationError: 'SQL0204N',
  migrationRolledBack: false,
  migrationCommittedSteps: [],
  clearMigrationProgress: vi.fn(),
  skipObjectAndRetry: vi.fn(),
  setNonDestructive: vi.fn(),
  targetConfig: { option: {}, schema: 'S' },
};

describe('MigrationProgressPanel outcome', () => {
  beforeEach(() => {
    state = { ...base };
  });

  it('says partly applied, and names the committed steps, when the server reports them', () => {
    state = {
      ...base,
      migrationRolledBack: false,
      migrationCommittedSteps: [
        { objectName: 'GONE', objectType: 'TABLE', action: 'DROP' },
        { objectName: 'ORDERS', objectType: 'TABLE', action: 'ALTER' },
      ],
    };
    render(<MigrationProgressPanel />);
    const outcome = screen.getByTestId('migration-outcome');
    expect(outcome.textContent).toMatch(/Partly applied/);
    expect(outcome.textContent).toContain('DROP GONE');
    expect(outcome.textContent).toContain('ALTER ORDERS');
    expect(outcome.textContent).not.toMatch(/rolled back/i);
  });

  it('claims the rollback only when the server confirmed it', () => {
    state = { ...base, migrationRolledBack: true };
    render(<MigrationProgressPanel />);
    expect(screen.getByTestId('migration-outcome').textContent).toMatch(/All changes were rolled back/);
  });

  it('falls back to "could not be confirmed" when nothing is known', () => {
    render(<MigrationProgressPanel />);
    expect(screen.getByTestId('migration-outcome').textContent).toMatch(/Rollback could not be confirmed/);
  });

  it('does not say "left unchanged" in the dependent-view help unless the rollback was confirmed', () => {
    state = {
      ...base,
      migrationError: 'cannot restore dependent view v_orders',
      migrationRolledBack: false,
    };
    render(<MigrationProgressPanel />);
    expect(document.body.textContent).not.toMatch(/left unchanged/);
  });

  it('shows a partial (Skip failures) run as completed with failures, never as a rollback (agent X follow-up 2)', () => {
    state = {
      ...base,
      migrationPartial: true,
      migrationError: 'Migration completed with 1 failure(s)',
    };
    render(<MigrationProgressPanel />);
    expect(screen.getByTestId('migration-partial').textContent).toMatch(/Completed With Failures/);
    expect(screen.queryByTestId('migration-failed')).toBeNull();
    expect(screen.queryByTestId('migration-outcome')).toBeNull();
    expect(screen.getByTestId('migration-summary').textContent).toMatch(/1 object\(s\) deployed and committed/);
    expect(screen.getByTestId('migration-summary').textContent).toMatch(/1 failed and was skipped/);
  });

  it('collapses to its header so it stops covering the blueprint, and expands again (P2, SQL Server walk)', () => {
    render(<MigrationProgressPanel />);
    const toggle = screen.getByTestId('migration-collapse-progress');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId('migration-progress-item')).toHaveLength(2);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('migration-progress-item')).toBeNull();
    expect(screen.queryByTestId('migration-outcome')).toBeNull();
    // the header still says how the run ended
    expect(screen.getByTestId('migration-failed').textContent).toMatch(/Migration Failed/);

    fireEvent.click(toggle);
    expect(screen.getAllByTestId('migration-progress-item')).toHaveLength(2);
    expect(screen.getByTestId('migration-outcome')).toBeTruthy();
  });

  it('labels the dismiss button', () => {
    render(<MigrationProgressPanel />);
    expect(screen.getByTestId('migration-clear-migration-progress').getAttribute('aria-label')).toMatch(/Dismiss/);
  });
});

describe('MigrationProgressPanel when something was left out', () => {
  const ok = { objectName: 'ORDERS', objectType: 'TABLE', action: 'ALTER', status: 'SUCCESS' };
  const done = { ...base, migrationError: null, migrationProgress: [ok] };

  it('names what Skip & retry left out, and does not call it a plain success', () => {
    state = {
      ...done,
      migrationSkipped: [
        { objectName: 'CUSTOMERS', objectType: 'TABLE', action: 'ALTER', reason: 'Skipped by you after it failed.' },
        { objectName: 'V_TIERS', objectType: 'VIEW', action: 'CREATE', reason: 'Not run: it uses CUSTOMERS, which was skipped.' },
      ],
    };
    render(<MigrationProgressPanel />);
    expect(screen.getByTestId('migration-complete').textContent).toMatch(/Completed, 2 Skipped/);
    expect(screen.getByTestId('migration-summary').textContent).toMatch(/1 object\(s\) deployed.*2 not applied/);
    const rows = screen.getAllByTestId('migration-progress-item').map((r) => [r.dataset.object, r.dataset.status]);
    expect(rows).toEqual([['ORDERS', 'SUCCESS'], ['CUSTOMERS', 'SKIPPED'], ['V_TIERS', 'SKIPPED']]);
  });

  it('says nothing was changed when every step was only comments', () => {
    state = { ...done, migrationProgress: [{ ...ok, status: 'SKIPPED', error: 'Nothing ran' }] };
    render(<MigrationProgressPanel />);
    expect(screen.getByTestId('migration-nothing-ran').textContent).toMatch(/Nothing Was Changed/);
    expect(document.body.textContent).not.toMatch(/Migration Complete/);
  });

  it('still says Migration Complete when all of it ran', () => {
    state = done;
    render(<MigrationProgressPanel />);
    expect(screen.getByTestId('migration-complete').textContent).toMatch(/Migration Complete/);
  });
});
