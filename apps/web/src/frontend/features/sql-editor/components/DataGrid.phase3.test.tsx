/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Integration tests for Phase 3 DataGrid Quick Search (Cmd/Ctrl+F):
 * - Opening via Cmd/Ctrl+F and via the toolbar search button
 * - Live match counter and cell highlighting (`active` vs `match`)
 * - Stepping through matches with Enter / Shift+Enter and Prev / Next buttons
 * - Closing via Escape and restoring focus to the grid
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DataGrid } from './DataGrid';

const SAMPLE_RESULT = {
  ok: true as const,
  columns: ['id', 'name', 'city', 'notes'],
  rows: [
    [1, 'Ada Lovelace', 'London', 'pioneer'],
    [2, 'Alan Turing', 'Manchester', 'ada-fan'],
    [3, 'Grace Hopper', 'New York', null],
    [4, 'Ada Byron', 'London', 'notes'],
  ],
  rowCount: 4,
  truncated: false,
  durationMs: 3,
};

describe('DataGrid Phase 3 quick search', () => {
  it('opens on Cmd/Ctrl+F, highlights matches, steps with Enter/Shift+Enter, and closes on Escape', () => {
    render(<DataGrid result={SAMPLE_RESULT} />);

    // Search bar is closed initially.
    expect(screen.queryByTestId('sql-grid-search-bar')).toBeNull();

    const grid = screen.getByTestId('sql-data-grid');
    fireEvent.keyDown(grid, { key: 'f', metaKey: true });

    expect(screen.getByTestId('sql-grid-search-bar')).toBeTruthy();
    const input = screen.getByTestId('sql-grid-search-input');

    // Search for "ada" -> matches: (0,1) "Ada Lovelace", (1,3) "ada-fan", (3,1) "Ada Byron"
    fireEvent.change(input, { target: { value: 'ada' } });

    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('1 of 3');

    // First match should be active, the other two should be marked as "match".
    const row0Cells = screen.getByTestId('sql-row-0').querySelectorAll('td');
    const row1Cells = screen.getByTestId('sql-row-1').querySelectorAll('td');
    const row3Cells = screen.getByTestId('sql-row-3').querySelectorAll('td');
    expect(row0Cells[2]?.getAttribute('data-search-match')).toBe('active');
    expect(row1Cells[4]?.getAttribute('data-search-match')).toBe('match');
    expect(row3Cells[2]?.getAttribute('data-search-match')).toBe('match');

    // Step forward with Enter -> match 2 of 3
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('2 of 3');
    expect(row0Cells[2]?.getAttribute('data-search-match')).toBe('match');
    expect(row1Cells[4]?.getAttribute('data-search-match')).toBe('active');

    // Step forward again -> match 3 of 3
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('3 of 3');
    expect(row3Cells[2]?.getAttribute('data-search-match')).toBe('active');

    // Step backward with Shift+Enter -> back to 2 of 3
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('2 of 3');
    expect(row1Cells[4]?.getAttribute('data-search-match')).toBe('active');

    // Close on Escape
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('sql-grid-search-bar')).toBeNull();
  });

  it('toggles via the toolbar search button and supports Prev/Next buttons and no-matches state', () => {
    render(<DataGrid result={SAMPLE_RESULT} />);

    const searchBtn = screen.getByTestId('sql-grid-search-btn');
    fireEvent.click(searchBtn);
    expect(screen.getByTestId('sql-grid-search-bar')).toBeTruthy();

    const input = screen.getByTestId('sql-grid-search-input');
    fireEvent.change(input, { target: { value: 'london' } });
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('1 of 2');

    // Step with Next / Prev buttons (with wrap-around)
    fireEvent.click(screen.getByTestId('sql-grid-search-next'));
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('2 of 2');

    fireEvent.click(screen.getByTestId('sql-grid-search-next'));
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('1 of 2');

    fireEvent.click(screen.getByTestId('sql-grid-search-prev'));
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('2 of 2');

    // Unmatched query displays "No matches"
    fireEvent.change(input, { target: { value: 'nonexistent-xyz' } });
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('No matches');

    // Close via toolbar button toggle
    fireEvent.click(searchBtn);
    expect(screen.queryByTestId('sql-grid-search-bar')).toBeNull();
  });
});
