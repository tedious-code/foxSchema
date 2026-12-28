/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Chats in progress: what was said, and the one query that waits for an answer.
 *
 * They live in memory only, so a question and the rows it brought are gone
 * when the chat ends or the server stops. The browser never sends history
 * back: it holds a chat's id, which works only for the person who started it.
 */
import { randomUUID } from 'node:crypto';
import type { Block, Effort, Level, Turn } from '@foxschema/ai';
import type { TableSchema } from '@foxschema/db';
import type { WorkspaceScope } from '../../platform/http/scope';

const KEEP_MS = 60 * 60_000;
const TABLES_FRESH_MS = 60_000;
const TIDY_MS = 60_000;
const PER_PERSON = 5;
const IN_ALL = 200;

/** A query the AI asked to run. Fox keeps the SQL; the person answers by its id. */
export interface Waiting {
  requestId: string;
  toolUseId: string;
  sql: string;
}

export interface Chat {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly connection: { id: string; name: string };
  /** Chosen for this chat; otherwise the connection's own. */
  readonly schema?: string;
  /** Which database the connection pointed at when the chat began. */
  readonly target: string;
  /** Whose AI this is. It never changes: another one would be handed this chat's rows. */
  readonly provider: string;
  /** Asked last, and what Auto made of the messages so far. */
  model: string;
  effort: Effort;
  level?: Level;
  /** Instructions and tools stay as they began: history is tied to them. */
  readonly system: string;
  readonly tools: readonly object[];
  readonly messages: Turn[];
  /** SQL the person sent, to tell their editor commands from the AI's. */
  ownSql: string;
  /** The structure as last read. Let go after a minute: with many tables it is megabytes. */
  tables: TableSchema[] | null;
  tablesAt: number;
  /** Names of those tables, in lower case. They stay. */
  tableNames: ReadonlySet<string>;
  waiting: Waiting | null;
  /** May design workflows, as of the latest message. */
  mayDesign: boolean;
  busy: boolean;
  usedAt: number;
}

export type NewChat = Pick<Chat, 'connection' | 'schema' | 'target' | 'provider' | 'model' | 'effort' | 'system' | 'tools'> & { tables: TableSchema[] };

const namesOf = (tables: TableSchema[]): ReadonlySet<string> => new Set(tables.map((t) => t.name.toLowerCase()));

export class ChatStore {
  private readonly chats = new Map<string, Chat>();

  constructor(private readonly now: () => number = Date.now) {
    // Also when nobody uses the assistant: chats hold rows people let it read.
    setInterval(() => this.tidy(), TIDY_MS).unref();
  }

  setTables(chat: Chat, tables: TableSchema[]): void {
    chat.tables = tables;
    chat.tablesAt = this.now();
    chat.tableNames = namesOf(tables);
  }

  /** The chat's tables, unless they were let go or are too old to trust. */
  freshTables(chat: Chat): TableSchema[] | null {
    return this.now() - chat.tablesAt > TABLES_FRESH_MS ? null : chat.tables;
  }

  start(scope: WorkspaceScope, chat: NewChat): Chat {
    this.sweep();
    const oldestFirst = [...this.chats.values()].sort((a, b) => a.usedAt - b.usedAt);
    const mine = oldestFirst.filter((c) => c.userId === scope.userId);
    if (mine.length >= PER_PERSON) this.chats.delete(mine[0]!.id);
    if (this.chats.size >= IN_ALL) this.chats.delete(oldestFirst[0]!.id);
    const now = this.now();
    const started: Chat = {
      ...chat,
      id: randomUUID(),
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      messages: [],
      ownSql: '',
      tablesAt: now,
      tableNames: namesOf(chat.tables),
      waiting: null,
      mayDesign: false,
      busy: false,
      usedAt: now,
    };
    this.chats.set(started.id, started);
    return started;
  }

  /** Someone else's chat is as absent as one that ended. */
  find(scope: WorkspaceScope, id: string): Chat | undefined {
    this.sweep();
    const chat = this.chats.get(id);
    return chat && chat.userId === scope.userId && chat.workspaceId === scope.workspaceId ? chat : undefined;
  }

  end(chat: Chat): void {
    this.chats.delete(chat.id);
  }

  tidy(): void {
    this.sweep();
    for (const chat of this.chats.values()) {
      if (!this.freshTables(chat)) chat.tables = null;
    }
  }

  private sweep(): void {
    for (const chat of this.chats.values()) {
      if (!chat.busy && this.now() - chat.usedAt > KEEP_MS) this.chats.delete(chat.id);
    }
  }
}

export const toolResult = (toolUseId: string, content: string, isError = false): Block => ({
  type: 'tool_result',
  tool_use_id: toolUseId,
  content,
  ...(isError ? { is_error: true } : {}),
});
