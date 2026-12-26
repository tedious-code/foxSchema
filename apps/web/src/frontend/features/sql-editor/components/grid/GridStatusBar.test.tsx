/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { GridStatusBar, type GridStatusBarStats } from './GridStatusBar';

const NUMERIC_STATS: GridStatusBarStats = {
  cellCount: 6,
  rowCount: 3,
  colCount: 2,
  nonNullCount: 5,
  nullCount: 1,
  distinctCount: 4,
  numericCount: 5,
  sum: 1250.5,
  avg: 250.1,
  min: '10',
  max: '500.5',
  avgLength: null,
};

const TEXT_STATS: GridStatusBarStats = {
  cellCount: 3,
  rowCount: 3,
  colCount: 1,
  nonNullCount: 3,
  nullCount: 0,
  distinctCount: 2,
  numericCount: 0,
  sum: null,
  avg: null,
  min: 'alpha',
  max: 'gamma',
  avgLength: 5,
};

describe('GridStatusBar', () => {
  it('renders nothing when stats is null and mounts cleanly when stats appears', () => {
    const { rerender } = render(<GridStatusBar stats={null} />);
    expect(screen.queryByTestId('sql-grid-status-bar')).toBeNull();

    rerender(<GridStatusBar stats={NUMERIC_STATS} />);
    expect(screen.getByTestId('sql-grid-status-bar')).toBeTruthy();
  });

  it('shows numeric stat pills and copies formatted values on click', () => {
    const onCopyStat = vi.fn();
    render(<GridStatusBar stats={NUMERIC_STATS} onCopyStat={onCopyStat} />);

    const selected = screen.getByTestId('sql-grid-status-stat-selected');
    expect(selected.textContent).toContain('6 cells (3×2)');
    expect(selected.getAttribute('title')).toBe('Click to copy Selected');

    const sumBtn = screen.getByTestId('sql-grid-status-stat-sum');
    expect(sumBtn.textContent).toContain('1,250.5');
    expect(sumBtn.getAttribute('title')).toBe('Click to copy Sum');

    const avgBtn = screen.getByTestId('sql-grid-status-stat-avg');
    expect(avgBtn.textContent).toContain('250.1');

    const minBtn = screen.getByTestId('sql-grid-status-stat-min');
    expect(minBtn.textContent).toContain('10');

    const maxBtn = screen.getByTestId('sql-grid-status-stat-max');
    expect(maxBtn.textContent).toContain('500.5');

    fireEvent.click(sumBtn);
    expect(onCopyStat).toHaveBeenCalledWith('Sum', '1,250.5');

    fireEvent.click(screen.getByTestId('sql-grid-status-stat-non-null'));
    expect(onCopyStat).toHaveBeenCalledWith('Non-null', '5');

    fireEvent.click(screen.getByTestId('sql-grid-status-stat-distinct'));
    expect(onCopyStat).toHaveBeenCalledWith('Distinct', '4');
  });

  it('omits Sum and Avg for non-numeric selections while keeping Min and Max', () => {
    const onCopyStat = vi.fn();
    render(<GridStatusBar stats={TEXT_STATS} onCopyStat={onCopyStat} />);

    expect(screen.queryByTestId('sql-grid-status-stat-sum')).toBeNull();
    expect(screen.queryByTestId('sql-grid-status-stat-avg')).toBeNull();

    const minBtn = screen.getByTestId('sql-grid-status-stat-min');
    const maxBtn = screen.getByTestId('sql-grid-status-stat-max');
    expect(minBtn.textContent).toContain('alpha');
    expect(maxBtn.textContent).toContain('gamma');

    fireEvent.click(maxBtn);
    expect(onCopyStat).toHaveBeenCalledWith('Max', 'gamma');
  });

  it('renders the Inspect button only when canInspect and onInspectActive are provided', () => {
    const onInspectActive = vi.fn();
    const { rerender } = render(
      <GridStatusBar stats={TEXT_STATS} canInspect={false} onInspectActive={onInspectActive} />
    );
    expect(screen.queryByTestId('sql-grid-status-inspect')).toBeNull();

    rerender(
      <GridStatusBar stats={TEXT_STATS} canInspect onInspectActive={onInspectActive} />
    );
    const inspectBtn = screen.getByTestId('sql-grid-status-inspect');
    expect(inspectBtn.textContent).toContain('Inspect');
    expect(inspectBtn.textContent).toContain('Space');

    fireEvent.click(inspectBtn);
    expect(onInspectActive).toHaveBeenCalledTimes(1);
  });
});
