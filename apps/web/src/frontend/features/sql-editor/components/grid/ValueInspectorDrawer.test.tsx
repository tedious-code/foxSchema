/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ValueInspectorDrawer, type InspectedCell } from './ValueInspectorDrawer';

describe('ValueInspectorDrawer', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:mock-inspector');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('renders nothing when cell is null and mounts cleanly when a cell is provided', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ValueInspectorDrawer cell={null} onClose={onClose} />);
    expect(screen.queryByTestId('sql-grid-value-inspector')).toBeNull();

    const cell: InspectedCell = {
      columnName: 'payload',
      columnType: 'jsonb',
      rowIndex: 0,
      totalRows: 3,
      value: '{"a":1}',
    };
    rerender(<ValueInspectorDrawer cell={cell} onClose={onClose} />);
    const dialog = screen.getByTestId('sql-grid-value-inspector');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-label')).toBe('Cell value inspector');
  });

  it('shows header info, steps rows within bounds, and closes on button click or Escape', () => {
    const onClose = vi.fn();
    const onStepRow = vi.fn();
    const { rerender } = render(
      <ValueInspectorDrawer
        cell={{
          columnName: 'notes',
          columnType: 'varchar',
          rowIndex: 0,
          totalRows: 3,
          value: 'hello world',
        }}
        onClose={onClose}
        onStepRow={onStepRow}
      />
    );

    expect(screen.getByTestId('sql-inspector-row-indicator').textContent).toBe('Row 1 / 3');
    expect(screen.getByTestId('sql-inspector-column-type').textContent).toBe('varchar');

    const prevBtn = screen.getByTestId('sql-inspector-prev-row') as HTMLButtonElement;
    const nextBtn = screen.getByTestId('sql-inspector-next-row') as HTMLButtonElement;
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);

    fireEvent.click(nextBtn);
    expect(onStepRow).toHaveBeenCalledWith(1);

    rerender(
      <ValueInspectorDrawer
        cell={{
          columnName: 'notes',
          columnType: 'varchar',
          rowIndex: 2,
          totalRows: 3,
          value: 'last row',
        }}
        onClose={onClose}
        onStepRow={onStepRow}
      />
    );
    expect((screen.getByTestId('sql-inspector-prev-row') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('sql-inspector-next-row') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('sql-inspector-prev-row'));
    expect(onStepRow).toHaveBeenCalledWith(-1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('sql-inspector-close'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('auto-detects JSON, toggles Formatted/Raw, copies active text, and downloads .json', () => {
    const onCopy = vi.fn();
    const rawJson = '{"user":"ada","roles":["admin","dba"]}';
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    render(
      <ValueInspectorDrawer
        cell={{
          columnName: 'metadata',
          columnType: 'jsonb',
          rowIndex: 1,
          totalRows: 4,
          value: rawJson,
        }}
        onClose={() => undefined}
        onCopy={onCopy}
      />
    );

    expect(screen.getByTestId('sql-inspector-format-badge').textContent).toBe('JSON');
    const formattedBtn = screen.getByTestId('sql-inspector-mode-formatted');
    const rawBtn = screen.getByTestId('sql-inspector-mode-raw');
    expect(formattedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(rawBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('sql-inspector-copy'));
    expect(onCopy).toHaveBeenLastCalledWith(
      JSON.stringify(JSON.parse(rawJson), null, 2)
    );

    fireEvent.click(rawBtn);
    expect(rawBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('sql-inspector-copy'));
    expect(onCopy).toHaveBeenLastCalledWith(rawJson);

    const downloadBtn = screen.getByTestId('sql-inspector-download');
    expect(downloadBtn.textContent).toContain('.json');
    fireEvent.click(downloadBtn);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-inspector');
  });

  it('filters lines with search, displays match count, and resets cleanly on zero matches', () => {
    const multiline = 'first line alpha\nsecond line beta\nthird line alpha beta';
    render(
      <ValueInspectorDrawer
        cell={{
          columnName: 'log',
          rowIndex: 0,
          totalRows: 1,
          value: multiline,
        }}
        onClose={() => undefined}
      />
    );

    expect(screen.getByTestId('sql-inspector-format-badge').textContent).toBe('Text');
    const searchInput = screen.getByTestId('sql-inspector-search');

    fireEvent.change(searchInput, { target: { value: 'alpha' } });
    expect(screen.getByTestId('sql-inspector-search-count').textContent).toBe('2 matches');
    const body = screen.getByTestId('sql-inspector-body');
    expect(body.textContent).toContain('first line');
    expect(body.textContent).toContain('third line');
    expect(body.textContent).not.toContain('second line');

    fireEvent.change(searchInput, { target: { value: 'does-not-exist' } });
    expect(screen.getByTestId('sql-inspector-search-count').textContent).toBe('0 matches');
    expect(screen.getByTestId('sql-inspector-no-match')).toBeTruthy();

    fireEvent.click(screen.getByTestId('sql-inspector-search-reset'));
    expect(screen.queryByTestId('sql-inspector-no-match')).toBeNull();
    expect(screen.getByTestId('sql-inspector-body').textContent).toContain('second line beta');
  });

  it('handles NULL, Number, Boolean, and Binary values accurately', () => {
    const onCopy = vi.fn();
    const { rerender } = render(
      <ValueInspectorDrawer
        cell={{ columnName: 'deleted_at', rowIndex: 0, totalRows: 2, value: null }}
        onClose={() => undefined}
        onCopy={onCopy}
      />
    );

    expect(screen.getByTestId('sql-inspector-format-badge').textContent).toBe('NULL');
    expect(screen.getByTestId('sql-inspector-null-state')).toBeTruthy();
    expect((screen.getByTestId('sql-inspector-download') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('sql-inspector-copy'));
    expect(onCopy).toHaveBeenCalledWith('NULL');

    rerender(
      <ValueInspectorDrawer
        cell={{ columnName: 'amount', rowIndex: 0, totalRows: 2, value: 42.5 }}
        onClose={() => undefined}
      />
    );
    expect(screen.getByTestId('sql-inspector-format-badge').textContent).toBe('Number');

    rerender(
      <ValueInspectorDrawer
        cell={{ columnName: 'is_active', rowIndex: 0, totalRows: 2, value: true }}
        onClose={() => undefined}
      />
    );
    expect(screen.getByTestId('sql-inspector-format-badge').textContent).toBe('Boolean');

    rerender(
      <ValueInspectorDrawer
        cell={{
          columnName: 'digest',
          columnType: 'bytea',
          rowIndex: 0,
          totalRows: 2,
          value: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
        }}
        onClose={() => undefined}
      />
    );
    expect(screen.getByTestId('sql-inspector-format-badge').textContent).toBe('Binary');
    expect(screen.getByTestId('sql-inspector-body').textContent).toContain('de ad be ef');
  });
});
