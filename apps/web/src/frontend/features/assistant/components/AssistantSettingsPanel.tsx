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
import { ASSISTANT_DAILY_MAX, ASSISTANT_DAILY_TOKENS_MAX, ASSISTANT_MODELS, ASSISTANT_MODES, type AssistantSettings, type AssistantSettingsInput } from '@foxschema/shared';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { AssistantActivityList } from './AssistantActivityList';
import { OtherAis } from './OtherAis';
import { addAssistantProvider, fetchAssistantSettings, removeAssistantProvider, saveAssistantSettings, testAssistantKey } from '../api/assistantApi';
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
  /** Limits being typed; saved on leaving the box. */
  const [typed, setTyped] = useState<{ dailyPerPerson?: string; dailyTotal?: string; dailyTokens?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchAssistantSettings()
      .then(setSettings)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the AI settings'));
  }, []);

  const run = async (action: () => Promise<void>, done: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      return true;
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not save');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = (input: AssistantSettingsInput, done: string) =>
    store(async () => {
      const saved = await saveAssistantSettings(input);
      if (input.apiKey !== undefined) setApiKey('');
      return saved;
    }, done);
  const store = (change: () => Promise<AssistantSettings>, done: string) =>
    run(async () => {
      setSettings(await change());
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
  const limitBox = (name: 'dailyPerPerson' | 'dailyTotal' | 'dailyTokens', label: string, testId: string) => (
    <label className="flex items-center justify-between gap-3 text-xs text-slate-200">
      {label}
      <input
        type="number"
        min={1}
        max={name === 'dailyTokens' ? ASSISTANT_DAILY_TOKENS_MAX : ASSISTANT_DAILY_MAX}
        data-testid={testId}
        value={typed[name] ?? settings[name]}
        disabled={busy}
        onChange={(e) => setTyped({ ...typed, [name]: e.target.value })}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        onBlur={(e) => {
          setTyped({ ...typed, [name]: undefined });
          if (e.target.value && Number(e.target.value) !== settings[name]) void save({ [name]: Number(e.target.value) }, 'Limit saved.');
        }}
        className={`${inputCls} !w-28`}
      />
    </label>
  );
  const modelBox = (label: string, testId: string, value: string, input: (id: string) => AssistantSettingsInput) => (
    <label className="flex items-center justify-between gap-3 text-xs text-slate-200">
      {label}
      <select data-testid={testId} value={value} disabled={busy} onChange={(e) => void save(input(e.target.value), 'Model saved.')} className={`${inputCls} !w-64`}>
        {settings.models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label} ({m.provider})
          </option>
        ))}
      </select>
    </label>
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
            disabled={busy || settings.models.length === 0}
            onChange={(e) => void save({ enabled: e.target.checked }, e.target.checked ? 'The AI assistant is on.' : 'The AI assistant is off.')}
          />
          AI assistant in the SQL Editor
        </label>
        <p className="text-[11px] leading-snug text-slate-400">
          A chat that writes, explains and fixes SQL. It cannot change your data: a person reviews each draft and runs it.
          Fox sends the AI the messages, the SQL and errors people add, and the names, types and keys of the tables.
        </p>
        {settings.models.length === 0 && <p className="text-[11px] text-amber-300">Add an API key below to turn it on.</p>}
      </section>

      <section className={cardCls}>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-200">
          <input
            type="checkbox"
            data-testid="admin-ai-rows"
            checked={settings.mayAskForRows}
            disabled={busy}
            onChange={(e) =>
              void save(
                { mayAskForRows: e.target.checked },
                e.target.checked ? 'The AI may now ask to read rows.' : 'The AI may no longer ask to read rows.'
              )
            }
          />
          Let the AI ask to read rows
        </label>
        <p className="text-[11px] leading-snug text-slate-400">
          Off, the chat never sends a row to an AI. On, the AI may show a person one SELECT at a time and ask to run it. Each one
          needs that person&apos;s click, runs once, and sends at most 50 rows. A chat keeps the setting it began with, but
          turning this off stops new queries at once.
        </p>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-200">
          <input
            type="checkbox"
            data-testid="admin-ai-workflows"
            checked={settings.workflowsMaySend}
            disabled={busy}
            onChange={(e) =>
              void save(
                { workflowsMaySend: e.target.checked },
                e.target.checked ? 'Workflows may now send records to the AI.' : 'Workflows may no longer send records to the AI.'
              )
            }
          />
          Let workflows send records to the AI
        </label>
        <p className="text-[11px] leading-snug text-slate-400">
          For the Ask AI step. Nobody is asked while a workflow runs: each run sends up to 50 records of the step before
          it, whatever they hold and wherever they came from. It counts against the limits below, for the person who let
          workflows use the connection.
        </p>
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
                onClick={() => void save({ apiKey: '' }, settings.others.length ? 'Key removed.' : 'Key removed. The AI assistant is off.')}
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
        <h3 className={labelCls}>Other AIs</h3>
        <OtherAis
          others={settings.others}
          busy={busy}
          inputCls={inputCls}
          buttonCls={buttonCls}
          onAdd={(input) => store(() => addAssistantProvider(input), `${input.name.trim()} added.`)}
          onRemove={(id, name) => void store(() => removeAssistantProvider(id), `${name} removed, with its key.`)}
        />
      </section>

      {settings.models.length > 0 && (
        <section className={cardCls}>
          <h3 className={labelCls}>Model for each mode</h3>
          {modelBox('Standard', 'admin-ai-model', settings.model, (id) => ({ model: id }))}
          {ASSISTANT_MODES.map((m) =>
            m.id === 'auto' ? null : (
              <React.Fragment key={m.id}>{modelBox(m.label, `admin-ai-mode-${m.id}`, settings.modes[m.id], (id) => ({ modes: { [m.id]: id } }))}</React.Fragment>
            )
          )}
          <p className="text-[11px] text-slate-500">
            Auto uses Save, Standard or Deep think, by the message. People can also pick one model themselves.
            {model && ` ${model.label}: ${model.note}`}
          </p>
        </section>
      )}

      <section className={cardCls}>
        <h3 className={labelCls}>Limits in 24 hours</h3>
        {limitBox('dailyPerPerson', 'Messages of one person', 'admin-ai-limit-person')}
        {limitBox('dailyTotal', 'Messages of everyone together', 'admin-ai-limit-total')}
        {limitBox('dailyTokens', 'Tokens of everyone together', 'admin-ai-limit-tokens')}
        <p data-testid="admin-ai-used" className="text-[11px] text-slate-500">
          {settings.usedToday.toLocaleString()} messages used by everyone in the last 24 hours. Allowing or refusing a query counts too. Also set a
          spend limit where you get the key.
        </p>
        {settings.tokensToday.length > 0 && (
          <table data-testid="admin-ai-tokens" className="w-full text-left text-[11px] tabular-nums text-slate-300">
            <thead className="text-slate-500">
              <tr>
                <th className="py-0.5 font-normal">Model</th>
                <th className="py-0.5 text-right font-normal">Messages</th>
                <th className="py-0.5 text-right font-normal">Tokens read</th>
                <th className="py-0.5 text-right font-normal">Written</th>
              </tr>
            </thead>
            <tbody>
              {settings.tokensToday.map((t) => (
                <tr key={t.model}>
                  <td className="py-0.5">{t.model}</td>
                  <td className="py-0.5 text-right">{t.messages.toLocaleString()}</td>
                  <td className="py-0.5 text-right">{t.input.toLocaleString()}</td>
                  <td className="py-0.5 text-right">{t.output.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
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

      <section className={cardCls}>
        <h3 className={labelCls}>What it was asked and allowed</h3>
        <AssistantActivityList />
      </section>
    </div>
  );
};
