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
const add = vi.fn();
const remove = vi.fn();
vi.mock('../api/assistantApi', () => ({
  fetchAssistantSettings: async () => stored,
  saveAssistantSettings: (input: unknown) => save(input),
  fetchAssistantStatus: async () => ({ enabled: false, connectionIds: [] }),
  findAssistantModels: async () => ['big', 'tiny'],
  addAssistantProvider: (input: unknown) => add(input),
  removeAssistantProvider: (id: string) => remove(id),
  testAssistantKey: async () => ({}),
  fetchAssistantActivity: async () => [
    { id: '1', at: '2026-12-26T10:00:00Z', userEmail: 'ann@example.com', connectionName: 'shop', action: 'approved', sql: 'SELECT 1', detail: '1 row sent.', model: 'M', inputTokens: 1, outputTokens: 2 },
  ],
}));

beforeEach(() => {
  stored = {
    enabled: false,
    hasKey: false,
    model: 'claude-opus-5-6',
    mayAskForRows: false,
  workflowsMaySend: false,
    dailyPerPerson: 100,
    dailyTotal: 500,
    usedToday: 12,
    dailyTokens: 5_000_000,
    tokensToday: [{ model: 'Claude Haiku 5.5 (Anthropic)', messages: 3, input: 1000, output: 50 }],
    others: [{ id: 'x1', name: 'Local AI', baseUrl: 'http://localhost:11434/v1', models: ['small'] }],
    models: [
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', provider: 'Anthropic' },
      { id: 'x1/small', label: 'small', provider: 'Local AI' },
    ],
    modes: { fast: 'claude-opus-5-6', save: 'claude-opus-5-6', deep: 'claude-opus-5-6' },
    connections: [
      { id: 'a', name: 'shop', dialect: 'postgres', allowed: true },
      { id: 'b', name: 'payroll', dialect: 'mysql', allowed: false },
    ],
  };
  save.mockReset().mockImplementation(async () => (stored = { ...stored, hasKey: true }));
});

describe('AssistantSettingsPanel', () => {
  it('cannot be turned on before there is a key, and forgets the key once saved', async () => {
    stored = { ...stored, models: [], others: [] };
    save.mockImplementation(async () => ({ ...stored, hasKey: true, models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6', provider: 'Anthropic' }] }));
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

  it('saves a daily limit on leaving its box, and only when it changed', async () => {
    render(<AssistantSettingsPanel />);
    const box = await screen.findByTestId('admin-ai-limit-person');
    fireEvent.blur(box);
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '20' } });
    fireEvent.blur(box);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ dailyPerPerson: 20 }));
    expect(screen.getByTestId('admin-ai-used').textContent).toContain('12 messages');
  });

  it('adds another AI with the models found, then forgets its key', async () => {
    add.mockResolvedValue(stored);
    render(<AssistantSettingsPanel />);
    fireEvent.click(await screen.findByTestId('admin-ai-other-new'));
    fireEvent.change(screen.getByTestId('admin-ai-other-key'), { target: { value: 'typed-before' } });
    fireEvent.change(screen.getByTestId('admin-ai-other-preset'), { target: { value: 'OpenAI' } });
    // A key typed for one address does not go to the next.
    expect((screen.getByTestId('admin-ai-other-key') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByTestId('admin-ai-other-key'), { target: { value: 'k' } });
    fireEvent.click(screen.getByTestId('admin-ai-other-find'));
    fireEvent.click(await screen.findByTestId('admin-ai-other-model-tiny'));
    fireEvent.click(screen.getByTestId('admin-ai-other-save'));
    await waitFor(() => expect(add).toHaveBeenCalledWith({ name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', models: ['tiny'] }));
    await waitFor(() => expect(screen.queryByTestId('admin-ai-other-key')).toBeNull());
  });

  it('gives a mode another model, and shows the tokens used', async () => {
    render(<AssistantSettingsPanel />);
    fireEvent.change(await screen.findByTestId('admin-ai-mode-save'), { target: { value: 'x1/small' } });
    await waitFor(() => expect(save).toHaveBeenCalledWith({ modes: { save: 'x1/small' } }));
    expect(screen.getByTestId('admin-ai-tokens').textContent).toContain((1000).toLocaleString());
  });

  it('keeps reading rows off until the admin turns it on, and shows who allowed what', async () => {
    render(<AssistantSettingsPanel />);
    const rows = (await screen.findByTestId('admin-ai-rows')) as HTMLInputElement;
    expect(rows.checked).toBe(false);
    fireEvent.click(rows);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ mayAskForRows: true }));
    expect((await screen.findByTestId('admin-ai-activity')).textContent).toMatch(/ann@example\.com.*allowed a query.*shop.*1 row sent.*SELECT 1/);
  });
});
