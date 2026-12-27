/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantSettings } from '@foxschema/shared';
import { AssistantSettingsPanel } from './AssistantSettingsPanel';

let stored: AssistantSettings;
const save = vi.fn();
vi.mock('../api/assistantApi', () => ({
  fetchAssistantSettings: async () => stored,
  saveAssistantSettings: (input: unknown) => save(input),
  fetchAssistantStatus: async () => ({ enabled: false, connectionIds: [] }),
  testAssistantKey: async () => ({}),
}));

beforeEach(() => {
  stored = {
    enabled: false,
    hasKey: false,
    model: 'claude-opus-5-6',
    connections: [
      { id: 'a', name: 'shop', dialect: 'postgres', allowed: true },
      { id: 'b', name: 'payroll', dialect: 'mysql', allowed: false },
    ],
  };
  save.mockReset().mockImplementation(async () => (stored = { ...stored, hasKey: true }));
});

describe('AssistantSettingsPanel', () => {
  it('cannot be turned on before there is a key, and forgets the key once saved', async () => {
    render(<AssistantSettingsPanel />);
    const on = (await screen.findByTestId('admin-ai-enabled')) as HTMLInputElement;
    expect(on.disabled).toBe(true);
    const key = screen.getByTestId('admin-ai-key') as HTMLInputElement;
    fireEvent.change(key, { target: { value: 'test-ai-key' } });
    fireEvent.click(screen.getByTestId('admin-ai-key-save'));
    await waitFor(() => expect(on.disabled).toBe(false));
    expect(save).toHaveBeenCalledWith({ apiKey: 'test-ai-key' });
    expect(key.value).toBe('');
  });

  it('allows one more connection without losing the others', async () => {
    render(<AssistantSettingsPanel />);
    fireEvent.click(await screen.findByTestId('admin-ai-connection-b'));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ connectionIds: ['a', 'b'] }));
  });
});
