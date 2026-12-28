/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which AI model answers.
 */
import React from 'react';
import type { AssistantStatus } from '@foxschema/shared';

type Models = Pick<AssistantStatus, 'models' | 'defaultModel'>;

export const isKnown = (choice: string, { models }: Pick<AssistantStatus, 'models'>): boolean =>
  models.some((m) => m.id === choice);

/** Default model to select when nothing (or a removed/legacy value) is chosen. */
export const defaultChoice = ({ models, defaultModel }: Models): string =>
  models.some((m) => m.id === defaultModel) ? defaultModel : (models[0]?.id ?? '');

/** Who receives what is sent for the selected model. */
export const providerFor = (choice: string, status: Pick<AssistantStatus, 'models'>): string | null =>
  status.models.find((m) => m.id === choice)?.provider ?? null;

export const AiChoice: React.FC<{ status: Models; value: string; onChange: (choice: string) => void }> = ({ status, value, onChange }) => {
  const selected = status.models.find((m) => m.id === value);
  const providers = [...new Set(status.models.map((m) => m.provider))];
  const groupByProvider = providers.length > 1;
  return (
    <label className="flex items-center gap-2 text-[11px] text-slate-500">
      <select
        data-testid="sql-ai-choice"
        aria-label="AI model"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 max-w-[60%] rounded-md border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-slate-300 outline-none accent-focus"
      >
        {groupByProvider
          ? providers.map((provider) => (
              <optgroup key={provider} label={provider}>
                {status.models
                  .filter((m) => m.provider === provider)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
              </optgroup>
            ))
          : status.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
      </select>
      <span data-testid="sql-ai-choice-note" className="min-w-0 truncate">
        {selected?.provider ?? ''}
      </span>
    </label>
  );
};
