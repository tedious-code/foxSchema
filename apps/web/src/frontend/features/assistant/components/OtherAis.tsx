/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → AI: AIs besides Claude. Any that speaks the OpenAI chat API works,
 * including one on your own machine. A key is write-only, and tied to the
 * address it was saved with: to change either, remove the AI and add it again.
 */
import React, { useState } from 'react';
import type { AssistantProviderInput, AssistantSettings } from '@foxschema/shared';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { findAssistantModels } from '../api/assistantApi';

const PRESETS = [
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { name: 'xAI', baseUrl: 'https://api.x.ai/v1' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { name: 'Ollama', baseUrl: 'http://localhost:11434/v1' },
];
const EMPTY = { name: '', baseUrl: '', apiKey: '', models: '' };
const listed = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean);

interface OtherAisProps {
  others: AssistantSettings['others'];
  busy: boolean;
  inputCls: string;
  buttonCls: string;
  onAdd: (input: AssistantProviderInput) => Promise<boolean>;
  onRemove: (id: string, name: string) => void;
}

export const OtherAis: React.FC<OtherAisProps> = ({ others, busy, inputCls, buttonCls, onAdd, onRemove }) => {
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [found, setFound] = useState<string[] | null>(null);
  const [filter, setFilter] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = listed(form?.models ?? '');

  const find = async () => {
    setProblem(null);
    setFound(null);
    try {
      setFound(await findAssistantModels({ baseUrl: form!.baseUrl, apiKey: form!.apiKey }));
    } catch (e: unknown) {
      setProblem(`${e instanceof Error ? e.message : 'Could not list the models.'} You can also type the model names.`);
    }
  };
  const close = () => {
    setForm(null);
    setFound(null);
    setFilter('');
    setProblem(null);
  };
  const change = (part: Partial<typeof EMPTY>) => setForm({ ...form!, ...part });

  return (
    <>
      {others.length > 0 && (
        <ul className="space-y-1.5">
          {others.map((o) => (
            <li key={o.id} data-testid={`admin-ai-other-${o.id}`} className="flex items-start gap-2 text-xs text-slate-200">
              <span className="min-w-0 flex-1 break-words">
                {o.name} <span className="text-[11px] text-slate-500">{o.baseUrl}</span>
                <span className="block text-[11px] text-slate-400">{o.models.join(', ')}</span>
              </span>
              <button type="button" data-testid={`admin-ai-other-remove-${o.id}`} disabled={busy} className={buttonCls} onClick={() => onRemove(o.id, o.name)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {!form ? (
        <button type="button" data-testid="admin-ai-other-new" disabled={busy} className={buttonCls} onClick={() => setForm(EMPTY)}>
          Add another AI
        </button>
      ) : (
        <form
          className="space-y-2 rounded-md border border-slate-800 p-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void onAdd({ name: form.name, baseUrl: form.baseUrl, apiKey: form.apiKey, models: chosen }).then((ok) => ok && close());
          }}
        >
          <select
            data-testid="admin-ai-other-preset"
            aria-label="Service"
            className={inputCls}
            value={PRESETS.find((p) => p.baseUrl === form.baseUrl)?.name ?? ''}
            onChange={(e) => {
              const preset = PRESETS.find((p) => p.name === e.target.value);
              // The key was typed for the address before.
              change({ name: preset?.name ?? '', baseUrl: preset?.baseUrl ?? '', apiKey: '', models: '' });
              setFound(null);
            }}
          >
            <option value="">Another address</option>
            {PRESETS.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name === 'Ollama' ? 'Ollama, on the machine Fox runs on' : p.name}
              </option>
            ))}
          </select>
          <input data-testid="admin-ai-other-name" aria-label="Name" placeholder="Name people see" value={form.name} onChange={(e) => change({ name: e.target.value })} className={inputCls} />
          <input data-testid="admin-ai-other-url" aria-label="Address" placeholder="https://…/v1" value={form.baseUrl} onChange={(e) => change({ baseUrl: e.target.value })} className={inputCls} />
          <PasswordInput
            data-testid="admin-ai-other-key"
            aria-label="API key"
            autoComplete="off"
            placeholder="API key (empty for a local AI)"
            value={form.apiKey}
            onChange={(e) => change({ apiKey: e.target.value })}
            className={inputCls}
          />
          <div className="flex gap-2">
            <input data-testid="admin-ai-other-models" aria-label="Models" placeholder="Models, separated by commas" value={form.models} onChange={(e) => change({ models: e.target.value })} className={inputCls} />
            <button type="button" data-testid="admin-ai-other-find" disabled={busy || !form.baseUrl.trim()} className={`${buttonCls} shrink-0`} onClick={() => void find()}>
              Find models
            </button>
          </div>
          {found && (
            <div className="space-y-1.5">
              <input data-testid="admin-ai-other-filter" aria-label="Filter models" placeholder={`Filter ${found.length} models`} value={filter} onChange={(e) => setFilter(e.target.value)} className={inputCls} />
              <ul data-testid="admin-ai-other-found" className="max-h-40 overflow-auto">
                {found
                  .filter((m) => m.toLowerCase().includes(filter.trim().toLowerCase()))
                  .map((m) => (
                    <li key={m}>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          data-testid={`admin-ai-other-model-${m}`}
                          checked={chosen.includes(m)}
                          onChange={(e) => change({ models: (e.target.checked ? [...chosen, m] : chosen.filter((c) => c !== m)).join(', ') })}
                        />
                        {m}
                      </label>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          {problem && (
            <p role="alert" className="text-[11px] text-rose-300">
              {problem}
            </p>
          )}
          <div className="flex gap-2">
            <button type="submit" data-testid="admin-ai-other-save" disabled={busy || !form.name.trim() || !form.baseUrl.trim() || chosen.length === 0} className={buttonCls}>
              Add
            </button>
            <button type="button" data-testid="admin-ai-other-cancel" className={buttonCls} onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <p className="text-[11px] text-slate-500">
        The model must be able to use tools. Fox sends this AI what it would send Claude, and bills nothing itself. With an AI on your own machine,
        nothing leaves your network.
      </p>
    </>
  );
};
