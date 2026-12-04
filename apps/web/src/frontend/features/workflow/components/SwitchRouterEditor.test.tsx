/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SwitchRouterEditor } from './SwitchRouterEditor';

describe('SwitchRouterEditor', () => {
  it('adds, reorders, updates, and removes cases while preserving firstMatchOnly toggle', () => {
    const onConfigChange = vi.fn();
    render(
      <SwitchRouterEditor
        config={{
          cases: [
            { port: 'case1', label: 'VIP', field: 'tier', op: 'equals', value: 'vip' },
          ],
          firstMatchOnly: true,
        }}
        onConfigChange={onConfigChange}
      />,
    );

    // Single case cannot be removed (min 1)
    expect(
      (screen.getByTestId('workflow-switch-case-remove-0') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Add a second case — picks next unused port (case2)
    fireEvent.click(screen.getByTestId('workflow-switch-add-case'));
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cases: [
          { port: 'case1', label: 'VIP', field: 'tier', op: 'equals', value: 'vip' },
          { port: 'case2', field: '', op: 'equals', value: '' },
        ],
      }),
    );

    // Move second case up to index 0
    fireEvent.click(screen.getByTestId('workflow-switch-case-up-1'));
    const reordered = onConfigChange.mock.calls.at(-1)?.[0] as {
      cases: Array<{ port: string }>;
    };
    expect(reordered.cases.map((c) => c.port)).toEqual(['case2', 'case1']);

    // Toggle firstMatchOnly
    fireEvent.click(screen.getByTestId('workflow-switch-first-match-only'));
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ firstMatchOnly: false }),
    );
  });

  it('hides value input for exists operator and preserves intermediate numeric drafts', () => {
    const onConfigChange = vi.fn();
    render(
      <SwitchRouterEditor
        config={{
          cases: [{ port: 'case1', field: 'amount', op: 'greaterThan', value: 100 }],
          firstMatchOnly: true,
        }}
        onConfigChange={onConfigChange}
      />,
    );

    const valueInput = screen.getByTestId(
      'workflow-switch-case-value-0',
    ) as HTMLInputElement;

    // Intermediate decimal draft does not clobber input
    fireEvent.change(valueInput, { target: { value: '12.' } });
    expect(valueInput.value).toBe('12.');
    expect(onConfigChange).not.toHaveBeenCalled();

    // Completing number emits numeric value
    fireEvent.change(valueInput, { target: { value: '12.5' } });
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        cases: [{ port: 'case1', field: 'amount', op: 'greaterThan', value: 12.5 }],
      }),
    );

    // Switching operator to exists hides value input and strips value from payload
    fireEvent.change(screen.getByTestId('workflow-switch-case-op-0'), {
      target: { value: 'exists' },
    });
    expect(screen.queryByTestId('workflow-switch-case-value-0')).toBeNull();
    const afterExists = onConfigChange.mock.calls.at(-1)?.[0] as {
      cases: Array<Record<string, unknown>>;
    };
    expect(afterExists.cases[0]).toEqual({
      port: 'case1',
      field: 'amount',
      op: 'exists',
    });
  });

  it('preserves row identity and drafts when sibling config changes, and guards prototype op names', () => {
    const cases = [
      { port: 'case1', field: 'amount', op: 'gt', value: 10 },
      { port: 'case2', field: 'name', op: 'constructor', value: 'x' },
    ];
    const { rerender } = render(
      <SwitchRouterEditor
        config={{ cases, firstMatchOnly: true }}
        onConfigChange={vi.fn()}
      />,
    );

    // gt normalizes to greaterThan; prototype property safely falls back to equals
    expect(
      (screen.getByTestId('workflow-switch-case-op-0') as HTMLSelectElement).value,
    ).toBe('greaterThan');
    expect(
      (screen.getByTestId('workflow-switch-case-op-1') as HTMLSelectElement).value,
    ).toBe('equals');

    const valueInput = screen.getByTestId(
      'workflow-switch-case-value-0',
    ) as HTMLInputElement;
    fireEvent.change(valueInput, { target: { value: '12.' } });
    expect(valueInput.value).toBe('12.');

    // Re-rendering with a new cases array reference of identical content (e.g. toggling firstMatchOnly)
    // must NOT reallocate row IDs or wipe the in-progress draft
    rerender(
      <SwitchRouterEditor
        config={{
          cases: cases.map((c) => ({ ...c })),
          firstMatchOnly: false,
        }}
        onConfigChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workflow-switch-case-value-0')).toBe(valueInput);
    expect(valueInput.value).toBe('12.');
  });
});
