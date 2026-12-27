/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → AI: turn the assistant on, give it a key and a model, and choose the
 * connections it may be asked about. The key is write-only.
 */
import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ASSISTANT_MODELS, type AssistantSettings, type AssistantSettingsInput } from '@foxschema/shared';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { fetchAssistantSettings, saveAssistantSettings, testAssistantKey } from '../api/assistantApi';
import { useAssistant } from '../state/assistantStore';

const inputCls =
  'w-full rounded-md border border-slate-800 bg-slate-950 px-2 py-1.5 text-xs outline-none accent-focus disabled:opacity-60';
const labelCls = 'block text-[10px] font-semibold uppercase tracking-wider text-slate-400';
const buttonCls =
  'rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white accent-focus disabled:opacity-40';
const cardCls = 'rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-2';

export const AssistantSettingsPanel: React.FC = () => {
  const [settings, setSettings] = useState<AssistantSettings | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchAssistantSettings()
      .then(setSettings)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the AI settings'));
  }, []);

  const run = async (action: () => Promise<void>, done: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };
  const save = (input: AssistantSettingsInput, done: string) =>
    run(async () => {
      setSettings(await saveAssistantSettings(input));
      if (input.apiKey !== undefined) setApiKey('');
      // The editor's button follows at once.
      void useAssistant.getState().load();
    }, done);

  if (!settings) {
    return (
      <div role={error ? 'alert' : undefined} className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
        {error ?? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </>
        )}
      </div>
    );
  }

  const allowedIds = settings.connections.filter((c) => c.allowed).map((c) => c.id);
  const allow = (id: string, on: boolean, name: string) =>
    void save(
      { connectionIds: on ? [...allowedIds, id] : allowedIds.filter((x) => x !== id) },
      on ? `The AI may now use ${name}.` : `The AI may no longer use ${name}.`
    );
  const model = ASSISTANT_MODELS.find((m) => m.id === settings.model);

  return (
    <div data-testid="admin-ai-settings" className="space-y-4">
      {(error || notice) && (
        <div className="sticky top-0 z-10">
          {error ? (
            <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-950 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          ) : (
            <div role="status" className="rounded-md border border-emerald-500/40 bg-emerald-950 px-3 py-2 text-xs text-emerald-200">
              {notice}
            </div>
          )}
        </div>
      )}

      <section className={cardCls}>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-200">
          <input
            type="checkbox"
            data-testid="admin-ai-enabled"
            checked={settings.enabled}
            disabled={busy || !settings.hasKey}
            onChange={(e) => void save({ enabled: e.target.checked }, e.target.checked ? 'The AI assistant is on.' : 'The AI assistant is off.')}
          />
          AI assistant in the SQL Editor
        </label>
        <p className="text-[11px] leading-snug text-slate-400">
          It writes, explains and fixes SQL. It cannot run anything: a person reviews each draft and runs it. Fox sends
          Anthropic the question, the SQL, any error message, and the names, types and keys of the tables. It never sends
          rows from your tables.
        </p>
        {!settings.hasKey && <p className="text-[11px] text-amber-300">Add an API key below to turn it on.</p>}
      </section>

      <section className={cardCls}>
        <label htmlFor="admin-ai-key" className={labelCls}>
          Claude API key
        </label>
        <div className="flex gap-2">
          <div className="flex-1">
            <PasswordInput
              id="admin-ai-key"
              data-testid="admin-ai-key"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={settings.hasKey ? 'Saved. Type a new key to replace it' : 'Paste your key'}
              className={inputCls}
            />
          </div>
          <button
            type="button"
            data-testid="admin-ai-key-save"
            className={buttonCls}
            disabled={busy || !apiKey.trim()}
            onClick={() => void save({ apiKey }, 'Key saved.')}
          >
            Save
          </button>
          {settings.hasKey && (
            <>
              <button
                type="button"
                data-testid="admin-ai-key-test"
                className={buttonCls}
                disabled={busy}
                onClick={() => void run(async () => void (await testAssistantKey()), 'The key works with this model.')}
              >
                Test
              </button>
              <button
                type="button"
                data-testid="admin-ai-key-remove"
                className={buttonCls}
                disabled={busy}
                onClick={() => void save({ apiKey: '' }, 'Key removed. The AI assistant is off.')}
              >
                Remove
              </button>
            </>
          )}
        </div>
        <p className="text-[11px] text-slate-500">
          Create one in the{' '}
          <a
            data-testid="admin-ai-key-link"
            href="https://platform.claude.com/settings/keys"
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-slate-300"
          >
            Claude Console
          </a>
          . Anthropic bills its owner for everyone&apos;s questions. Fox stores it encrypted and never shows it again.
        </p>
      </section>

      <section className={cardCls}>
        <label htmlFor="admin-ai-model" className={labelCls}>
          Model
        </label>
        <select
          id="admin-ai-model"
          data-testid="admin-ai-model"
          value={settings.model}
          disabled={busy}
          onChange={(e) => void save({ model: e.target.value }, 'Model saved.')}
          className={inputCls}
        >
          {ASSISTANT_MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        {model && <p className="text-[11px] text-slate-500">{model.note}</p>}
      </section>

      <section className={cardCls}>
        <h3 className={labelCls}>Connections it may use</h3>
        {settings.connections.length === 0 ? (
          <p className="text-xs text-slate-400">This workspace has no saved SQL connection yet.</p>
        ) : (
          <ul className="space-y-1">
            {settings.connections.map((c) => (
              <li key={c.id}>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    data-testid={`admin-ai-connection-${c.id}`}
                    checked={c.allowed}
                    disabled={busy}
                    onChange={(e) => allow(c.id, e.target.checked, c.name)}
                  />
                  {c.name}
                  <span className="text-[10px] uppercase text-slate-500">{c.dialect}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[11px] text-slate-500">
          For the workspace you are in. A new connection stays off until you allow it.
        </p>
      </section>
    </div>
  );
};
