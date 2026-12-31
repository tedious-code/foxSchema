/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Step-by-step instructions for creating an AI API key or connecting a free
 * local server (Ollama / LM Studio). Shown in Admin → AI → Providers and in
 * the Ask AI setup modal when no AI provider is configured yet.
 */
import React from 'react';
import { ExternalLink, Terminal } from 'lucide-react';
import { cardCls } from './settingsStyles';

interface ProviderGuide {
  id: string;
  name: string;
  badge?: string;
  url: string;
  step: string;
}

const CLOUD_GUIDES: readonly ProviderGuide[] = [
  {
    id: 'anthropic',
    name: 'Anthropic Console',
    url: 'https://console.anthropic.com/settings/keys',
    step: 'Create an API key and paste it into the Claude section below.',
  },
  {
    id: 'openai',
    name: 'OpenAI Platform',
    url: 'https://platform.openai.com/api-keys',
    step: 'Create a secret key, then click "Add another AI" and choose OpenAI.',
  },
  {
    id: 'gemini',
    name: 'Google AI Studio (Gemini)',
    badge: 'Free tier',
    url: 'https://aistudio.google.com/apikey',
    step: 'Create a Gemini API key, then click "Add another AI" and choose Gemini.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    url: 'https://openrouter.ai/keys',
    step: 'One key for 100+ models — click "Add another AI" and choose OpenRouter.',
  },
];

export const AiKeyGuide: React.FC = () => (
  <details
    data-testid="admin-ai-key-guide"
    className={cardCls}
    open
  >
    <summary className="cursor-pointer select-none text-xs font-bold text-slate-200">
      How to get an API key (or run locally for free)
    </summary>
    <div className="mt-2 space-y-2.5 text-[11px] text-slate-300">
      <ul className="space-y-1.5">
        {CLOUD_GUIDES.map((g) => (
          <li key={g.id} className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
            <a
              href={g.url}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`admin-ai-guide-link-${g.id}`}
              className="inline-flex shrink-0 items-center gap-1 font-semibold text-cyan-300 hover:text-cyan-200 hover:underline"
            >
              {g.name}
              <ExternalLink className="h-3 w-3" />
            </a>
            {g.badge && (
              <span className="inline-flex w-fit shrink-0 rounded-full border border-emerald-500/40 bg-emerald-950/50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                {g.badge}
              </span>
            )}
            <span className="text-slate-400">{g.step}</span>
          </li>
        ))}
      </ul>

      <div
        data-testid="admin-ai-guide-local"
        className="rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-2 space-y-1"
      >
        <div className="flex items-center gap-1.5 font-semibold text-slate-200">
          <Terminal className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
          Local / free: Ollama or LM Studio (no API key needed)
        </div>
        <p className="text-slate-400 leading-snug">
          Click <b className="text-slate-200">Add another AI</b>, leave the API key blank, and point the address at{' '}
          <code className="rounded bg-slate-950 px-1 py-0.5 font-mono text-[10px] text-cyan-300">
            http://localhost:11434/v1
          </code>{' '}
          (Ollama) or{' '}
          <code className="rounded bg-slate-950 px-1 py-0.5 font-mono text-[10px] text-cyan-300">
            http://localhost:1234/v1
          </code>{' '}
          (LM Studio).
        </p>
      </div>
    </div>
  </details>
);
