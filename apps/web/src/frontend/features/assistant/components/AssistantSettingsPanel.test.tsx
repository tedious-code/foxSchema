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
const test = vi.fn();
const usage = vi.fn();
vi.mock('../api/assistantApi', () => ({
  fetchAssistantSettings: async () => stored,
  saveAssistantSettings: (input: unknown) => save(input),
  fetchAssistantStatus: async () => ({ enabled: false, connectionIds: [] }),
  findAssistantModels: async () => ['big', 'tiny'],
  addAssistantProvider: (input: unknown) => add(input),
  removeAssistantProvider: (id: string) => remove(id),
  testAssistantProvider: (id?: string) => test(id),
  fetchAssistantUsage: (days: number) => usage(days),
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
    others: [{ id: 'x1', name: 'Local AI', baseUrl: 'http://localhost:11434/v1', models: ['small'], key: 'saved' }],
    claude: { key: 'saved' },
    services: [{ name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyPage: 'https://platform.openai.com/api-keys' }],
    prices: {},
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
  const line = { name: 'x', messages: 3, input: 1000, cached: 0, output: 50, cost: null };
  usage.mockReset().mockResolvedValue({
    days: 30,
    total: { ...line, name: 'Total' },
    byDay: [{ ...line, name: '2026-12-26' }],
    byPerson: [{ ...line, name: 'ann@example.com', cost: 0.004 }],
    byModel: [{ ...line, name: 'small (Local AI)' }],
    unpriced: ['small (Local AI)'],
  });
  test.mockReset();
  save.mockReset().mockImplementation(async () => (stored = { ...stored, hasKey: true }));
});

const open = async (part: string) => fireEvent.click(await screen.findByTestId(`admin-ai-part-${part}`));

describe('AssistantSettingsPanel', () => {
  it('cannot be turned on before there is a key, and forgets the key once saved', async () => {
    stored = { ...stored, models: [], others: [], claude: { key: 'none' } };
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
    await open('permissions');
    fireEvent.click(await screen.findByTestId('admin-ai-connection-b'));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ connectionIds: ['a', 'b'] }));
  });

  it('saves a daily limit on leaving its box, and only when it changed', async () => {
    render(<AssistantSettingsPanel />);
    await open('usage');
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

  it('gives a mode another model, and shows which modes use an AI', async () => {
    render(<AssistantSettingsPanel />);
    fireEvent.change(await screen.findByTestId('admin-ai-mode-save'), { target: { value: 'x1/small' } });
    await waitFor(() => expect(save).toHaveBeenCalledWith({ modes: { save: 'x1/small' } }));
    expect(screen.getByTestId('admin-ai-provider-claude').textContent).toContain('Standard, Fastest, Save, Deep think');
    expect(screen.getByTestId('admin-ai-provider-x1').textContent).toContain('No mode');
  });

  it('keeps reading rows off until the admin turns it on, and shows who allowed what', async () => {
    render(<AssistantSettingsPanel />);
    await open('permissions');
    const rows = (await screen.findByTestId('admin-ai-rows')) as HTMLInputElement;
    expect(rows.checked).toBe(false);
    fireEvent.click(rows);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ mayAskForRows: true }));
    await open('activity');
    expect((await screen.findByTestId('admin-ai-activity')).textContent).toMatch(/ann@example\.com.*allowed a query.*shop.*1 row sent.*SELECT 1/);
  });

  it('tests one AI, and does not call an unchecked key right', async () => {
    test.mockResolvedValue({ ok: true, notListed: ['small'], keyChecked: false });
    render(<AssistantSettingsPanel />);
    fireEvent.click(await screen.findByTestId('admin-ai-test-x1'));
    const said = await screen.findByTestId('admin-ai-result-x1');
    expect(test).toHaveBeenCalledWith('x1');
    expect(said.textContent).toMatch(/cannot tell whether the key is right.*did not list small/);
    test.mockRejectedValue(new Error('Anthropic did not accept the AI key.'));
    fireEvent.click(screen.getByTestId('admin-ai-test-claude'));
    expect((await screen.findByTestId('admin-ai-result-claude')).textContent).toContain('did not accept');
  });

  it('says when a key cannot be read or an AI is paused', async () => {
    stored = { ...stored, claude: { key: 'saved', pausedSec: 30 }, others: [{ ...stored.others[0]!, key: 'unreadable' }] };
    render(<AssistantSettingsPanel />);
    expect((await screen.findByTestId('admin-ai-provider-claude')).textContent).toContain('next try in 30 s');
    expect(screen.getByTestId('admin-ai-provider-x1').textContent).toContain('Key cannot be read');
    expect(screen.queryByTestId('admin-ai-test-x1')).toBeNull();
  });

  it('shows usage by day, person or model, and names what has no price', async () => {
    render(<AssistantSettingsPanel />);
    await open('usage');
    expect((await screen.findByTestId('admin-ai-usage')).textContent).toContain('2026-12-26');
    fireEvent.click(screen.getByTestId('admin-ai-usage-byPerson'));
    expect(screen.getByTestId('admin-ai-usage').textContent).toMatch(/ann@example\.com.*< \$0\.01/);
    expect(screen.getByTestId('admin-ai-unpriced').textContent).toContain('small (Local AI)');
    fireEvent.change(screen.getByTestId('admin-ai-usage-days'), { target: { value: '7' } });
    await waitFor(() => expect(usage).toHaveBeenLastCalledWith(7));
  });

  it('saves a price only when both parts are there, then counts the cost again', async () => {
    render(<AssistantSettingsPanel />);
    await open('usage');
    const button = (await screen.findByTestId('admin-ai-price-save-x1/small')) as HTMLButtonElement;
    fireEvent.change(screen.getByTestId('admin-ai-price-input-x1/small'), { target: { value: '0' } });
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('admin-ai-price-output-x1/small'), { target: { value: '1.5' } });
    save.mockImplementation(async () => (stored = { ...stored, prices: { 'x1/small': { input: 0, output: 1.5 } } }));
    fireEvent.click(button);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ prices: { 'x1/small': { input: 0, output: 1.5 } } }));
    await waitFor(() => expect(usage).toHaveBeenCalledTimes(2));
  });
});
