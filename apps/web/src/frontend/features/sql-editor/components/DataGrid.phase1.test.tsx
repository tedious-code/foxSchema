/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Integration tests for Phase 1 DataGrid enhancements:
 * - Live selection stats bar (Sum / Avg / Min / Max)
 * - Keyboard navigation + Space opening Value Inspector Drawer
 * - Context-menu filter-by-cell (`= value` and `IS NULL`)
 * - Developer copy formats (`SQL IN (...)`, `SQL INSERT`, `Markdown`)
 * - Column pinning (freeze left)
 * - Schema-driven column type badges on 0-row results
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DataGrid } from './DataGrid';

const writeClipboardMock = vi.fn<(text: string) => Promise<boolean>>();

vi.mock('@/shared/utils/clipboard', () => ({
  writeClipboard: (text: string) => writeClipboardMock(text),
}));

const SAMPLE_RESULT = {
  ok: true as const,
  columns: ['id', 'name', 'amount', 'notes'],
  rows: [
    [1, 'Ada', 10, '{"tier":"gold"}'],
    [2, 'Bob', 20, null],
    [3, 'Ada', 30, 'plain note'],
  ],
  rowCount: 3,
  truncated: false,
  durationMs: 2,
};

describe('DataGrid Phase 1 enhancements', () => {
  beforeEach(() => {
    writeClipboardMock.mockReset();
    writeClipboardMock.mockResolvedValue(true);
  });

  it('shows live selection stats (Sum, Avg, Min, Max) when numeric cells are selected', () => {
    render(<DataGrid result={SAMPLE_RESULT} />);

    // Initially no selection -> status bar is hidden.
    expect(screen.queryByTestId('sql-grid-status-bar')).toBeNull();

    // Select amount cells across all 3 rows (row 0 col 2 -> Shift+mousedown row 2 col 2).
    const firstAmount = screen.getByText('10').closest('td')!;
    const lastAmount = screen.getByText('30').closest('td')!;
    fireEvent.mouseDown(firstAmount, { button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.mouseDown(lastAmount, { button: 0, shiftKey: true });
    fireEvent.mouseUp(window);

    expect(screen.getByTestId('sql-grid-status-bar')).toBeTruthy();
    expect(screen.getByTestId('sql-grid-status-stat-selected').textContent).toContain('3 cells');
    expect(screen.getByTestId('sql-grid-status-stat-sum').textContent).toContain('60');
    expect(screen.getByTestId('sql-grid-status-stat-avg').textContent).toContain('20');
    expect(screen.getByTestId('sql-grid-status-stat-min').textContent).toContain('10');
    expect(screen.getByTestId('sql-grid-status-stat-max').textContent).toContain('30');
  });

  it('supports keyboard arrow navigation and Space to open the Value Inspector Drawer', () => {
    render(
      <DataGrid
        result={SAMPLE_RESULT}
        columnTypes={{ id: 'integer', name: 'varchar(100)', amount: 'numeric', notes: 'jsonb' }}
      />
    );

    const grid = screen.getByTestId('sql-data-grid');
    // Click first data cell (row 0, col 0 -> id = 1; td[0] is the row number '#')
    const firstDataCell = screen.getByTestId('sql-row-0').querySelectorAll('td')[1]!;
    fireEvent.mouseDown(firstDataCell, { button: 0 });
    fireEvent.mouseUp(window);

    // Move right 3 times -> notes column (col 3), row 0 ('{"tier":"gold"}')
    fireEvent.keyDown(grid, { key: 'ArrowRight' });
    fireEvent.keyDown(grid, { key: 'ArrowRight' });
    fireEvent.keyDown(grid, { key: 'ArrowRight' });

    // Press Space to open Value Inspector Drawer
    fireEvent.keyDown(grid, { key: ' ' });

    const drawer = screen.getByTestId('sql-grid-value-inspector');
    expect(drawer).toBeTruthy();
    expect(screen.getByTestId('sql-inspector-format-badge').textContent).toBe('JSON');
    expect(screen.getByTestId('sql-inspector-column-type').textContent).toBe('jsonb');
    expect(screen.getByTestId('sql-inspector-row-indicator').textContent).toContain('Row 1 / 3');

    // Step to next row (row 2 has NULL in notes)
    fireEvent.click(screen.getByTestId('sql-inspector-next-row'));
    expect(screen.getByTestId('sql-inspector-row-indicator').textContent).toContain('Row 2 / 3');
    expect(screen.getByTestId('sql-inspector-null-state')).toBeTruthy();

    // Close via close button
    fireEvent.click(screen.getByTestId('sql-inspector-close'));
    expect(screen.queryByTestId('sql-grid-value-inspector')).toBeNull();
  });

  it('filters visible rows via cell context menu (= value and IS NULL)', () => {
    render(<DataGrid result={SAMPLE_RESULT} />);

    // Right-click 'Ada' in row 0 -> Filter: = Ada
    const adaCell = screen.getAllByText('Ada')[0]!.closest('td')!;
    fireEvent.contextMenu(adaCell);
    const eqBtn = screen.getByTestId('sql-grid-ctx-filter-eq');
    expect(eqBtn.textContent).toContain('= Ada');
    fireEvent.click(eqBtn);

    // Filter bar opens automatically and Bob is filtered out (2 Ada rows remain).
    expect(screen.getByTestId('sql-filter-row')).toBeTruthy();
    expect(screen.queryByText('Bob')).toBeNull();
    expect(screen.getAllByTestId(/^sql-row-\d+$/)).toHaveLength(2);

    // Clear filter so Bob's NULL row is visible again
    fireEvent.click(screen.getByTestId('sql-grid-clear-view'));
    expect(screen.getByText('Bob')).toBeTruthy();

    // Right-click NULL in Bob's notes column -> Filter: IS NULL
    const nullCell = screen.getByText('NULL').closest('td')!;
    fireEvent.contextMenu(nullCell);
    const isNullBtn = screen.getByTestId('sql-grid-ctx-filter-eq');
    expect(isNullBtn.textContent).toContain('IS NULL');
    fireEvent.click(isNullBtn);

    // Only Bob's row remains
    expect(screen.getByText('Bob')).toBeTruthy();
    expect(screen.queryByText('Ada')).toBeNull();
  });

  it('copies selected cells as SQL IN (...) and as Markdown via context menu', async () => {
    render(<DataGrid result={SAMPLE_RESULT} tableName="orders" dialect="postgres" />);

    // Select name cells row 0..1 (Ada, Bob)
    const adaCell = screen.getAllByText('Ada')[0]!.closest('td')!;
    const bobCell = screen.getByText('Bob').closest('td')!;
    fireEvent.mouseDown(adaCell, { button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.mouseDown(bobCell, { button: 0, shiftKey: true });
    fireEvent.mouseUp(window);

    // Copy as SQL IN (...)
    fireEvent.contextMenu(bobCell);
    fireEvent.click(screen.getByTestId('sql-grid-ctx-copy-sql-in'));
    await waitFor(() => expect(writeClipboardMock).toHaveBeenCalledTimes(1));
    expect(writeClipboardMock).toHaveBeenLastCalledWith("('Ada', 'Bob')");

    // Copy as Markdown
    fireEvent.contextMenu(bobCell);
    fireEvent.click(screen.getByTestId('sql-grid-ctx-copy-markdown'));
    await waitFor(() => expect(writeClipboardMock).toHaveBeenCalledTimes(2));
    expect(writeClipboardMock).toHaveBeenLastCalledWith(
      '| name |\n| --- |\n| Ada |\n| Bob |'
    );

    // Copy as SQL INSERT
    fireEvent.contextMenu(bobCell);
    fireEvent.click(screen.getByTestId('sql-grid-ctx-copy-sql-insert'));
    await waitFor(() => expect(writeClipboardMock).toHaveBeenCalledTimes(3));
    expect(writeClipboardMock).toHaveBeenLastCalledWith(
      'INSERT INTO "orders" ("name") VALUES (\'Ada\');\nINSERT INTO "orders" ("name") VALUES (\'Bob\');'
    );
  });

  it('pins and unpins a column to the left with sticky positioning', () => {
    render(<DataGrid result={SAMPLE_RESULT} />);

    // Initially headers are id, name, amount, notes
    let headers = screen.getAllByTestId('sql-col-header');
    expect(headers[0]!.textContent).toContain('id');
    expect(headers[2]!.textContent).toContain('amount');

    // Right-click 'amount' header and pin left
    fireEvent.contextMenu(headers[2]!);
    const pinBtn = screen.getByTestId('sql-grid-ctx-pin-col');
    expect(pinBtn.textContent).toBe('Pin column left');
    fireEvent.click(pinBtn);

    // 'amount' moves to first data column with sticky left positioning
    headers = screen.getAllByTestId('sql-col-header');
    expect(headers[0]!.textContent).toContain('amount');
    expect(headers[0]!.getAttribute('data-pinned')).toBe('true');
    expect(headers[0]!.className).toContain('sticky');
    expect(headers[0]!.style.left).toBe('48px');

    // Unpin restores original order
    fireEvent.contextMenu(headers[0]!);
    const unpinBtn = screen.getByTestId('sql-grid-ctx-pin-col');
    expect(unpinBtn.textContent).toBe('Unpin column');
    fireEvent.click(unpinBtn);

    headers = screen.getAllByTestId('sql-col-header');
    expect(headers[0]!.textContent).toContain('id');
    expect(headers[0]!.getAttribute('data-pinned')).toBeNull();
  });

  it('displays accurate text and date column type badges on a 0-row result using columnTypes', () => {
    const emptyResult = {
      ok: true as const,
      columns: ['id', 'email', 'created_at'],
      rows: [],
      rowCount: 0,
      truncated: false,
      durationMs: 1,
    };

    render(
      <DataGrid
        result={emptyResult}
        columnTypes={{
          id: 'bigint',
          email: 'varchar(255)',
          created_at: 'timestamp with time zone',
        }}
      />
    );

    const headers = screen.getAllByTestId('sql-col-header');
    expect(headers[0]!.textContent).toContain('num');
    expect(headers[1]!.textContent).toContain('text');
    expect(headers[1]!.textContent).not.toContain('num');
    expect(headers[2]!.textContent).toContain('date');
    expect(headers[2]!.textContent).not.toContain('num');
  });

  it('defaults 0-row result columns without columnTypes to text rather than num', () => {
    const emptyJoinResult = {
      ok: true as const,
      columns: ['id', 'name', 'order_id', 'total', 'status'],
      rows: [],
      rowCount: 0,
      truncated: false,
      durationMs: 1,
    };

    render(<DataGrid result={emptyJoinResult} />);

    const headers = screen.getAllByTestId('sql-col-header');
    for (const header of headers) {
      expect(header.textContent).toContain('text');
      expect(header.textContent).not.toContain('num');
    }
  });

  it('clamps and flips cell and column context menus inside the viewport near bottom-right edges', () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    try {
      render(<DataGrid result={SAMPLE_RESULT} />);
      const cell = screen.getByText('Bob').closest('td')!;
      fireEvent.contextMenu(cell, { clientX: 1410, clientY: 880 });

      const menu = screen.getByTestId('sql-grid-context-menu');
      const left = parseFloat(menu.style.left);
      const top = parseFloat(menu.style.top);
      // Must be shifted left and flipped upward so it does not clip off the 1440x900 viewport
      expect(left).toBeLessThan(1410);
      expect(top).toBeLessThan(880);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(top).toBeGreaterThanOrEqual(8);
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
    }
  });

  it('leaves Enter to a focused button, even with a cell active', () => {
    render(<DataGrid result={SAMPLE_RESULT} linkColumns={new Map([[0, 'orders']])} onLinkClick={vi.fn()} />);
    fireEvent.mouseDown(screen.getByText('Bob').closest('td')!, { button: 0 });
    fireEvent.mouseUp(window);
    const link = screen.getByTestId('grid-fk-link-0-0');
    link.focus();
    // fireEvent returns false when a handler called preventDefault.
    expect(fireEvent.keyDown(link, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(link, { key: ' ' })).toBe(true);
    expect(screen.queryByTestId('sql-grid-value-inspector')).toBeNull();
  });

  it('uses Escape only when it has something to clear, so Data Peek can close on the next one', () => {
    render(<DataGrid result={SAMPLE_RESULT} />);
    const grid = screen.getByTestId('sql-data-grid');
    expect(fireEvent.keyDown(grid, { key: 'Escape' })).toBe(true);
    fireEvent.mouseDown(screen.getByText('Bob').closest('td')!, { button: 0 });
    fireEvent.mouseUp(window);
    expect(fireEvent.keyDown(grid, { key: 'Escape' })).toBe(false);
    expect(fireEvent.keyDown(grid, { key: 'Escape' })).toBe(true);
  });

  it('never traps Tab', () => {
    render(<DataGrid result={SAMPLE_RESULT} />);
    const grid = screen.getByTestId('sql-data-grid');
    expect(fireEvent.keyDown(grid, { key: 'Tab' })).toBe(true);
    fireEvent.mouseDown(screen.getByText('Bob').closest('td')!, { button: 0 });
    fireEvent.mouseUp(window);
    expect(fireEvent.keyDown(grid, { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(grid, { key: 'Tab', shiftKey: true })).toBe(true);
  });
});
