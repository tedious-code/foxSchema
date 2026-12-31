/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The AI chat, beside the SQL editor or any other screen.
 *
 * It shows what will be sent before it is sent. Answers are shown as plain
 * text: no link, image or markup is made of them. A draft reaches the editor
 * only when the person puts it there. A query the AI wants to run is shown in
 * full and waits for a click; the click names the request, not the SQL.
 */
import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Database, Loader2, Plug, Plus, Send, Sparkles, Square, Unplug, X } from 'lucide-react';
import { ASSISTANT_MAX_ERROR, ASSISTANT_MAX_QUESTION, ASSISTANT_MAX_REPORT, ASSISTANT_MAX_SQL, type AssistantItem, type AssistantUsed } from '@foxschema/shared';
import { loadConnectionModal } from '@/features/connections';
import { useAuthStore } from '@/platform/authStore';
import { apiCreateConnection } from '@/shared/api/authApi';
import { setSessionPassword } from '@/shared/lib/sessionPasswords';
import { deleteSessionConnection, saveAssistantSettings } from '../api/assistantApi';
import { useAssistant } from '../state/assistantStore';
import { useChat, type Entry } from '../state/chatStore';
import { AiChoice, defaultChoice, isKnown, providerFor } from './AiChoice';
import { DraftSql } from './DraftSql';
import { DraftWorkflow } from './DraftWorkflow';
import { Risks } from './Risks';

const ConnectionModal = lazy(loadConnectionModal);

const buttonCls =
  'rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white accent-focus disabled:opacity-40';
const codeCls = 'whitespace-pre-wrap break-words rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-100';
const iconButtonCls = 'rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200 accent-focus';

export interface AssistantPanelProps {
  /** The editor's first checked destination; null elsewhere, where the person picks one of `choices`. */
  connection: { id: string; name: string } | null;
  choices?: ReadonlyArray<{ id: string; name: string }>;
  connectionName: (id: string) => string;
  passwordFor: (connectionId: string) => string | undefined;
  /** The editor's selected SQL, or the statement Run would take. This and the next three: only beside the editor. */
  sql?: string;
  /** The SQL over several lines, as the Format button would write it. */
  layOut?: (sql: string, connectionId: string) => Promise<string>;
  onInsert?: (sql: string) => void;
  /** Swap the statement for its fix; null when it is no longer in the tab. */
  replaceIn?: (original: string) => ((sql: string) => void) | null;
  onNewTab: (sql: string, connectionId: string) => void;
  onCopy: (text: string) => void;
}

const Request: React.FC<{
  item: Extract<AssistantItem, { kind: 'request' }>;
  answer?: 'yes' | 'no';
  target: string;
  busy: boolean;
  onAnswer: (approve: boolean) => void;
}> = ({ item, answer, target, busy, onAnswer }) => (
  <section
    data-testid="sql-ai-request"
    aria-label="The AI asks to run a query"
    className={`space-y-2 rounded-lg border px-3 py-2.5 ${answer ? 'border-slate-800' : 'border-amber-500/50 bg-amber-950/20'}`}
  >
    <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
      <Database className="h-3.5 w-3.5 shrink-0 text-amber-300" /> The AI asks to run this on {target}
    </p>
    {/* Never cut or folded: what is approved has to be on screen in full. */}
    <pre data-testid="sql-ai-request-sql" className={codeCls}>
      {item.sql}
    </pre>
    {item.reason && <p className="break-words text-xs text-slate-300">Its reason: “{item.reason}”</p>}
    {answer ? (
      <p data-testid="sql-ai-request-answer" className="text-[11px] text-slate-400">
        {answer === 'yes' ? 'You allowed this once.' : 'Not allowed. It did not run.'}
      </p>
    ) : (
      <>
        <p className="text-[11px] text-slate-300">
          If you allow it, Fox runs it once and sends up to {item.maxRows} rows to {item.sendsTo}.
          {!item.databaseReadOnly && ' Fox checked that it only reads; this database has no read-only mode to check it too.'}
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" data-testid="sql-ai-decline" disabled={busy} className={buttonCls} onClick={() => onAnswer(false)}>
            Don&apos;t run
          </button>
          <button type="button" data-testid="sql-ai-allow" disabled={busy} className={buttonCls} onClick={() => onAnswer(true)}>
            Run once and send rows
          </button>
        </div>
      </>
    )}
  </section>
);

const Rows: React.FC<{ item: Extract<AssistantItem, { kind: 'rows' }> }> = ({ item }) => (
  <details data-testid="sql-ai-rows" className="rounded-md border border-slate-800 px-2 py-1.5 text-[11px] text-slate-400">
    <summary className="cursor-pointer accent-focus">
      Sent {item.rows.length} {item.rows.length === 1 ? 'row' : 'rows'} to {item.sentTo}{item.more ? '; the result has more' : ''}
    </summary>
    <div className="mt-1.5 max-h-60 overflow-auto">
      <table className="font-mono text-slate-300">
        <thead>
          <tr>
            {item.columns.map((c, i) => (
              <th key={i} className="whitespace-nowrap px-1.5 py-0.5 text-left text-slate-400">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {item.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} className="whitespace-nowrap px-1.5 py-0.5">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>
);

/** Put a question in the box about the SQL in the editor. Nothing is sent until Send. */
const QUICK = [
  { id: 'explain', label: 'Explain', text: 'Explain what this does.' },
  { id: 'syntax', label: 'Fix syntax', text: 'Fix the syntax of this SQL. Change nothing else, and say what was wrong.' },
  { id: 'problems', label: 'Find problems', text: 'Find real problems in this SQL: wrong results, missing conditions, repeated rows, unsafe changes.' },
  {
    id: 'safer',
    label: 'Make it safer',
    text: 'What could go wrong when I run this? Then write a safer version that does the same job, and a SELECT that shows what it will change.',
  },
  { id: 'faster', label: 'Make it faster', text: 'Make this faster. Use the indexes in the structure, and say which one would help if none does.' },
  { id: 'samples', label: 'Sample data', text: 'Write INSERT statements with a few realistic, made-up rows for the tables this uses, parents first.' },
];

const DRAFT_WORKFLOW = 'Make a workflow that copies the table … from … to …. It must be safe to run twice, and check the row counts at the end.';

/** Match a single allowed connection named in the user's message, if unambiguous. */
function matchConnectionInText(
  text: string,
  choices: ReadonlyArray<{ id: string; name: string }> | undefined
): { id: string; name: string } | null {
  if (!choices || choices.length === 0 || !text.trim()) return null;
  const hay = text.toLowerCase();
  const hits = choices.filter((c) => c.name.trim().length > 0 && hay.includes(c.name.trim().toLowerCase()));
  return hits.length === 1 ? hits[0]! : null;
}

const tokens = (n: number): string => n.toLocaleString();
const Used: React.FC<{ used: AssistantUsed }> = ({ used }) => (
  <p
    data-testid="sql-ai-used"
    title={used.cached > 0 ? `${tokens(used.cached)} of the tokens read came from the AI's cache, which costs less.` : undefined}
    className="text-[10px] tabular-nums text-slate-500"
  >
    {used.model} · {tokens(used.input)} tokens read · {tokens(used.output)} written · {used.seconds.toFixed(1)} s
  </p>
);

export const AssistantPanel: React.FC<AssistantPanelProps> = (props) => {
  const { connection, choices, connectionName, passwordFor, sql = '', layOut, onInsert, replaceIn, onNewTab, onCopy } = props;
  const status = useAssistant((s) => s.status);
  const asked = useAssistant((s) => s.asked);
  const openWorkflow = useAssistant((s) => s.openWorkflow);
  const mayDesign = useAuthStore((s) => s.can('workflow.design'));
  const canManageAi = useAuthStore((s) => s.can('admin.users'));
  const openSetupModal = useAssistant((s) => s.openSetupModal);
  const taken = useAssistant((s) => s.taken);
  const close = useAssistant((s) => s.close);
  const chat = useChat();
  const { entries, attached, busy, problem } = chat;
  const fallback = defaultChoice(status);
  const gone = status.models.length > 0 && !isKnown(chat.choice, status);
  useEffect(() => {
    if (gone && fallback) useChat.setState({ choice: fallback });
  }, [gone, fallback]);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [pickingConnection, setPickingConnection] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  // "Ask AI" on a screen: put it in the box. A chat about another database cannot take it.
  useEffect(() => {
    if (!asked) return;
    const { connectionId, schema: about, reset, attach, write } = useChat.getState();
    const schema = asked.schema ?? null;
    if (connectionId !== asked.connectionId || about !== schema) reset();
    useChat.setState({ connectionId: asked.connectionId, schema });
    const { sql, report, error } = asked;
    attach(
      sql || report || error !== undefined
        ? { ...(sql ? { sql } : {}), ...(report ? { report } : {}), ...(error === undefined ? {} : { error: error.slice(0, ASSISTANT_MAX_ERROR) }) }
        : null
    );
    if (asked.text !== undefined) write(asked.text);
    taken();
    box.current?.focus();
  }, [asked, taken]);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [entries, busy, problem, attached, pickingConnection]);

  // A chat keeps its own connection, whatever is checked now.
  const sessionConnections = status.sessionConnections ?? [];
  const resolveName = (id: string): string => sessionConnections.find((c) => c.id === id)?.name ?? connectionName(id);
  const effectiveChoices = choices
    ? [
        ...choices,
        ...sessionConnections
          .filter((sc) => !choices.some((c) => c.id === sc.id))
          .map((sc) => ({ id: sc.id, name: `${sc.name} (Session)` })),
      ]
    : sessionConnections.length > 0
      ? sessionConnections.map((sc) => ({ id: sc.id, name: `${sc.name} (Session)` }))
      : undefined;

  const connectionId = chat.connectionId ?? connection?.id ?? null;
  const activeSession = connectionId ? sessionConnections.find((c) => c.id === connectionId) ?? null : null;
  const target = connectionId ? `${resolveName(connectionId)}${chat.schema ? ` (${chat.schema})` : ''}` : '';
  const elsewhere = chat.connectionId !== null && connection !== null && connection.id !== chat.connectionId;
  const allowed = connectionId !== null && status.connectionIds.includes(connectionId);
  const canPickConnection = connectionId === null && (effectiveChoices?.length ?? 0) > 0;
  const waiting = entries.some((e) => e.from === 'ai' && e.item.kind === 'request' && !e.answer);
  const activeChoice = isKnown(chat.choice, status) ? chat.choice : fallback;
  const selectedProvider = providerFor(activeChoice, status);
  const receivers = chat.provider ? [chat.provider] : selectedProvider ? [selectedProvider] : [];
  const otherAi = chat.provider !== null && selectedProvider !== null && selectedProvider !== chat.provider;
  const total = entries.reduce((n, e) => n + (e.from === 'fox' ? e.used.input + e.used.output : 0), 0);
  // Never cut: a script with its end missing would get a wrong answer.
  const tooLong =
    (attached?.sql?.length ?? 0) > ASSISTANT_MAX_SQL ? ASSISTANT_MAX_SQL : (attached?.report?.length ?? 0) > ASSISTANT_MAX_REPORT ? ASSISTANT_MAX_REPORT : null;
  const ready = (allowed || canPickConnection) && !busy && !otherAi && tooLong === null && (chat.text.trim() !== '' || attached !== null);
  const send = () => {
    if (!ready) return;
    if (connectionId) {
      setPickingConnection(false);
      void chat.send(connectionId, passwordFor);
      return;
    }
    if (effectiveChoices && effectiveChoices.length === 1) {
      const only = effectiveChoices[0]!;
      setPickingConnection(false);
      useChat.setState({ connectionId: only.id });
      void chat.send(only.id, passwordFor);
      return;
    }
    const matched = matchConnectionInText(chat.text, effectiveChoices);
    if (matched) {
      setPickingConnection(false);
      useChat.setState({ connectionId: matched.id });
      void chat.send(matched.id, passwordFor);
      return;
    }
    if (effectiveChoices && effectiveChoices.length > 1) {
      setPickingConnection(true);
    }
  };

  const handleDisconnectSession = async () => {
    if (!activeSession || disconnecting) return;
    setDisconnecting(true);
    try {
      await deleteSessionConnection(activeSession.id);
      await useAssistant.getState().load();
      setPickingConnection(false);
      chat.reset();
    } finally {
      setDisconnecting(false);
    }
  };

  const show = (entry: Entry, i: number) => {
    if (entry.from === 'person') {
      return (
        <div key={i} data-testid="sql-ai-mine" className="ml-6 space-y-1.5 rounded-lg bg-slate-800/70 px-3 py-2">
          {entry.text && <p className="whitespace-pre-wrap break-words text-xs text-slate-100">{entry.text}</p>}
          {entry.attached?.report && <pre className={`${codeCls} max-h-40 overflow-auto`}>{entry.attached.report}</pre>}
          {entry.attached?.sql && <pre className={`${codeCls} max-h-40 overflow-auto`}>{entry.attached.sql}</pre>}
          {entry.attached?.error && <p className="break-words font-mono text-[11px] text-rose-300">{entry.attached.error}</p>}
        </div>
      );
    }
    if (entry.from === 'fox') return <Used key={i} used={entry.used} />;
    const { item } = entry;
    switch (item.kind) {
      case 'text':
        return (
          <p key={i} data-testid="sql-ai-answer" className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-200">
            {item.text}
          </p>
        );
      case 'sql': {
        const asked = entries.slice(0, i).findLast((e) => e.from === 'person' && e.attached?.sql);
        const original = asked?.from === 'person' ? asked.attached!.sql! : null;
        return (
          <DraftSql
            key={i}
            sql={item.sql}
            changes={item.changes}
            risks={item.risks}
            layOut={layOut && ((text) => layOut(text, connectionId!))}
            onInsert={onInsert}
            onReplace={original && replaceIn ? replaceIn(original) : null}
            onNewTab={(text) => onNewTab(text, connectionId!)}
            onCopy={onCopy}
          />
        );
      }
      case 'looked':
        return (
          <p key={i} data-testid="sql-ai-looked" title={item.tables.join(', ')} className="text-[11px] text-slate-500">
            Read the structure of {item.tables.length} {item.tables.length === 1 ? 'table' : 'tables'}
            {item.connection && ` in ${item.connection}`}
            {item.leftOut > 0 && `; ${item.leftOut} more did not fit. Name a table to include it`}.
          </p>
        );
      case 'connections':
        return (
          <p key={i} data-testid="sql-ai-connections" className="break-words text-[11px] text-slate-500">
            Sent the names of the connections a workflow may use: {item.names.join(', ')}.
          </p>
        );
      case 'workflow':
        return <DraftWorkflow key={i} item={item} onOpen={openWorkflow && (() => openWorkflow(item.document, item.connections))} />;
      case 'request':
        return (
          <Request
            key={i}
            item={item}
            answer={entry.answer}
            target={target}
            busy={busy}
            onAnswer={(approve) => void chat.answer(item.requestId, approve, passwordFor)}
          />
        );
      case 'blocked':
        return (
          <p key={i} data-testid="sql-ai-blocked" className="break-words text-[11px] text-amber-300">
            Fox blocked a query the AI wanted to run: {item.why}
          </p>
        );
      case 'risks':
        return <Risks key={i} risks={item.risks} title="Fox checked your SQL" />;
      case 'hid':
        return (
          <p key={i} data-testid="sql-ai-hid" className="text-[11px] text-slate-400">
            Fox hid a password or key from the AI. In a draft it shows as ***: put it back before you run it.
          </p>
        );
      case 'left_out':
        return (
          <p key={i} data-testid="sql-ai-left-out" className="break-words text-[11px] text-amber-300">
            Fox left out {item.why}
          </p>
        );
      case 'off_topic':
        return (
          <p key={i} data-testid="sql-ai-off-topic" className="text-[11px] text-amber-300">
            The AI here only helps with databases and SQL.
          </p>
        );
      case 'rows':
        return <Rows key={i} item={item} />;
      case 'failed':
        return (
          <p key={i} data-testid="sql-ai-failed" className="break-words text-xs text-rose-300">
            {item.error}
          </p>
        );
    }
  };

  return (
    <aside
      data-testid="sql-ai-panel"
      aria-label="AI chat"
      className="flex w-96 max-w-[45vw] shrink-0 flex-col border-l border-slate-800 bg-slate-950"
    >
      <header className="flex items-center gap-1 border-b border-slate-800 px-3 py-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-violet-400" /> AI
          {target && <span className="truncate font-normal normal-case text-slate-500">about {target}</span>}
        </span>
        {total > 0 && (
          <span data-testid="sql-ai-total" title="Tokens read and written in this chat" className="text-[10px] tabular-nums text-slate-500">
            {tokens(total)} tokens
          </span>
        )}
        <button
          type="button"
          data-testid="sql-ai-connect-btn"
          title="Connect a database for Ask AI"
          onClick={() => setConnectModalOpen(true)}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-300 hover:border-slate-500 hover:text-white accent-focus"
        >
          <Plug className="h-3 w-3" /> + Connect
        </button>
        <button
          type="button"
          data-testid="sql-ai-new-chat"
          aria-label="New chat"
          title="New chat"
          onClick={() => {
            setPickingConnection(false);
            chat.reset();
            box.current?.focus();
          }}
          className={iconButtonCls}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button type="button" data-testid="sql-ai-close" aria-label="Close AI chat" onClick={close} className={iconButtonCls}>
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      {activeSession && (
        <div
          data-testid="sql-ai-session-bar"
          className="flex items-center justify-between gap-2 border-b border-slate-800 bg-emerald-950/20 px-3 py-1.5 text-[11px]"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-emerald-200">
            <span
              data-testid="sql-ai-session-badge"
              className="shrink-0 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300"
            >
              Session
            </span>
            <span className="truncate text-slate-300">{activeSession.name}</span>
          </span>
          <button
            type="button"
            data-testid="sql-ai-disconnect-session-btn"
            disabled={disconnecting}
            onClick={() => void handleDisconnectSession()}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-rose-500/50 hover:text-rose-200 accent-focus disabled:opacity-40"
          >
            <Unplug className="h-3 w-3" /> Disconnect
          </button>
        </div>
      )}

      <div role="log" aria-live="polite" className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {entries.length === 0 && (
          <p className="text-xs leading-relaxed text-slate-400">
            {onInsert
              ? 'Ask for a query, or about your tables. Add SQL from the editor to have it explained, fixed or improved.'
              : 'Ask about your tables, or press Explain with AI beside a migration, a report or a query to have it explained.'}
            {mayDesign && ' It can also draft a workflow, such as one that moves data.'}
          </p>
        )}
        {entries.length === 0 && !attached && sql.trim() && allowed && (
          <div role="group" aria-label="About the SQL in the editor" className="flex flex-wrap gap-1.5">
            {QUICK.map((q) => (
              <button
                key={q.id}
                type="button"
                data-testid={`sql-ai-quick-${q.id}`}
                onClick={() => {
                  chat.attach({ sql: sql.trim() });
                  chat.write(q.text);
                  box.current?.focus();
                }}
                className={buttonCls}
              >
                {q.label}
              </button>
            ))}
          </div>
        )}
        {entries.length === 0 && !attached && mayDesign && allowed && (
          <button
            type="button"
            data-testid="sql-ai-quick-workflow"
            onClick={() => {
              chat.write(DRAFT_WORKFLOW);
              box.current?.focus();
            }}
            className={buttonCls}
          >
            Draft a workflow
          </button>
        )}
        {entries.map(show)}
        {pickingConnection && connectionId === null && effectiveChoices && effectiveChoices.length > 0 && (
          <section
            data-testid="sql-ai-pick-connection"
            aria-label="Choose a database for the AI"
            className="space-y-2 rounded-lg border border-sky-500/40 bg-sky-950/20 px-3 py-2.5"
          >
            <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
              <Database className="h-3.5 w-3.5 shrink-0 text-sky-300" /> Which database should I use for this?
            </p>
            <select
              data-testid="sql-ai-connection"
              aria-label="Choose a database"
              value=""
              onChange={(e) => {
                const chosen = e.target.value;
                if (!chosen) return;
                setPickingConnection(false);
                useChat.setState({ connectionId: chosen });
                if (chat.text.trim() !== '' || attached !== null) {
                  void chat.send(chosen, passwordFor);
                }
              }}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 outline-none accent-focus"
            >
              <option value="">Choose a connection…</option>
              {effectiveChoices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </section>
        )}
        {busy && (
          <p data-testid="sql-ai-busy" className="flex items-center gap-1.5 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Thinking…
          </p>
        )}
        {problem && (
          <div role="alert" data-testid="sql-ai-problem" className="rounded-md border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
            {problem}
          </div>
        )}
        <div ref={end} />
      </div>

      <footer className="space-y-2 border-t border-slate-800 px-3 py-2.5">
        {attached && (
          <div data-testid="sql-ai-attached" className="space-y-1.5 rounded-md border border-slate-800 p-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              {attached.report ? 'What this screen shows, to send' : attached.error === undefined ? 'SQL to send' : attached.sql ? 'SQL that failed' : 'What failed'}
              <button type="button" data-testid="sql-ai-detach" aria-label="Remove what is attached" onClick={() => chat.attach(null)} className={iconButtonCls}>
                <X className="h-3 w-3" />
              </button>
            </div>
            {attached.report && (
              <pre data-testid="sql-ai-attached-report" className={`${codeCls} max-h-28 overflow-auto`}>
                {attached.report}
              </pre>
            )}
            {attached.sql && (
              <pre data-testid="sql-ai-attached-sql" className={`${codeCls} max-h-28 overflow-auto`}>
                {attached.sql}
              </pre>
            )}
            {tooLong !== null && (
              <p data-testid="sql-ai-too-long" className="text-[11px] text-amber-300">
                This is too long for the AI: at most {tooLong.toLocaleString()} characters. Remove it, or ask about a part of it.
              </p>
            )}
            {attached.error !== undefined && (
              <label className="block space-y-1 text-[11px] text-slate-500">
                <span>The error. It can quote a value from your data: remove what you do not want to send.</span>
                <textarea
                  data-testid="sql-ai-error"
                  rows={3}
                  maxLength={ASSISTANT_MAX_ERROR}
                  value={attached.error}
                  onChange={(e) => chat.attach({ ...attached, error: e.target.value })}
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-200 outline-none accent-focus"
                />
              </label>
            )}
          </div>
        )}
        <textarea
          ref={box}
          data-testid="sql-ai-question"
          aria-label="Message to the AI"
          rows={3}
          maxLength={ASSISTANT_MAX_QUESTION}
          value={chat.text}
          onChange={(e) => chat.write(e.target.value)}
          onKeyDown={(e) => {
            // Enter also confirms a word in some input methods; that one is not a send.
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send();
          }}
          placeholder={attached?.error !== undefined ? 'Anything to add? (optional)' : attached ? 'What should it do with this?' : 'Customers with no order in the last 90 days'}
          className="w-full resize-none rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 placeholder-slate-500 outline-none accent-focus"
        />
        <div className="flex items-center justify-between gap-2">
          {onInsert ? <button
            type="button"
            data-testid="sql-ai-attach"
            disabled={!sql.trim()}
            title={sql.trim() ? 'The selected SQL, or the statement at the cursor' : 'Write or select some SQL first'}
            onClick={() => {
              chat.attach({ sql: sql.trim() });
              box.current?.focus();
            }}
            className={buttonCls}
          >
            Add SQL from editor
          </button> : <span />}
          {busy ? (
            <button type="button" data-testid="sql-ai-stop" onClick={chat.stop} className={`${buttonCls} inline-flex items-center gap-1.5`}>
              <Square className="h-3 w-3" /> Stop
            </button>
          ) : (
            <button
              type="button"
              data-testid="sql-ai-send"
              disabled={!ready}
              onClick={send}
              title="Enter. Shift+Enter for a new line"
              className="inline-flex items-center gap-1.5 rounded-md accent-grad on-accent-fg px-3 py-1 text-xs font-bold disabled:opacity-60"
            >
              <Send className="h-3 w-3" /> Send
            </button>
          )}
        </div>
        <AiChoice status={status} value={activeChoice} onChange={chat.choose} />
        {connectionId === null && !canPickConnection ? (
          <div
            data-testid="sql-ai-no-connections"
            className="rounded-md border border-amber-500/30 bg-amber-950/25 px-2.5 py-2 space-y-1.5 text-[11px] text-amber-200"
          >
            <p className="flex items-start gap-1.5 leading-snug">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                {choices
                  ? 'No database connections are allowed for Ask AI yet. Save a connection first if needed, then allow it in AI Permissions so Ask AI can see its schema.'
                  : 'Select a saved connection first so Ask AI knows which database and tables to use.'}
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="sql-ai-no-connections-connect-btn"
                onClick={() => setConnectModalOpen(true)}
                className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25 cursor-pointer transition"
              >
                <Plug className="h-3 w-3" /> + Connect database
              </button>
              {choices && canManageAi && (
                <button
                  type="button"
                  data-testid="sql-ai-open-permissions-btn"
                  onClick={() => openSetupModal('permissions')}
                  className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25 cursor-pointer transition"
                >
                  Open AI Permissions
                </button>
              )}
            </div>
          </div>
        ) : connectionId === null && canPickConnection ? (
          <p data-testid="sql-ai-sends" className="text-[11px] text-slate-500">
            Ask a question — Fox will only ask which database to use when needed. AI can be wrong.
          </p>
        ) : !allowed ? (
          <div
            data-testid="sql-ai-not-allowed"
            className="rounded-md border border-amber-500/30 bg-amber-950/25 px-2.5 py-2 space-y-1.5 text-[11px] text-amber-200"
          >
            <p className="flex items-start gap-1.5 leading-snug">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>The AI may not use {target} yet. Allow this connection in AI Permissions to start chatting.</span>
            </p>
            {canManageAi && (
              <button
                type="button"
                data-testid="sql-ai-allow-connection-btn"
                onClick={() => openSetupModal('permissions')}
                className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25 cursor-pointer transition"
              >
                Open AI Permissions
              </button>
            )}
          </div>
        ) : otherAi ? (
          <p data-testid="sql-ai-other-ai" className="text-[11px] text-amber-300">
            This chat is with {chat.provider}. Start a new one to use {selectedProvider}.
          </p>
        ) : (
          <p data-testid="sql-ai-sends" className="text-[11px] text-slate-500">
            {waiting
              ? 'Sending a message instead of answering counts as “Don’t run”.'
              : `Sends your message and the structure of the tables in ${target} to ${receivers.join(' or ')}. Rows only when you allow a query.${mayDesign ? ' For a workflow, also the names and structure of other connections the AI may use.' : ''} AI can be wrong.`}
          </p>
        )}
        {elsewhere && (
          <p data-testid="sql-ai-elsewhere" className="text-[11px] text-amber-300">
            This chat is about {target}. Start a new one for {connection!.name}.
          </p>
        )}
      </footer>
      {connectModalOpen && (
        <Suspense fallback={null}>
          <ConnectionModal
            open={connectModalOpen}
            mode="credential"
            dialect="postgres"
            onClose={() => setConnectModalOpen(false)}
            onSaveCredential={async (input) => {
              const saved = await apiCreateConnection({
                name: input.name,
                dialect: input.dialect,
                schema: input.schema,
                option: input.option,
                savePassword: input.savePassword,
              });
              if (!saved.hasPassword && input.option.password) {
                setSessionPassword(saved.id, input.option.password);
              }
              await import('@/features/compare').then((m) => m.useSyncStore.getState().loadConnections());
              if (canManageAi) {
                const persistedIds = useAssistant.getState().status.connectionIds.filter((id) => !id.startsWith('session:'));
                await saveAssistantSettings({ connectionIds: [...new Set([...persistedIds, saved.id])] });
              }
              await useAssistant.getState().load();
              useChat.setState({ connectionId: saved.id, schema: input.schema?.trim() || null });
            }}
          />
        </Suspense>
      )}
    </aside>
  );
};
