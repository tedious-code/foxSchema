/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { RecordView } from './RecordView';

const COLUMNS = ['id', 'name', 'created_at', 'active', 'payload', 'raw_bytes', 'notes'] as const;
const KINDS = ['number', 'string', 'datetime', 'boolean', 'string', 'binary', 'string'] as const;
const ROWS: unknown[][] = [
  [
    42,
    'Ada Lovelace',
    '2026-04-01T12:30:00Z',
    true,
    '{"role":"admin"}',
    new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
    null,
  ],
  [
    43,
    'Grace Hopper',
    '2026-04-02T09:15:00Z',
    false,
    '{"role":"dba"}',
    '0xcafebabe',
    'Compiler pioneer',
  ],
];

describe('RecordView', () => {
  it('renders an informative empty state with disabled navigation when rows is empty', () => {
    const onStepRow = vi.fn();
    render(
      <RecordView
        columns={COLUMNS}
        columnKinds={KINDS}
        rows={[]}
        rowIndex={0}
        onStepRow={onStepRow}
      />
    );

    expect(screen.getByTestId('sql-record-empty')).toBeTruthy();
    expect(screen.getByTestId('sql-record-row-indicator').textContent).toBe('Row 0 / 0');
    expect((screen.getByTestId('sql-record-prev-row') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('sql-record-next-row') as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders column names, type badges, formatted values, and NULL styling for the active row', () => {
    render(
      <RecordView
        columns={COLUMNS}
        columnKinds={KINDS}
        rows={ROWS}
        rowIndex={0}
        onStepRow={vi.fn()}
      />
    );

    expect(screen.getByTestId('sql-record-row-indicator').textContent).toBe('Row 1 / 2');
    expect(screen.getByText('Ada Lovelace')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByText('2026-04-01T12:30:00Z')).toBeTruthy();
    expect(screen.getByText('true')).toBeTruthy();
    expect(screen.getByText('{"role":"admin"}')).toBeTruthy();
    expect(screen.getByText('0xdeadbeef')).toBeTruthy();

    const nullEl = screen.getByText('NULL');
    expect(nullEl.className).toContain('italic');

    // Monospace applied to number, date, JSON, and binary values
    expect(screen.getByText('42').className).toContain('font-mono');
    expect(screen.getByText('2026-04-01T12:30:00Z').className).toContain('font-mono');
    expect(screen.getByText('{"role":"admin"}').className).toContain('font-mono');
    expect(screen.getByText('0xdeadbeef').className).toContain('font-mono');

    // Type badges rendered
    expect(screen.getByText('num')).toBeTruthy();
    expect(screen.getByText('date')).toBeTruthy();
    expect(screen.getByText('bool')).toBeTruthy();
    expect(screen.getByText('bin')).toBeTruthy();
    expect(screen.getAllByText('text').length).toBeGreaterThan(0);
  });

  it('steps rows within bounds and disables Prev/Next at the edges', () => {
    const onStepRow = vi.fn();
    const { rerender } = render(
      <RecordView
        columns={COLUMNS}
        columnKinds={KINDS}
        rows={ROWS}
        rowIndex={0}
        onStepRow={onStepRow}
      />
    );

    const prevBtn = screen.getByTestId('sql-record-prev-row') as HTMLButtonElement;
    const nextBtn = screen.getByTestId('sql-record-next-row') as HTMLButtonElement;
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);

    fireEvent.click(nextBtn);
    expect(onStepRow).toHaveBeenCalledWith(1);

    rerender(
      <RecordView
        columns={COLUMNS}
        columnKinds={KINDS}
        rows={ROWS}
        rowIndex={1}
        onStepRow={onStepRow}
      />
    );

    expect(screen.getByTestId('sql-record-row-indicator').textContent).toBe('Row 2 / 2');
    expect((screen.getByTestId('sql-record-prev-row') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('sql-record-next-row') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('sql-record-prev-row'));
    expect(onStepRow).toHaveBeenCalledWith(-1);
  });

  it('filters columns via search input, preserves original column indices, and clears cleanly', () => {
    const onCopyValue = vi.fn();
    const onInspectCell = vi.fn();
    render(
      <RecordView
        columns={COLUMNS}
        columnKinds={KINDS}
        rows={ROWS}
        rowIndex={0}
        onStepRow={vi.fn()}
        onCopyValue={onCopyValue}
        onInspectCell={onInspectCell}
      />
    );

    const search = screen.getByTestId('sql-record-search') as HTMLInputElement;
    expect(screen.queryByTestId('sql-record-search-clear')).toBeNull();

    fireEvent.change(search, { target: { value: 'pay' } });
    expect(screen.getByText('payload')).toBeTruthy();
    expect(screen.queryByText('Ada Lovelace')).toBeNull();

    // Preserves true colIdx = 4 for payload
    fireEvent.click(screen.getByTestId('sql-record-copy-4'));
    expect(onCopyValue).toHaveBeenCalledWith('payload', '{"role":"admin"}');

    fireEvent.click(screen.getByTestId('sql-record-inspect-4'));
    expect(onInspectCell).toHaveBeenCalledWith(4, 0);

    // Filtered-empty state offers clear CTA
    fireEvent.change(search, { target: { value: 'nonexistent_col' } });
    expect(screen.getByTestId('sql-record-filter-empty')).toBeTruthy();

    fireEvent.click(screen.getByTestId('sql-record-search-clear'));
    expect(search.value).toBe('');
    expect(screen.getByText('Ada Lovelace')).toBeTruthy();
  });

  it('omits Inspect buttons when onInspectCell is not provided', () => {
    render(
      <RecordView
        columns={COLUMNS}
        rows={ROWS}
        rowIndex={0}
        onStepRow={vi.fn()}
      />
    );

    expect(screen.getByTestId('sql-record-copy-0')).toBeTruthy();
    expect(screen.queryByTestId('sql-record-inspect-0')).toBeNull();
  });
});
