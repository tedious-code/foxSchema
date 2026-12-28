/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What Fox itself found risky in SQL, and what to do instead.
 */
import React from 'react';
import { AlertTriangle, OctagonAlert } from 'lucide-react';
import type { AssistantRisk } from '@foxschema/shared';

export const Risks: React.FC<{ risks: readonly AssistantRisk[]; title: string }> = ({ risks, title }) => (
  <section data-testid="sql-ai-risks" aria-label={title} className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-950/20 px-2.5 py-2 text-xs">
    <p className="font-semibold text-slate-200">{title}</p>
    <ul className="space-y-1.5">
      {risks.map((risk, i) => {
        const Icon = risk.severity === 'error' ? OctagonAlert : AlertTriangle;
        return (
          <li key={i} className="flex items-start gap-1.5">
            <Icon
              role="img"
              aria-label={risk.severity === 'error' ? 'High risk' : 'Caution'}
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${risk.severity === 'error' ? 'text-rose-400' : 'text-amber-300'}`}
            />
            <span className="min-w-0 break-words">
              <span className={risk.severity === 'error' ? 'text-rose-300' : 'text-amber-300'}>{risk.message}</span>{' '}
              <span className="text-slate-400">{risk.fix}</span>
            </span>
          </li>
        );
      })}
    </ul>
  </section>
);
