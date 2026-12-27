/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { GridSearchBar } from './GridSearchBar';

describe('GridSearchBar', () => {
  it('renders nothing when closed and auto-focuses input when opened', () => {
    const { rerender } = render(
      <GridSearchBar
        open={false}
        query=""
        matchIndex={0}
        matchCount={0}
        onQueryChange={vi.fn()}
        onStep={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByTestId('sql-grid-search-bar')).toBeNull();

    rerender(
      <GridSearchBar
        open
        query="ada"
        matchIndex={0}
        matchCount={3}
        onQueryChange={vi.fn()}
        onStep={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const input = screen.getByTestId('sql-grid-search-input');
    expect(document.activeElement).toBe(input);
  });

  it('formats match counts, truncation indicator, and No matches state', () => {
    const { rerender } = render(
      <GridSearchBar
        open
        query="alice"
        matchIndex={1}
        matchCount={5}
        onQueryChange={vi.fn()}
        onStep={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('2 of 5');

    rerender(
      <GridSearchBar
        open
        query="alice"
        matchIndex={0}
        matchCount={500}
        truncated
        onQueryChange={vi.fn()}
        onStep={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('1 of 500+');

    rerender(
      <GridSearchBar
        open
        query="zzz"
        matchIndex={0}
        matchCount={0}
        onQueryChange={vi.fn()}
        onStep={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('No matches');

    rerender(
      <GridSearchBar
        open
        query="   "
        matchIndex={0}
        matchCount={0}
        onQueryChange={vi.fn()}
        onStep={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByTestId('sql-grid-search-count').textContent).toBe('');
  });

  it('disables Prev/Next when matchCount is 0 and invokes callbacks on click and keyboard', () => {
    const onQueryChange = vi.fn();
    const onStep = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <GridSearchBar
        open
        query="missing"
        matchIndex={0}
        matchCount={0}
        onQueryChange={onQueryChange}
        onStep={onStep}
        onClose={onClose}
      />
    );

    const prevBtn = screen.getByTestId('sql-grid-search-prev') as HTMLButtonElement;
    const nextBtn = screen.getByTestId('sql-grid-search-next') as HTMLButtonElement;
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(true);

    rerender(
      <GridSearchBar
        open
        query="match"
        matchIndex={1}
        matchCount={4}
        onQueryChange={onQueryChange}
        onStep={onStep}
        onClose={onClose}
      />
    );

    expect(prevBtn.disabled).toBe(false);
    expect(nextBtn.disabled).toBe(false);

    const input = screen.getByTestId('sql-grid-search-input');
    fireEvent.change(input, { target: { value: 'updated' } });
    expect(onQueryChange).toHaveBeenCalledWith('updated');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onStep).toHaveBeenNthCalledWith(1, 1);

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onStep).toHaveBeenNthCalledWith(2, -1);

    fireEvent.click(prevBtn);
    expect(onStep).toHaveBeenNthCalledWith(3, -1);

    fireEvent.click(nextBtn);
    expect(onStep).toHaveBeenNthCalledWith(4, 1);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('sql-grid-search-close'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
