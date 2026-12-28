/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → AI → Usage: tokens by day, person and model, what they cost by the
 * prices typed in here, and the daily limits.
 */
import React, { useEffect, useState } from 'react';
import {
  ASSISTANT_DAILY_MAX,
  ASSISTANT_DAILY_TOKENS_MAX,
  ASSISTANT_PRICE_MAX,
  ASSISTANT_USAGE_DAYS,
  type AssistantModelChoice,
  type AssistantPrice,
  type AssistantSettings,
  type AssistantSettingsInput,
  type AssistantUsage,
  type AssistantUsageLine,
} from '@foxschema/shared';
import { fetchAssistantUsage } from '../api/assistantApi';
import { buttonCls, cardCls, inputCls, labelCls } from './settingsStyles';

type Save = (input: AssistantSettingsInput, done: string) => Promise<boolean>;

const VIEWS = [
  { id: 'byDay', label: 'Day' },
  { id: 'byPerson', label: 'Person' },
  { id: 'byModel', label: 'Model' },
] as const;

const dollars = (cost: number | null): string => {
  if (cost === null) return '–';
  return cost > 0 && cost < 0.01 ? '< $0.01' : `$${cost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const Line: React.FC<{ line: AssistantUsageLine; strong?: boolean }> = ({ line, strong }) => (
  <tr className={strong ? 'border-t border-slate-700 font-semibold' : undefined}>
    <td className="break-all py-0.5">{line.name}</td>
    <td className="py-0.5 text-right">{line.messages.toLocaleString()}</td>
    <td className="py-0.5 text-right">{line.input.toLocaleString()}</td>
    <td className="py-0.5 text-right">{line.output.toLocaleString()}</td>
    <td className="py-0.5 text-right">{dollars(line.cost)}</td>
  </tr>
);

const FIELDS = [
  { id: 'input', label: 'Read' },
  { id: 'cached', label: 'Read from cache' },
  { id: 'output', label: 'Written' },
] as const;
type Typed = Record<(typeof FIELDS)[number]['id'], string>;
const shown = (price?: AssistantPrice): Typed => ({ input: String(price?.input ?? ''), cached: String(price?.cached ?? ''), output: String(price?.output ?? '') });

const PriceRow: React.FC<{ model: AssistantModelChoice; price?: AssistantPrice; busy: boolean; onSave: Save }> = ({ model, price, busy, onSave }) => {
  const [typed, setTyped] = useState<Typed | null>(null);
  const now = typed ?? shown(price);
  const empty = !now.input && !now.cached && !now.output;
  const save = async () => {
    const next = empty ? null : { input: Number(now.input), output: Number(now.output), ...(now.cached ? { cached: Number(now.cached) } : {}) };
    if (await onSave({ prices: { [model.id]: next } }, next ? `Price of ${model.label} saved.` : `Price of ${model.label} removed.`)) setTyped(null);
  };
  return (
    <tr>
      <td className="break-all py-0.5 pr-2">
        {model.label} <span className="text-slate-500">({model.provider})</span>
      </td>
      {FIELDS.map((f) => (
        <td key={f.id} className="py-0.5 pl-1">
          <input
            type="number"
            min={0}
            max={ASSISTANT_PRICE_MAX}
            step="any"
            data-testid={`admin-ai-price-${f.id}-${model.id}`}
            aria-label={`${f.label}, ${model.label}`}
            value={now[f.id]}
            disabled={busy}
            onChange={(e) => setTyped({ ...now, [f.id]: e.target.value })}
            className={`${inputCls} text-right`}
          />
        </td>
      ))}
      <td className="py-0.5 pl-1 text-right">
        <button
          type="button"
          data-testid={`admin-ai-price-save-${model.id}`}
          className={buttonCls}
          disabled={busy || !typed || (!empty && (!now.input || !now.output))}
          onClick={() => void save()}
        >
          Save
        </button>
      </td>
    </tr>
  );
};

export const AiUsage: React.FC<{ settings: AssistantSettings; busy: boolean; onSave: Save }> = ({ settings, busy, onSave }) => {
  const [days, setDays] = useState<number>(30);
  const [view, setView] = useState<(typeof VIEWS)[number]['id']>('byDay');
  const [usage, setUsage] = useState<AssistantUsage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Limits being typed; saved on leaving the box. */
  const [typed, setTyped] = useState<{ dailyPerPerson?: string; dailyTotal?: string; dailyTokens?: string }>({});

  const { prices } = settings;
  useEffect(() => {
    let current = true;
    fetchAssistantUsage(days)
      .then((u) => {
        if (!current) return;
        setUsage(u);
        setProblem(null);
      })
      .catch((e: unknown) => current && setProblem(e instanceof Error ? e.message : 'Could not load the usage'));
    return () => {
      current = false;
    };
    // A new price changes the costs.
  }, [days, prices]);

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
          if (e.target.value && Number(e.target.value) !== settings[name]) void onSave({ [name]: Number(e.target.value) }, 'Limit saved.');
        }}
        className={`${inputCls} !w-28`}
      />
    </label>
  );

  return (
    <>
      <section className={cardCls}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={labelCls}>Usage by</h3>
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              data-testid={`admin-ai-usage-${v.id}`}
              aria-pressed={view === v.id}
              className={`${buttonCls} ${view === v.id ? '!border-slate-400 !text-white' : ''}`}
              onClick={() => setView(v.id)}
            >
              {v.label}
            </button>
          ))}
          <select data-testid="admin-ai-usage-days" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} className={`${inputCls} ml-auto !w-32`}>
            {ASSISTANT_USAGE_DAYS.map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        </div>
        {problem && (
          <p role="alert" className="text-[11px] text-rose-300">
            {problem}
          </p>
        )}
        {usage && !usage.total && <p className="text-xs text-slate-400">No AI has answered in this time.</p>}
        {usage?.total && (
          <>
            <div className="max-h-72 overflow-auto">
              <table data-testid="admin-ai-usage" className="w-full text-left text-[11px] tabular-nums text-slate-300">
                <thead className="text-slate-500">
                  <tr>
                    <th className="py-0.5 font-normal">{VIEWS.find((v) => v.id === view)!.label}</th>
                    <th className="py-0.5 text-right font-normal">Messages</th>
                    <th className="py-0.5 text-right font-normal">Tokens read</th>
                    <th className="py-0.5 text-right font-normal">Written</th>
                    <th className="py-0.5 text-right font-normal">Cost, about</th>
                  </tr>
                </thead>
                <tbody>
                  {usage[view].map((line) => (
                    <Line key={line.name} line={line} />
                  ))}
                  <Line line={usage.total} strong />
                </tbody>
              </table>
            </div>
            {usage.unpriced.length > 0 && (
              <p data-testid="admin-ai-unpriced" className="text-[11px] text-amber-300">
                Without a price, so not in any cost: {usage.unpriced.join(', ')}.
              </p>
            )}
          </>
        )}
        <p className="text-[11px] text-slate-500">
          For everyone on this Fox, in every workspace. Days are in UTC. The cost is an estimate from the prices below, also for earlier days; the
          bill comes from the AI company.
        </p>
      </section>

      {settings.models.length > 0 && (
        <section className={cardCls}>
          <h3 className={labelCls}>Prices, in US dollars for a million tokens</h3>
          <table className="w-full text-left text-[11px] text-slate-300">
            <thead className="text-slate-500">
              <tr>
                <th className="py-0.5 font-normal">Model</th>
                {FIELDS.map((f) => (
                  <th key={f.id} className="w-24 py-0.5 text-right font-normal">
                    {f.label}
                  </th>
                ))}
                <th className="w-16" />
              </tr>
            </thead>
            <tbody>
              {settings.models.map((m) => (
                <PriceRow key={m.id} model={m} price={prices[m.id]} busy={busy} onSave={onSave} />
              ))}
            </tbody>
          </table>
          <p className="text-[11px] text-slate-500">
            Copy them from the AI company&apos;s price list. Fox does not know them, or when they change. Without a cache price, Fox counts those
            tokens at the full price. Use 0 for an AI on your own machine.
          </p>
        </section>
      )}

      <section className={cardCls}>
        <h3 className={labelCls}>Limits in 24 hours</h3>
        {limitBox('dailyPerPerson', 'Messages of one person', 'admin-ai-limit-person')}
        {limitBox('dailyTotal', 'Messages of everyone together', 'admin-ai-limit-total')}
        {limitBox('dailyTokens', 'Tokens of everyone together', 'admin-ai-limit-tokens')}
        <p data-testid="admin-ai-used" className="text-[11px] text-slate-500">
          In the last 24 hours everyone together used {settings.usedToday.toLocaleString()} messages and{' '}
          {settings.tokensToday.reduce((n, t) => n + t.input + t.output, 0).toLocaleString()} tokens. Allowing or refusing a query counts as a message.
          Also set a spend limit where you get the key.
        </p>
      </section>
    </>
  );
};
