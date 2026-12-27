/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which AI answers: a mode, or one model of any connected AI.
 */
import React from 'react';
import { ASSISTANT_MODES, type AssistantStatus } from '@foxschema/shared';

type Models = Pick<AssistantStatus, 'models' | 'modes'>;

export const isKnown = (choice: string, { models }: Pick<AssistantStatus, 'models'>): boolean =>
  ASSISTANT_MODES.some((m) => m.id === choice) || models.some((m) => m.id === choice);

/** The models a choice may use. Auto may use three. */
function modelsFor(choice: string, { models, modes }: Models) {
  const ids =
    choice === 'auto' ? [modes.save, modes.standard, modes.deep] : [choice in modes ? modes[choice as keyof typeof modes] : choice];
  return models.filter((m) => ids.includes(m.id));
}

/** Who may receive what is sent. */
export const providersFor = (choice: string, status: Models): string[] => [...new Set(modelsFor(choice, status).map((m) => m.provider))];

export const AiChoice: React.FC<{ status: Models; value: string; onChange: (choice: string) => void }> = ({ status, value, onChange }) => {
  const mode = ASSISTANT_MODES.find((m) => m.id === value);
  const used = modelsFor(value, status);
  const providers = [...new Set(status.models.map((m) => m.provider))];
  return (
    <label className="flex items-center gap-2 text-[11px] text-slate-500">
      <select
        data-testid="sql-ai-choice"
        aria-label="AI mode or model"
        title={mode?.note}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 max-w-[60%] rounded-md border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-slate-300 outline-none accent-focus"
      >
        <optgroup label="Mode">
          {ASSISTANT_MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </optgroup>
        {providers.map((provider) => (
          <optgroup key={provider} label={provider}>
            {status.models
              .filter((m) => m.provider === provider)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      <span data-testid="sql-ai-choice-note" className="min-w-0 truncate" title={mode?.note}>
        {!mode ? used[0]?.provider : mode.id === 'auto' ? 'Fox picks for each message' : used[0]?.label}
      </span>
    </label>
  );
};
