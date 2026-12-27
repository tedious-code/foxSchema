/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SQL the AI drafted. It is text until the person puts it in the editor.
 */
import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { AssistantRisk } from '@foxschema/shared';
import { Risks } from './Risks';

const buttonCls =
  'rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white accent-focus';

/** Longer than this on one line is hard to read in the panel and the editor. */
const LONG_LINE = 80;

export const DraftSql: React.FC<{
  sql: string;
  changes: boolean;
  risks: readonly AssistantRisk[];
  layOut?: (sql: string) => Promise<string>;
  /** Absent where there is no editor on screen. */
  onInsert?: (sql: string) => void;
  /** Swap the SQL this came from; null when there is none to swap. */
  onReplace: ((sql: string) => void) | null;
  onNewTab: (sql: string) => void;
  onCopy: (sql: string) => void;
}> = ({ sql, changes, risks, layOut, onInsert, onReplace, onNewTab, onCopy }) => {
  const [draft, setDraft] = useState(sql);
  useEffect(() => {
    if (!layOut || sql.length <= LONG_LINE || sql.includes('\n')) return;
    let gone = false;
    layOut(sql).then(
      (text) => !gone && setDraft(text),
      () => undefined
    );
    return () => {
      gone = true;
    };
    // Once per draft: `layOut` is a new function on every render of the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sql]);

  return (
    <div className="space-y-1.5">
      <pre
        data-testid="sql-ai-draft"
        className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-100"
      >
        {draft}
      </pre>
      {risks.length > 0 && <Risks risks={risks} title="Fox checked this draft" />}
      {changes && (
        <p data-testid="sql-ai-changes" className="flex items-start gap-1.5 text-xs text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          This would change data or structure. Read it before you run it.
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {onReplace ? (
          <button type="button" data-testid="sql-ai-replace" className={buttonCls} onClick={() => onReplace(draft)}>
            Replace in editor
          </button>
        ) : (
          onInsert && (
            <button type="button" data-testid="sql-ai-insert" className={buttonCls} onClick={() => onInsert(draft)}>
              Insert in editor
            </button>
          )
        )}
        <button type="button" data-testid="sql-ai-new-tab" className={buttonCls} onClick={() => onNewTab(draft)}>
          Open in new tab
        </button>
        <button type="button" data-testid="sql-ai-copy" className={buttonCls} onClick={() => onCopy(draft)}>
          Copy
        </button>
      </div>
    </div>
  );
};
