/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → AI → Providers: each AI with its key's state, its models, the modes
 * that use it and a free connection test, and the model behind each mode.
 */
import React, { useState } from 'react';
import {
  ASSISTANT_MODELS,
  ASSISTANT_MODES,
  CLAUDE_PROVIDER,
  type AssistantProviderInput,
  type AssistantKeyState,
  type AssistantSettings,
  type AssistantSettingsInput,
  type AssistantTest,
} from '@foxschema/shared';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { testAssistantProvider } from '../api/assistantApi';
import { AddAi } from './AddAi';
import { buttonCls, cardCls, inputCls, labelCls } from './settingsStyles';

interface AiCardProps {
  /** Empty for Claude. */
  id: string;
  name: string;
  address?: string;
  /** What the key's state means for this AI. */
  state: string;
  good: boolean;
  pausedSec?: number;
  models: string[];
  usedFor: string[];
  busy: boolean;
  onRemove?: () => void;
  children?: React.ReactNode;
}

function verdict({ notListed, keyChecked }: AssistantTest, needsKey: boolean): string {
  const parts = [needsKey && !keyChecked ? 'It answers. It lists its models without a key too, so this cannot tell whether the key is right.' : 'It works.'];
  if (notListed.length) parts.push(`It did not list ${notListed.join(', ')}, so check those names.`);
  return parts.join(' ');
}

const AiCard: React.FC<AiCardProps> = ({ id, name, address, state, good, pausedSec, models, usedFor, busy, onRemove, children }) => {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ text: string; ok: boolean } | null>(null);
  const testId = id || 'claude';
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const found = await testAssistantProvider(id || undefined);
      setResult({ text: verdict(found, state === 'Key saved'), ok: found.notListed.length === 0 });
    } catch (e: unknown) {
      setResult({ text: e instanceof Error ? e.message : 'The test failed.', ok: false });
    } finally {
      setTesting(false);
    }
  };
  return (
    <li data-testid={`admin-ai-provider-${testId}`} className={cardCls}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-bold text-slate-200">{name}</h3>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] ${good ? 'border-emerald-500/40 text-emerald-300' : 'border-amber-500/40 text-amber-300'}`}
        >
          {state}
        </span>
        {!!pausedSec && (
          <span className="rounded-full border border-rose-500/40 px-2 py-0.5 text-[10px] text-rose-300">Not answering, next try in {pausedSec} s</span>
        )}
        <span className="ml-auto flex gap-2">
          {good && (
            <button type="button" data-testid={`admin-ai-test-${testId}`} disabled={busy || testing} className={buttonCls} onClick={() => void test()}>
              {testing ? 'Testing…' : 'Test'}
            </button>
          )}
          {onRemove && (
            <button type="button" data-testid={`admin-ai-remove-${testId}`} disabled={busy} className={buttonCls} onClick={onRemove}>
              Remove
            </button>
          )}
        </span>
      </div>
      {result && (
        <p role={result.ok ? 'status' : 'alert'} data-testid={`admin-ai-result-${testId}`} className={`text-[11px] ${result.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
          {result.text}
        </p>
      )}
      <dl className="grid grid-cols-[5rem_1fr] gap-x-2 gap-y-0.5 text-[11px] text-slate-300 [&_dd]:min-w-0 [&_dd]:break-words [&_dt]:text-slate-500">
        {address && (
          <>
            <dt>Address</dt>
            <dd>{address}</dd>
          </>
        )}
        <dt>Models</dt>
        <dd>{models.join(', ')}</dd>
        <dt>Used for</dt>
        <dd>{usedFor.length ? usedFor.join(', ') : 'No mode. People can still pick its models.'}</dd>
      </dl>
      {children}
    </li>
  );
};

const OTHER_KEY: Record<AssistantKeyState, string> = { saved: 'Key saved', none: 'No key', unreadable: 'Key cannot be read' };

interface AiProvidersProps {
  settings: AssistantSettings;
  busy: boolean;
  onSave: (input: AssistantSettingsInput, done: string) => Promise<boolean>;
  onAdd: (input: AssistantProviderInput) => Promise<boolean>;
  onRemove: (id: string, name: string) => void;
}

export const AiProviders: React.FC<AiProvidersProps> = ({ settings, busy, onSave, onAdd, onRemove }) => {
  const [apiKey, setApiKey] = useState('');
  const { claude, others, models, modes } = settings;
  const routes = [
    { id: 'admin-ai-model', label: 'Standard', model: settings.model, input: (id: string): AssistantSettingsInput => ({ model: id }) },
    ...ASSISTANT_MODES.flatMap((m) =>
      m.id === 'auto' ? [] : [{ id: `admin-ai-mode-${m.id}`, label: m.label, model: modes[m.id], input: (id: string): AssistantSettingsInput => ({ modes: { [m.id]: id } }) }]
    ),
  ];
  const usedFor = (provider: string) => routes.filter((r) => models.find((m) => m.id === r.model)?.provider === provider).map((r) => r.label);
  const standard = ASSISTANT_MODELS.find((m) => m.id === settings.model);

  return (
    <>
      <ul className="space-y-3">
        <AiCard
          id=""
          name="Claude"
          state={claude.key === 'none' ? 'Not set up' : OTHER_KEY[claude.key]}
          good={claude.key === 'saved'}
          pausedSec={claude.pausedSec}
          models={ASSISTANT_MODELS.map((m) => m.label)}
          usedFor={usedFor(CLAUDE_PROVIDER)}
          busy={busy}
          onRemove={
            claude.key === 'none'
              ? undefined
              : () => void onSave({ apiKey: '' }, others.length ? 'Key removed.' : 'Key removed. The AI assistant is off.')
          }
        >
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void onSave({ apiKey }, 'Key saved.').then((ok) => ok && setApiKey(''));
            }}
          >
            <div className="flex-1">
              <PasswordInput
                data-testid="admin-ai-key"
                aria-label="Claude API key"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={claude.key === 'saved' ? 'Type a new key to replace the saved one' : 'Paste your key'}
                className={inputCls}
              />
            </div>
            <button type="submit" data-testid="admin-ai-key-save" className={buttonCls} disabled={busy || !apiKey.trim()}>
              Save
            </button>
          </form>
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
        </AiCard>
        {others.map((o) => (
          <AiCard
            key={o.id}
            id={o.id}
            name={o.name}
            address={o.baseUrl}
            state={OTHER_KEY[o.key ?? 'saved']}
            good={o.key !== 'unreadable'}
            pausedSec={o.pausedSec}
            models={o.models}
            usedFor={usedFor(o.name)}
            busy={busy}
            onRemove={() => onRemove(o.id, o.name)}
          >
            {o.key === 'unreadable' && (
              <p className="text-[11px] text-amber-300">The key was saved under another Fox install&apos;s encryption key. Remove this AI and add it again.</p>
            )}
          </AiCard>
        ))}
      </ul>

      <section className={cardCls}>
        <AddAi services={settings.services} busy={busy} inputCls={inputCls} buttonCls={buttonCls} onAdd={onAdd} />
      </section>

      {models.length > 0 && (
        <section className={cardCls}>
          <h3 className={labelCls}>Model for each mode</h3>
          {routes.map((r) => (
            <label key={r.id} className="flex items-center justify-between gap-3 text-xs text-slate-200">
              {r.label}
              <select data-testid={r.id} value={r.model} disabled={busy} onChange={(e) => void onSave(r.input(e.target.value), 'Model saved.')} className={`${inputCls} !w-64`}>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.provider})
                  </option>
                ))}
              </select>
            </label>
          ))}
          <p className="text-[11px] text-slate-500">
            Auto uses Save, Standard or Deep think, by the message. People can also pick one model themselves. A chat never moves to another
            company&apos;s AI, also not when its own is not answering.
            {standard && ` ${standard.label}: ${standard.note}`}
          </p>
        </section>
      )}
    </>
  );
};
