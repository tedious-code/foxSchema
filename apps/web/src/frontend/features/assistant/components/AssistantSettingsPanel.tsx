/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → AI: the on switch, and four parts: the AIs, what they use and cost,
 * what they may do, and the record.
 */
import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { AssistantSettings, AssistantSettingsInput } from '@foxschema/shared';
import { AiProviders } from './AiProviders';
import { AiUsage } from './AiUsage';
import { AssistantActivityList } from './AssistantActivityList';
import { cardCls, labelCls } from './settingsStyles';
import { addAssistantProvider, fetchAssistantSettings, removeAssistantProvider, saveAssistantSettings } from '../api/assistantApi';
import { useAssistant } from '../state/assistantStore';

const PARTS = [
  { id: 'providers', label: 'Providers' },
  { id: 'usage', label: 'Usage and cost' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'activity', label: 'Activity' },
] as const;

export const AssistantSettingsPanel: React.FC<{ initialPart?: (typeof PARTS)[number]['id'] }> = ({
  initialPart = 'providers',
}) => {
  const [settings, setSettings] = useState<AssistantSettings | null>(null);
  const [part, setPart] = useState<(typeof PARTS)[number]['id']>(initialPart);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPart(initialPart);
  }, [initialPart]);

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
    store(() => saveAssistantSettings(input), done);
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

      <div role="tablist" className="flex flex-wrap gap-1">
        {PARTS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            data-testid={`admin-ai-part-${p.id}`}
            aria-selected={part === p.id}
            className={`rounded-md px-2.5 py-1 text-xs ${part === p.id ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}
            onClick={() => {
              setPart(p.id);
              setNotice(null);
              setError(null);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      {part === 'providers' && (
        <AiProviders
          settings={settings}
          busy={busy}
          onSave={save}
          onAdd={(input) => store(() => addAssistantProvider(input), `${input.name.trim()} added.`)}
          onRemove={(id, name) => void store(() => removeAssistantProvider(id), `${name} removed, with its key.`)}
        />
      )}

      {part === 'usage' && <AiUsage settings={settings} busy={busy} onSave={save} />}

      {part === 'permissions' && (
        <>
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
              it, whatever they hold and wherever they came from. It counts against the limits under Usage and cost, for the
              person who let workflows use the connection.
            </p>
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
        </>
      )}

      {part === 'activity' && (
          <section className={cardCls}>
            <h3 className={labelCls}>What it was asked and allowed</h3>
            <AssistantActivityList />
          </section>
      )}
    </div>
  );
};
