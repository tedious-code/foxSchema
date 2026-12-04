/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SORT_MAX_RECORDS,
  MAX_SORT_LIMIT,
  MAX_SORT_MAX_RECORDS,
  SortPipeEditor,
} from './SortPipeEditor';

describe('SortPipeEditor', () => {
  it('adds, updates, reorders, and removes sort keys and toggles caseInsensitive', () => {
    const onConfigChange = vi.fn();
    render(
      <SortPipeEditor
        config={{
          keys: [{ field: 'amount', direction: 'desc', nulls: 'last' }],
          offset: 0,
          caseInsensitive: false,
        }}
        onConfigChange={onConfigChange}
      />,
    );

    // Single key cannot be removed (min 1)
    expect(
      (screen.getByTestId('workflow-sort-key-remove-0') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Add second sort key
    fireEvent.click(screen.getByTestId('workflow-sort-add-key'));
    fireEvent.change(screen.getByTestId('workflow-sort-key-field-1'), {
      target: { value: 'created_at' },
    });
    fireEvent.change(screen.getByTestId('workflow-sort-key-nulls-1'), {
      target: { value: 'first' },
    });
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        keys: [
          { field: 'amount', direction: 'desc', nulls: 'last' },
          { field: 'created_at', direction: 'asc', nulls: 'first' },
        ],
      }),
    );

    // Move second key up
    fireEvent.click(screen.getByTestId('workflow-sort-key-up-1'));
    const reordered = onConfigChange.mock.calls.at(-1)?.[0] as {
      keys: Array<{ field: string }>;
    };
    expect(reordered.keys.map((k) => k.field)).toEqual(['created_at', 'amount']);

    // Toggle caseInsensitive
    fireEvent.click(screen.getByTestId('workflow-sort-case-insensitive'));
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ caseInsensitive: true }),
    );
  });

  it('clamps limit, offset, and maxRecords on blur rather than mid-typing', () => {
    const onConfigChange = vi.fn();
    render(
      <SortPipeEditor
        config={{
          keys: [{ field: 'amount', direction: 'desc', nulls: 'last' }],
          limit: 10,
          offset: 0,
          maxRecords: DEFAULT_SORT_MAX_RECORDS,
        }}
        onConfigChange={onConfigChange}
      />,
    );

    const limitInput = screen.getByTestId('workflow-sort-limit') as HTMLInputElement;
    const offsetInput = screen.getByTestId('workflow-sort-offset') as HTMLInputElement;
    const maxInput = screen.getByTestId('workflow-sort-max-records') as HTMLInputElement;

    // Mid-typing does not emit
    fireEvent.change(limitInput, { target: { value: '500000' } });
    expect(onConfigChange).not.toHaveBeenCalled();
    fireEvent.blur(limitInput);
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ limit: MAX_SORT_LIMIT }),
    );

    // Clearing limit removes the optional key
    fireEvent.change(limitInput, { target: { value: '' } });
    fireEvent.blur(limitInput);
    const cleared = onConfigChange.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(cleared.limit).toBeUndefined();

    // Negative offset clamps to 0 on blur
    fireEvent.change(offsetInput, { target: { value: '-5' } });
    fireEvent.blur(offsetInput);
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 0 }),
    );

    // maxRecords clamps to MAX_SORT_MAX_RECORDS on blur
    fireEvent.change(maxInput, { target: { value: '999999' } });
    fireEvent.blur(maxInput);
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ maxRecords: MAX_SORT_MAX_RECORDS }),
    );
  });

  it('preserves row DOM identity when sibling config fields change', () => {
    const keys = [{ field: 'amount', direction: 'desc', nulls: 'last' }];
    const { rerender } = render(
      <SortPipeEditor
        config={{ keys, limit: 10, offset: 0, caseInsensitive: false }}
        onConfigChange={vi.fn()}
      />,
    );

    const fieldInput = screen.getByTestId('workflow-sort-key-field-0');

    // Re-rendering with a cloned keys array (as happens after toggling caseInsensitive or changing limit)
    // must keep the same row ID and not remount the input element
    rerender(
      <SortPipeEditor
        config={{
          keys: keys.map((k) => ({ ...k })),
          limit: 25,
          offset: 0,
          caseInsensitive: true,
        }}
        onConfigChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workflow-sort-key-field-0')).toBe(fieldInput);
  });
});
