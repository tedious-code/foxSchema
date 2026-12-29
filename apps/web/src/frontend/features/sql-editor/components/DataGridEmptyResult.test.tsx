/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * An empty result says "0 rows" for a read and "Statement executed" for a
 * write, read the way the destination's engine reads the statement. With no
 * dialect the classifier reads SQL Server's batch rules, where `SELECT drop
 * FROM t` holds a DROP; on PostgreSQL `drop` is a column name.
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DataGrid } from './DataGrid';

const EMPTY = { ok: true as const, columns: [], rows: [], rowCount: 0, truncated: false, durationMs: 1 };

describe('an empty result, read as its engine reads it (review S2)', () => {
  it('is 0 rows for a PostgreSQL read whose column is named like a T-SQL verb', () => {
    render(<DataGrid result={EMPTY} statementSql="SELECT drop FROM t" dialect="postgres" />);
    expect(screen.getByText(/column names unavailable for empty results/)).toBeTruthy();
    expect(screen.queryByText('Statement executed successfully')).toBeNull();
  });

  it('is a statement that ran for a write', () => {
    render(<DataGrid result={EMPTY} statementSql="DELETE FROM t WHERE id = 1" dialect="postgres" />);
    expect(screen.getByText('Statement executed successfully')).toBeTruthy();
  });

  it('does not render the bright paper-white grid background for empty 0-column results', () => {
    render(<DataGrid result={EMPTY} statementSql="SELECT * FROM customers" dialect="sqlite" />);
    const grid = screen.getByTestId('sql-data-grid');
    expect(grid.className).not.toContain('bg-[var(--fox-grid-bg)]');
    expect(grid.className).toContain('bg-slate-900/50');
  });
});

describe('a result stopped at the size limit', () => {
  const cut = { ok: true as const, columns: ['v'], rows: [['x']], rowCount: 1, truncated: true, hasNext: false, durationMs: 1 };

  it('says so, instead of pointing at a next page that would skip rows', () => {
    const { rerender } = render(<DataGrid result={{ ...cut, sizeLimitMb: 64 }} dialect="postgres" />);
    expect(screen.getByTestId('sql-result-size-limit').textContent).toContain('stopped at 64 MB');
    expect(screen.queryByText(/use Next page/)).toBeNull();
    rerender(<DataGrid result={cut} dialect="postgres" />);
    expect(screen.getByText(/use Next page/)).toBeTruthy();
  });
});
