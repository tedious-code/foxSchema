/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { CommaListInput } from './CommaListInput';

function ControlledHarness({ initial }: { initial: string[] }) {
  const [values, setValues] = useState(initial);
  return (
    <div>
      <CommaListInput
        aria-label="Keys"
        data-testid="comma-list"
        values={values}
        onChange={setValues}
      />
      <span data-testid="parsed-count">{values.length}</span>
    </div>
  );
}

describe('CommaListInput', () => {
  it('preserves trailing comma and space while typing and normalizes on blur', () => {
    render(<ControlledHarness initial={['id']} />);
    const input = screen.getByTestId('comma-list') as HTMLInputElement;
    expect(input.value).toBe('id');

    fireEvent.change(input, { target: { value: 'id, ' } });
    expect(input.value).toBe('id, ');
    expect(screen.getByTestId('parsed-count').textContent).toBe('1');

    fireEvent.change(input, { target: { value: 'id, status' } });
    expect(input.value).toBe('id, status');
    expect(screen.getByTestId('parsed-count').textContent).toBe('2');

    fireEvent.change(input, { target: { value: 'id, status, ' } });
    expect(input.value).toBe('id, status, ');

    fireEvent.blur(input);
    expect(input.value).toBe('id, status');
  });

  it('adopts external value updates when the list changes outside the input', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <CommaListInput
        aria-label="Keys"
        data-testid="comma-list"
        values={['a']}
        onChange={onChange}
      />,
    );
    const input = screen.getByTestId('comma-list') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'a, ' } });
    expect(input.value).toBe('a, ');

    rerender(
      <CommaListInput
        aria-label="Keys"
        data-testid="comma-list"
        values={['x', 'y']}
        onChange={onChange}
      />,
    );
    expect(input.value).toBe('x, y');
  });
});
