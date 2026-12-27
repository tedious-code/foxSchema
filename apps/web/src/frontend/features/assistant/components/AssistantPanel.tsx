/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The SQL Editor's AI panel: write a query, explain one, fix one that failed.
 *
 * It shows what will be sent before it is sent, and what comes back is text.
 * A draft reaches the editor only when the person puts it there, and nothing
 * here runs it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Sparkles, X } from 'lucide-react';
import {
  ASSISTANT_MAX_ERROR,
  ASSISTANT_MAX_QUESTION,
  type AssistantAnswer,
  type AssistantTask,
} from '@foxschema/shared';
import { askAssistant } from '../api/assistantApi';
import { useAssistant } from '../state/assistantStore';

const TASKS: Array<{ id: AssistantTask; label: string }> = [
  { id: 'write', label: 'Write' },
  { id: 'explain', label: 'Explain' },
  { id: 'fix', label: 'Fix' },
];
const fieldCls =
  'w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 placeholder-slate-500 outline-none accent-focus';
const labelCls = 'block text-[10px] font-semibold uppercase tracking-wider text-slate-400';
const buttonCls =
  'rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white accent-focus disabled:opacity-40';

export interface AssistantPanelProps {
  /** The editor's first checked destination. */
  connection: { id: string; name: string } | null;
  connectionName: (id: string) => string;
  passwordFor: (connectionId: string) => string | undefined;
  /** The selected SQL, or the statement Run would take. */
  sql: string;
  /** The SQL over several lines, as the Format button would write it. */
  layOut: (sql: string, connectionId: string) => Promise<string>;
  onInsert: (sql: string) => void;
  /** Swap the statement for its fix; null when it is no longer in the tab. */
  replaceIn: (original: string) => ((sql: string) => void) | null;
  onNewTab: (sql: string, connectionId: string) => void;
  onCopy: (text: string) => void;
}

interface Asked {
  task: AssistantTask;
  connectionId: string;
  sql: string;
  answer: AssistantAnswer;
}

const NO_QUESTIONS: Record<AssistantTask, string> = { write: '', explain: '', fix: '' };

/** Longer than this on one line is hard to read in the panel and the editor. */
const LONG_LINE = 80;

export const AssistantPanel: React.FC<AssistantPanelProps> = ({
  connection,
  connectionName,
  passwordFor,
  sql,
  layOut,
  onInsert,
  replaceIn,
  onNewTab,
  onCopy,
}) => {
  const status = useAssistant((s) => s.status);
  const failed = useAssistant((s) => s.failed);
  const close = useAssistant((s) => s.close);
  const [task, setTask] = useState<AssistantTask>(failed ? 'fix' : 'write');
  // One text per task: a question for Write says nothing about the SQL being explained or fixed.
  const [questions, setQuestions] = useState(NO_QUESTIONS);
  const question = questions[task];
  const [errorText, setErrorText] = useState(failed?.error ?? '');
  const [asked, setAsked] = useState<Asked | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);

  const stop = () => {
    running.current?.abort();
    running.current = null;
    setBusy(false);
  };
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    if (!failed) return;
    stop();
    setTask('fix');
    setErrorText(failed.error);
    setQuestions((q) => ({ ...q, fix: '' }));
    setAsked(null);
    setProblem(null);
  }, [failed]);

  const pick = (next: AssistantTask) => {
    stop();
    setTask(next);
    setAsked(null);
    setProblem(null);
  };

  // A failed statement keeps its own connection and text, whatever is selected now.
  const about = task === 'fix' ? failed : null;
  const connectionId = about?.connectionId ?? connection?.id ?? null;
  const target = connectionId ? connectionName(connectionId) : '';
  const allowed = connectionId !== null && status.connectionIds.includes(connectionId);
  const subject = task === 'write' ? '' : (about?.sql ?? sql).trim();
  const ready =
    allowed && (task === 'write' ? question.trim() !== '' : subject !== '' && (task !== 'fix' || errorText.trim() !== ''));

  const ask = async () => {
    if (!ready || busy || !connectionId) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setProblem(null);
    setAsked(null);
    try {
      const password = passwordFor(connectionId);
      const answer = await askAssistant(
        {
          task,
          connectionId,
          ...(password ? { password } : {}),
          ...(question.trim() ? { question: question.trim() } : {}),
          ...(subject ? { sql: subject } : {}),
          ...(task === 'fix' ? { error: errorText.trim().slice(0, ASSISTANT_MAX_ERROR) } : {}),
        },
        controller.signal
      );
      const oneLongLine = answer.sql && answer.sql.length > LONG_LINE && !answer.sql.includes('\n');
      const drafted = oneLongLine ? await layOut(answer.sql!, connectionId).catch(() => answer.sql) : answer.sql;
      if (running.current === controller) setAsked({ task, connectionId, sql: subject, answer: { ...answer, sql: drafted } });
    } catch (e: unknown) {
      if (running.current === controller) setProblem(e instanceof Error ? e.message : 'The AI could not answer.');
    } finally {
      if (running.current === controller) {
        running.current = null;
        setBusy(false);
      }
    }
  };

  const draft = asked?.answer.sql ?? null;
  const replace = draft && asked?.task === 'fix' ? replaceIn(asked.sql) : null;

  return (
    <aside
      data-testid="sql-ai-panel"
      aria-label="AI assistant"
      className="flex w-80 shrink-0 flex-col border-l border-slate-800 bg-slate-950"
    >
      <header className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">
          <Sparkles className="h-3.5 w-3.5 text-violet-400" /> AI
        </span>
        <button
          type="button"
          data-testid="sql-ai-close"
          aria-label="Close AI assistant"
          onClick={close}
          className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200 accent-focus"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        <div className="flex gap-1" role="group" aria-label="What to do">
          {TASKS.map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`sql-ai-task-${t.id}`}
              aria-pressed={task === t.id}
              onClick={() => pick(t.id)}
              className={`flex-1 rounded-md px-2 py-1 text-xs font-semibold accent-focus ${
                task === t.id ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {task !== 'write' &&
          (subject ? (
            <div className="space-y-1">
              <span className={labelCls}>{about ? 'The SQL that failed' : 'Selected SQL'}</span>
              <pre
                data-testid="sql-ai-subject"
                className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-800 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-300"
              >
                {subject}
              </pre>
            </div>
          ) : (
            <p className="text-xs text-slate-400">Write or select some SQL in the editor first.</p>
          ))}

        {task === 'fix' && (
          <label className="block space-y-1">
            <span className={labelCls}>Error message</span>
            <textarea
              data-testid="sql-ai-error"
              rows={4}
              maxLength={ASSISTANT_MAX_ERROR}
              value={errorText}
              onChange={(e) => setErrorText(e.target.value)}
              className={`${fieldCls} font-mono text-[11px]`}
            />
            <span className="block text-[11px] text-slate-500">
              It can quote a value from your data. Remove anything you do not want to send.
            </span>
          </label>
        )}

        <label className="block space-y-1">
          <span className={labelCls}>{task === 'write' ? 'What should the query find?' : 'Anything to add? (optional)'}</span>
          <textarea
            data-testid="sql-ai-question"
            rows={task === 'write' ? 4 : 2}
            maxLength={ASSISTANT_MAX_QUESTION}
            value={question}
            onChange={(e) => setQuestions({ ...questions, [task]: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void ask();
              }
            }}
            placeholder={task === 'write' ? 'Customers with no order in the last 90 days' : ''}
            className={fieldCls}
          />
        </label>

        {connectionId === null ? (
          <p className="text-xs text-amber-300">Check a destination first, so the AI knows which tables to use.</p>
        ) : !allowed ? (
          <p data-testid="sql-ai-not-allowed" className="text-xs text-amber-300">
            The AI may not use {target}. An admin can allow it in Access control → AI.
          </p>
        ) : (
          <p data-testid="sql-ai-sends" className="text-[11px] text-slate-500">
            Sends to Anthropic: what you see above, and the names, types and keys of the tables in {target}. No rows.
          </p>
        )}

        {busy ? (
          <button type="button" data-testid="sql-ai-stop" onClick={stop} className={`${buttonCls} inline-flex items-center gap-1.5`}>
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Thinking… Stop
          </button>
        ) : (
          <button
            type="button"
            data-testid="sql-ai-ask"
            disabled={!ready}
            onClick={() => void ask()}
            title="Cmd/Ctrl+Enter"
            className="rounded-md accent-grad on-accent-fg px-3 py-1 text-xs font-bold disabled:opacity-60"
          >
            Ask
          </button>
        )}

        {problem && (
          <div role="alert" data-testid="sql-ai-problem" className="rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
            {problem}
          </div>
        )}

        {asked && (
          <section data-testid="sql-ai-answer" aria-live="polite" className="space-y-2 border-t border-slate-800 pt-3">
            <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-200">{asked.answer.answer}</p>
            {draft && (
              <>
                <pre
                  data-testid="sql-ai-draft"
                  className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-100"
                >
                  {draft}
                </pre>
                {asked.answer.changes && (
                  <p data-testid="sql-ai-changes" className="flex items-start gap-1.5 text-xs text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    This would change data or structure. Read it before you run it.
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {replace ? (
                    <button type="button" data-testid="sql-ai-replace" className={buttonCls} onClick={() => replace(draft)}>
                      Replace in editor
                    </button>
                  ) : (
                    <button type="button" data-testid="sql-ai-insert" className={buttonCls} onClick={() => onInsert(draft)}>
                      Insert in editor
                    </button>
                  )}
                  <button type="button" data-testid="sql-ai-new-tab" className={buttonCls} onClick={() => onNewTab(draft, asked.connectionId)}>
                    Open in new tab
                  </button>
                  <button type="button" data-testid="sql-ai-copy" className={buttonCls} onClick={() => onCopy(draft)}>
                    Copy
                  </button>
                </div>
              </>
            )}
            <p className="text-[11px] text-slate-500">
              AI can be wrong. Check it before you use it.
              {asked.answer.tablesLeftOut > 0 &&
                ` It saw ${asked.answer.tables.length} tables; ${asked.answer.tablesLeftOut} more did not fit. Name a table in your question to include it.`}
            </p>
          </section>
        )}
      </div>
    </aside>
  );
};
