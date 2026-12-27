/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Under a failed statement: opens the assistant with that statement and its
 * error. Nothing is sent until the person presses Send there.
 */
import React from 'react';
import { Sparkles } from 'lucide-react';
import { useAssistant } from '../state/assistantStore';

export const FixWithAiButton: React.FC<{ connectionId: string; error: string; sql: () => string }> = ({
  connectionId,
  error,
  sql,
}) => {
  const allowed = useAssistant((s) => s.status.enabled && s.status.connectionIds.includes(connectionId));
  const fix = useAssistant((s) => s.fix);
  if (!allowed) return null;
  return (
    <button
      type="button"
      data-testid="sql-error-fix-ai"
      onClick={() => fix({ connectionId, sql: sql(), error })}
      className="mt-2 inline-flex w-fit items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-white accent-focus"
    >
      <Sparkles className="h-3.5 w-3.5 text-violet-400" /> Fix with AI
    </button>
  );
};
