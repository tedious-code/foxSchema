/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PendingEditsBar } from './PendingEditsBar';

const SAMPLE_SQL = [
  'UPDATE "users" SET "name" = \'Ada\' WHERE "id" = 1;',
  'UPDATE "users" SET "active" = true WHERE "id" = 2;',
];

describe('PendingEditsBar', () => {
  it('renders nothing when pendingCount is 0 and mounts cleanly when edits appear', () => {
    const { rerender } = render(
      <PendingEditsBar
        pendingCount={0}
        dirtyRowCount={0}
        previewSqlStatements={[]}
        onDiscardAll={vi.fn()}
        onCommit={vi.fn()}
      />
    );
    expect(screen.queryByTestId('sql-grid-pending-bar')).toBeNull();

    rerender(
      <PendingEditsBar
        pendingCount={1}
        dirtyRowCount={1}
        previewSqlStatements={[SAMPLE_SQL[0]]}
        onDiscardAll={vi.fn()}
        onCommit={vi.fn()}
      />
    );

    const bar = screen.getByTestId('sql-grid-pending-bar');
    expect(bar.getAttribute('role')).toBe('status');
    expect(bar.textContent).toContain('1 pending edit across 1 row');
  });

  it('pluralizes counts, toggles SQL preview, and triggers Discard all and Commit', () => {
    const onDiscardAll = vi.fn();
    const onCommit = vi.fn();
    render(
      <PendingEditsBar
        pendingCount={3}
        dirtyRowCount={2}
        previewSqlStatements={SAMPLE_SQL}
        onDiscardAll={onDiscardAll}
        onCommit={onCommit}
      />
    );

    const bar = screen.getByTestId('sql-grid-pending-bar');
    expect(bar.textContent).toContain('3 pending edits across 2 rows');

    // SQL preview collapsed initially
    const previewBtn = screen.getByTestId('sql-grid-pending-preview');
    expect(previewBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('sql-grid-pending-sql')).toBeNull();

    // Expand preview
    fireEvent.click(previewBtn);
    expect(previewBtn.getAttribute('aria-expanded')).toBe('true');
    const sqlPanel = screen.getByTestId('sql-grid-pending-sql');
    expect(sqlPanel.textContent).toContain('UPDATE "users" SET "name"');
    expect(sqlPanel.textContent).toContain('UPDATE "users" SET "active"');

    // Collapse preview
    fireEvent.click(previewBtn);
    expect(screen.queryByTestId('sql-grid-pending-sql')).toBeNull();

    // Discard & Commit actions
    const discardBtn = screen.getByTestId('sql-grid-pending-discard') as HTMLButtonElement;
    const commitBtn = screen.getByTestId('sql-grid-pending-commit') as HTMLButtonElement;
    expect(commitBtn.textContent).toContain('Commit (3)');
    expect(commitBtn.getAttribute('title')).toBe('Commit pending edits');
    expect(discardBtn.disabled).toBe(false);
    expect(commitBtn.disabled).toBe(false);

    fireEvent.click(discardBtn);
    expect(onDiscardAll).toHaveBeenCalledTimes(1);

    fireEvent.click(commitBtn);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('disables Commit with reason tooltip, disables actions while committing, and displays errors', () => {
    const { rerender } = render(
      <PendingEditsBar
        pendingCount={2}
        dirtyRowCount={1}
        previewSqlStatements={SAMPLE_SQL}
        disabledReason="Table has no primary key"
        onDiscardAll={vi.fn()}
        onCommit={vi.fn()}
      />
    );

    const commitBtn = screen.getByTestId('sql-grid-pending-commit') as HTMLButtonElement;
    const discardBtn = screen.getByTestId('sql-grid-pending-discard') as HTMLButtonElement;
    expect(commitBtn.disabled).toBe(true);
    expect(commitBtn.getAttribute('title')).toBe('Table has no primary key');
    expect(discardBtn.disabled).toBe(false);
    expect(screen.queryByTestId('sql-grid-pending-error')).toBeNull();

    rerender(
      <PendingEditsBar
        pendingCount={2}
        dirtyRowCount={1}
        previewSqlStatements={SAMPLE_SQL}
        committing
        error="Constraint violation: duplicate key"
        onDiscardAll={vi.fn()}
        onCommit={vi.fn()}
      />
    );

    expect((screen.getByTestId('sql-grid-pending-commit') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('sql-grid-pending-discard') as HTMLButtonElement).disabled).toBe(true);
    const errEl = screen.getByTestId('sql-grid-pending-error');
    expect(errEl.getAttribute('role')).toBe('alert');
    expect(errEl.textContent).toContain('Constraint violation: duplicate key');
  });
});
