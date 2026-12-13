/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A tab with an open transaction holds locks on the server until it commits
 * or rolls back; the status bar says so, per tab.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TabSessionBadge } from './TabSessionBadge';

const names = (id: string) => ({ pg: 'PG', ms: 'MSSQL' })[id] ?? id;

afterEach(() => vi.restoreAllMocks());

describe('TabSessionBadge', () => {
  it('shows nothing without an open transaction', () => {
    const { container } = render(<TabSessionBadge states={undefined} nameOf={names} onReset={() => {}} />);
    expect(container.textContent).toBe('');
    render(<TabSessionBadge states={{ pg: { inTransaction: false, expect: false } }} nameOf={names} onReset={() => {}} />);
    expect(screen.queryByTestId('sql-editor-open-transaction')).toBeNull();
  });

  it('names the destinations with an open transaction', () => {
    render(
      <TabSessionBadge
        states={{ pg: { inTransaction: true }, ms: { inTransaction: true } }}
        nameOf={names}
        onReset={() => {}}
      />
    );
    expect(screen.getByTestId('sql-editor-open-transaction').textContent).toMatch(/Open transaction · PG, MSSQL/);
  });

  it('says a failed transaction needs ROLLBACK', () => {
    render(<TabSessionBadge states={{ pg: { inTransaction: true, aborted: true } }} nameOf={names} onReset={() => {}} />);
    expect(screen.getByTestId('sql-editor-open-transaction').textContent).toMatch(
      /Transaction failed on PG — ROLLBACK to continue/
    );
  });

  it('ends the session only after the reader confirms the rollback', () => {
    const onReset = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<TabSessionBadge states={{ pg: { inTransaction: true } }} nameOf={names} onReset={onReset} />);
    fireEvent.click(screen.getByTestId('sql-editor-reset-session'));
    expect(onReset).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0]![0]).toMatch(/rolls back the open transaction on PG/);
    fireEvent.click(screen.getByTestId('sql-editor-reset-session'));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
