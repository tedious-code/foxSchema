/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The chat on screen. It outlives the panel, so closing it loses nothing, and
 * loads with it, so the editor does not pay for it.
 *
 * The conversation itself is the server's. This keeps what to show, and the
 * ids that name the chat and the query waiting for an answer.
 */
import { create } from 'zustand';
import type { AssistantItem, AssistantReply, AssistantUsed } from '@foxschema/shared';
import { ApiError } from '@/shared/api/client';
import { answerAssistant, sendToAssistant } from '../api/assistantApi';

/** What goes with a message: SQL, the error it failed with, a report. */
export interface Attachment {
  sql?: string;
  error?: string;
  report?: string;
}

export type Entry =
  | { from: 'person'; text: string; attached: Attachment | null }
  | { from: 'ai'; item: AssistantItem; /** For a request to read rows. */ answer?: 'yes' | 'no' }
  | { from: 'fox'; used: AssistantUsed };

type Password = (connectionId: string) => string | undefined;

interface ChatState {
  chatId: string | null;
  /** The connection this chat is about; null before the first message. */
  connectionId: string | null;
  /** Only when it is not the connection's own. */
  schema: string | null;
  entries: Entry[];
  text: string;
  attached: Attachment | null;
  /** Model id for the next message (empty falls back to the workspace default). Remembered in this browser. */
  choice: string;
  /** Whose AI this chat is with; null before its first answer. */
  provider: string | null;
  busy: boolean;
  problem: string | null;
  write: (text: string) => void;
  choose: (choice: string) => void;
  attach: (attached: Attachment | null) => void;
  send: (connectionId: string, passwordFor: Password) => Promise<void>;
  answer: (requestId: string, approve: boolean, passwordFor: Password) => Promise<void>;
  stop: () => void;
  reset: () => void;
}

const CHOICE_KEY = 'foxschema-ai-choice';
const remembered = (): string => {
  try {
    return localStorage.getItem(CHOICE_KEY) || '';
  } catch {
    return '';
  }
};

const EMPTY = { chatId: null, connectionId: null, schema: null, provider: null, entries: [], text: '', attached: null, busy: false, problem: null };
let running: AbortController | null = null;

/**
 * A message whose reply got lost keeps its key, so sending it again asks and
 * pays once. After any answer from the server the next try is a new one.
 */
let unanswered: { key: string; body: string } | null = null;
async function sendOnce<B, T>(body: B, call: (body: B, key: string) => Promise<T>): Promise<T> {
  const same = JSON.stringify(body);
  if (unanswered?.body !== same) {
    // Not randomUUID: a page on plain http has none.
    unanswered = { key: Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join('-'), body: same };
  }
  try {
    const reply = await call(body, unanswered.key);
    unanswered = null;
    return reply;
  } catch (e: unknown) {
    if (e instanceof ApiError) unanswered = null;
    throw e;
  }
}

const shown = ({ items, used }: AssistantReply): Entry[] => [
  ...items.map((item): Entry => ({ from: 'ai', item })),
  ...(used.input + used.output > 0 ? [{ from: 'fox', used } as const] : []),
];
/** A request nobody answered is closed by whatever comes next. */
const settle = (entries: Entry[], answer: 'yes' | 'no', requestId?: string): Entry[] =>
  entries.map((e) =>
    e.from === 'ai' && e.item.kind === 'request' && !e.answer && (!requestId || e.item.requestId === requestId) ? { ...e, answer } : e
  );

export const useChat = create<ChatState>((set, get) => {
  /** Run one exchange. A late answer after Stop or New chat is dropped. */
  const exchange = async (work: (signal: AbortSignal) => Promise<void>, failed: (message: string) => void) => {
    const mine = new AbortController();
    running = mine;
    set({ busy: true, problem: null });
    try {
      await work(mine.signal);
    } catch (e: unknown) {
      if (running === mine) failed(e instanceof Error ? e.message : 'The AI could not answer.');
    } finally {
      if (running === mine) {
        running = null;
        set({ busy: false });
      }
    }
  };

  return {
    ...EMPTY,
    choice: remembered(),
    write: (text) => set({ text }),
    choose: (choice) => {
      set({ choice });
      try {
        localStorage.setItem(CHOICE_KEY, choice);
      } catch {
        // Private windows: it lasts until the page closes.
      }
    },
    attach: (attached) => set({ attached }),

    send: async (connectionId, passwordFor) => {
      const { busy, text, attached, choice, chatId, entries, schema } = get();
      if (busy || (!text.trim() && !attached)) return;
      const password = passwordFor(connectionId);
      set({
        text: '',
        attached: null,
        connectionId,
        entries: [...settle(entries, 'no'), { from: 'person', text: text.trim(), attached }],
      });
      await exchange(
        async (signal) => {
          const reply = await sendOnce(
            {
              connectionId,
              ...(choice ? { choice } : {}),
              ...(chatId ? { chatId } : {}),
              ...(password ? { password } : {}),
              ...(text.trim() ? { text: text.trim() } : {}),
              ...(schema && !chatId ? { schema } : {}),
              ...(attached?.sql ? { sql: attached.sql } : {}),
              ...(attached?.error?.trim() ? { error: attached.error.trim() } : {}),
              ...(attached?.report ? { report: attached.report } : {}),
            },
            (body, key) => sendToAssistant(body, key, signal)
          );
          if (!signal.aborted) set((s) => ({ chatId: reply.chatId, provider: reply.used.provider, entries: [...s.entries, ...shown(reply)] }));
        },
        // The server forgot the message too: back to the box, to send again.
        (problem) => set((s) => ({ problem, text: s.text || text, attached: s.attached ?? attached, entries: s.entries.slice(0, -1) }))
      );
    },

    answer: async (requestId, approve, passwordFor) => {
      const { busy, chatId, connectionId } = get();
      if (busy || !chatId || !connectionId) return;
      const password = passwordFor(connectionId);
      set((s) => ({ entries: settle(s.entries, approve ? 'yes' : 'no', requestId) }));
      await exchange(
        async (signal) => {
          const reply = await sendOnce({ chatId, requestId, approve, ...(password ? { password } : {}) }, (body, key) => answerAssistant(body, key, signal));
          if (!signal.aborted) set((s) => ({ entries: [...s.entries, ...shown(reply)] }));
        },
        (problem) => set({ problem })
      );
    },

    stop: () => {
      if (!running) return;
      running.abort();
      running = null;
      const last = get().entries.at(-1);
      if (last?.from === 'person') {
        set((s) => ({ busy: false, text: s.text || last.text, attached: s.attached ?? last.attached, entries: s.entries.slice(0, -1) }));
      } else {
        const ran = last?.from === 'ai' && last.answer === 'yes';
        set({ busy: false, problem: ran ? 'Stopped. The query may have run already, and its rows may have been sent.' : 'Stopped.' });
      }
    },

    reset: () => {
      running?.abort();
      running = null;
      set(EMPTY);
    },
  };
});
