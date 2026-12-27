/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → AI: who asked, which queries the AI wanted, and who allowed them.
 */
import React, { useCallback, useEffect, useState } from 'react';
import type { AssistantActivity } from '@foxschema/shared';
import { fetchAssistantActivity } from '../api/assistantApi';

const SAYS: Record<AssistantActivity['action'], { text: string; cls: string }> = {
  asked: { text: 'sent a message', cls: 'text-slate-400' },
  approved: { text: 'allowed a query', cls: 'text-amber-300' },
  declined: { text: 'did not allow a query', cls: 'text-slate-300' },
  off_topic: { text: 'asked about something else', cls: 'text-slate-300' },
  blocked: { text: 'Fox blocked a query', cls: 'text-rose-300' },
};

export const AssistantActivityList: React.FC = () => {
  const [lines, setLines] = useState<AssistantActivity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchAssistantActivity().then(
      (found) => {
        setLines(found);
        setError(null);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the record')
    );
  }, []);
  useEffect(load, [load]);

  return (
    <div className="space-y-2">
      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
      {lines?.length === 0 && <p className="text-xs text-slate-400">Nothing yet.</p>}
      {!!lines?.length && (
        <ul data-testid="admin-ai-activity" className="max-h-72 space-y-1.5 overflow-auto">
          {lines.map((a) => (
            <li key={a.id} className="border-b border-slate-800/60 pb-1.5 text-[11px] text-slate-400">
              <span className="text-slate-500">{new Date(a.at).toLocaleString()}</span> · {a.userEmail ?? 'Removed user'} ·{' '}
              <span className={SAYS[a.action].cls}>{SAYS[a.action].text}</span> · {a.connectionName}
              {a.detail && ` · ${a.detail}`}
              {a.model && ` · ${a.model}, ${((a.inputTokens ?? 0) + (a.outputTokens ?? 0)).toLocaleString()} tokens`}
              {a.sql && <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-slate-300">{a.sql}</pre>}
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-slate-500">
        The last 100 for the workspace you are in. Fox does not keep the messages or the rows.{' '}
        <button type="button" data-testid="admin-ai-activity-refresh" onClick={load} className="underline hover:text-slate-300 accent-focus">
          Refresh
        </button>
      </p>
    </div>
  );
};
