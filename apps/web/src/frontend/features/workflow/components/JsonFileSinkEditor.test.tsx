/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_JSON_SINK_MAX_BYTES,
  JsonFileSinkEditor,
  MAX_JSON_SINK_MAX_BYTES,
} from './JsonFileSinkEditor';

describe('JsonFileSinkEditor', () => {
  it('configures path, format, mode, and comma-separated fields allowlist', () => {
    const onConfigChange = vi.fn();
    render(
      <JsonFileSinkEditor
        pipeId="json_out_1"
        config={{ path: 'out.ndjson', format: 'ndjson', mode: 'overwrite' }}
        onConfigChange={onConfigChange}
      />,
    );

    expect(screen.queryByTestId('workflow-json-sink-pretty')).toBeNull();
    expect(screen.queryByTestId('workflow-json-sink-mode-hint')).toBeNull();

    fireEvent.change(screen.getByTestId('workflow-json-sink-path'), {
      target: { value: 'exports/orders.ndjson' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'exports/orders.ndjson' }),
    );

    fireEvent.change(screen.getByTestId('workflow-json-sink-mode'), {
      target: { value: 'append' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'append' }),
    );

    const fieldsInput = screen.getByTestId('workflow-json-sink-fields');
    fireEvent.change(fieldsInput, { target: { value: 'id, customer, ' } });
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ fields: ['id', 'customer'] }),
    );

    // Clearing fields omits the key rather than emitting an invalid empty array
    fireEvent.change(fieldsInput, { target: { value: '   ' } });
    const lastCall = onConfigChange.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(lastCall.fields).toBeUndefined();
  });

  it('auto-switches mode to overwrite when switching from ndjson+append to array format', () => {
    const onConfigChange = vi.fn();
    const { rerender } = render(
      <JsonFileSinkEditor
        pipeId="json_out_1"
        config={{ path: 'out.ndjson', format: 'ndjson', mode: 'append' }}
        onConfigChange={onConfigChange}
      />,
    );

    fireEvent.change(screen.getByTestId('workflow-json-sink-format'), {
      target: { value: 'array' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ format: 'array', mode: 'overwrite' }),
    );

    rerender(
      <JsonFileSinkEditor
        pipeId="json_out_1"
        config={{ path: 'out.json', format: 'array', mode: 'overwrite', pretty: false }}
        onConfigChange={onConfigChange}
      />,
    );

    const modeSelect = screen.getByTestId('workflow-json-sink-mode') as HTMLSelectElement;
    const appendOption = Array.from(modeSelect.options).find((o) => o.value === 'append');
    expect(appendOption?.disabled).toBe(true);
    expect(screen.getByTestId('workflow-json-sink-mode-hint')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-json-sink-pretty'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ pretty: true }),
    );
  });

  it('clamps maxBytes on blur rather than mid-typing', () => {
    const onConfigChange = vi.fn();
    render(
      <JsonFileSinkEditor
        pipeId="json_out_1"
        config={{ path: 'out.ndjson', format: 'ndjson', mode: 'overwrite' }}
        onConfigChange={onConfigChange}
      />,
    );

    const maxBytesInput = screen.getByTestId(
      'workflow-json-sink-max-bytes',
    ) as HTMLInputElement;

    // Mid-typing an out-of-range value should not immediately emit clamped config
    fireEvent.change(maxBytesInput, { target: { value: '999999999999' } });
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(maxBytesInput.value).toBe('999999999999');

    // Blur clamps to MAX_JSON_SINK_MAX_BYTES
    fireEvent.blur(maxBytesInput);
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ maxBytes: MAX_JSON_SINK_MAX_BYTES }),
    );

    // Clearing and blurring restores default 50 MB
    fireEvent.change(maxBytesInput, { target: { value: '' } });
    fireEvent.blur(maxBytesInput);
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ maxBytes: DEFAULT_JSON_SINK_MAX_BYTES }),
    );
  });
});
