/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A run that ended in an error, in the by-statement (side-by-side) layout.
 *
 * Every statement's pane showed the run error whenever the run's status was
 * `error`, so the grids of the statements that had run were hidden. A 429 from
 * /sql/execute now stops the run and keeps what ran (see
 * useSqlEditorStore.rateLimit.test.ts); those results have to stay visible.
 */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ResultsPanel } from './ResultsPanel';
import type { CredentialRun } from '@/features/sql-editor/state/useSqlEditorStore';

const ok = (value: string) => ({
  ok: true as const,
  columns: ['v'],
  rows: [[value]],
  rowCount: 1,
  truncated: false,
  durationMs: 1,
});
const failed = (error: string) => ({ ok: false as const, error, durationMs: 0 });

const RUN_ERROR = 'Statement 3 was refused by the request limit; 2 statements after it did not run.';
const statements = ['SELECT 1', 'SELECT 2', 'SELECT 3', 'SELECT 4', 'SELECT 5'];
const section = (i: number) => within(screen.getByTestId(`sql-result-stmt-${i}`));

describe('Side-by-side results of a run that ended in an error', () => {
  it('keeps the grids of the statements that ran, and shows the run error once', () => {
    const run: CredentialRun = {
      connectionId: 'c1',
      name: 'Primary',
      dialect: 'postgres',
      status: 'error',
      error: RUN_ERROR,
      results: [
        ok('first-row'),
        ok('second-row'),
        failed('Refused by the request limit (429).'),
        failed('Not run: an earlier statement was refused.'),
        failed('Not run: an earlier statement was refused.'),
      ],
    };
    render(<ResultsPanel runs={[run]} statements={statements} layout="sideBySide" />);

    expect(section(0).getByText('first-row')).toBeTruthy();
    expect(section(1).getByText('second-row')).toBeTruthy();
    expect(section(0).queryByText(RUN_ERROR)).toBeNull();
    // Still said once: beside the statement that failed first.
    expect(screen.getAllByText(RUN_ERROR)).toHaveLength(1);
    expect(section(2).getByText(RUN_ERROR)).toBeTruthy();
  });

  it('shows the run error where a statement has no result', () => {
    const run: CredentialRun = {
      connectionId: 'c1',
      name: 'Primary',
      dialect: 'postgres',
      status: 'error',
      error: 'Connection lost.',
      results: [ok('first-row')],
    };
    render(<ResultsPanel runs={[run]} statements={statements.slice(0, 3)} layout="sideBySide" />);

    expect(section(0).getByText('first-row')).toBeTruthy();
    expect(section(0).queryByText('Connection lost.')).toBeNull();
    expect(section(1).getByText('Connection lost.')).toBeTruthy();
    expect(section(2).getByText('Connection lost.')).toBeTruthy();
  });

  it('still shows a whole-run error in every section when nothing ran', () => {
    const run: CredentialRun = {
      connectionId: 'c1',
      name: 'Primary',
      dialect: 'postgres',
      status: 'error',
      error: 'password authentication failed',
    };
    render(<ResultsPanel runs={[run]} statements={statements.slice(0, 2)} layout="sideBySide" />);

    expect(section(0).getByText('password authentication failed')).toBeTruthy();
    expect(section(1).getByText('password authentication failed')).toBeTruthy();
  });

  it('does not hide a run error when every statement has a result that succeeded', () => {
    const run: CredentialRun = {
      connectionId: 'c1',
      name: 'Primary',
      dialect: 'postgres',
      status: 'error',
      error: 'COMMIT failed: serialization failure',
      results: [ok('first-row'), ok('second-row')],
    };
    render(<ResultsPanel runs={[run]} statements={statements.slice(0, 2)} layout="sideBySide" />);

    expect(section(0).getByText('first-row')).toBeTruthy();
    expect(section(1).getByText('second-row')).toBeTruthy();
    expect(screen.getAllByText('COMMIT failed: serialization failure')).toHaveLength(1);
  });
});
