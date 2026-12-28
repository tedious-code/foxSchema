/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Beside something a screen shows: opens the assistant with it. Nothing is sent
 * until the person presses Send there. Absent where the AI may not be used.
 */
import React from 'react';
import { Sparkles } from 'lucide-react';
import { useAssistant, type Question } from '../state/assistantStore';

export const AskAiButton: React.FC<{
  connectionId: string | null | undefined;
  label?: string;
  /** Asked for on the click, so nothing is built for a button nobody presses. */
  question: () => Omit<Question, 'connectionId'>;
  /** Before the panel opens: a window over the page closes itself. */
  onAsk?: () => void;
  className?: string;
  'data-testid': string;
}> = ({ connectionId, label = 'Explain with AI', question, onAsk, className = '', 'data-testid': testId }) => {
  const allowed = useAssistant((s) => !!connectionId && s.status.enabled && s.status.connectionIds.includes(connectionId));
  const ask = useAssistant((s) => s.ask);
  if (!connectionId || !allowed) return null;
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={() => {
        ask({ connectionId, ...question() });
        onAsk?.();
      }}
      className={`inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-white accent-focus ${className}`}
    >
      <Sparkles className="h-3.5 w-3.5 shrink-0 text-violet-400" /> {label}
    </button>
  );
};
