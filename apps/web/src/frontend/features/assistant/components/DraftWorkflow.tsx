/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A workflow the AI drafted and Fox checked. It is on screen in full, with its
 * SQL, before it reaches the designer; there it is unsaved, and nothing runs.
 */
import React, { useState } from 'react';
import { AlertTriangle, Workflow } from 'lucide-react';
import type { AssistantItem } from '@foxschema/shared';

export const DraftWorkflow: React.FC<{
  item: Extract<AssistantItem, { kind: 'workflow' }>;
  onOpen: (() => Promise<void>) | null;
}> = ({ item, onOpen }) => {
  const [opening, setOpening] = useState(false);
  const names = item.connections.map((c) => c.name).join(' and ');
  return (
    <section data-testid="sql-ai-workflow" aria-label={`Workflow ${item.name}`} className="space-y-2 rounded-lg border border-slate-700 px-3 py-2.5">
      <p className="flex items-center gap-1.5 break-words text-xs font-semibold text-slate-100">
        <Workflow className="h-3.5 w-3.5 shrink-0 text-violet-400" /> {item.name}
      </p>
      <ol className="space-y-2">
        {item.steps.map((step, i) => (
          <li key={i} data-testid="sql-ai-workflow-step" className="space-y-1 text-xs text-slate-300">
            <p className="break-words">
              {i + 1}. {step.what}
              {step.connection && <span className="text-slate-500"> · {step.connection}</span>}
              {step.into && <span className="text-slate-500"> · into {step.into}</span>}
              {step.changes && <span className="text-amber-300"> · changes data</span>}
            </p>
            {step.code && <p className="break-words font-mono text-[11px] text-slate-400">{step.code.join('; ')}</p>}
            {step.sql && (
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-100">
                {step.sql}
              </pre>
            )}
          </li>
        ))}
      </ol>
      {item.steps.some((s) => s.changes) && (
        <p className="flex items-start gap-1.5 text-xs text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Running it would change data. Read it, and try it on a copy first.
        </p>
      )}
      {onOpen && (
        <>
          <p data-testid="sql-ai-workflow-links" className="text-[11px] text-slate-400">
            Not saved, and nothing has run. Opening it lets workflows use {names}, which its steps need.
          </p>
          <button
            type="button"
            data-testid="sql-ai-workflow-open"
            disabled={opening}
            onClick={() => {
              setOpening(true);
              void onOpen().finally(() => setOpening(false));
            }}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white accent-focus disabled:opacity-40"
          >
            Open in designer
          </button>
        </>
      )}
    </section>
  );
};
