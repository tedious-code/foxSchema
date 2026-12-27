/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The AI assistant's contract between the server and the web app.
 *
 * It drafts and explains; nothing here runs SQL.
 */

/** `write` a query from a question, `explain` a statement, `fix` one that failed. */
export const ASSISTANT_TASKS = ['write', 'explain', 'fix'] as const;
export type AssistantTask = (typeof ASSISTANT_TASKS)[number];

export const ASSISTANT_MAX_QUESTION = 4_000;
export const ASSISTANT_MAX_SQL = 50_000;
export const ASSISTANT_MAX_ERROR = 4_000;

export interface AssistantModel {
  id: string;
  label: string;
  note: string;
}

/** The first is the default. */
export const ASSISTANT_MODELS: readonly AssistantModel[] = [
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    note: 'Best answers. Anthropic keeps requests to this model for 30 days.',
  },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', note: 'Good answers at a lower price.' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Lowest price. Best for short, simple queries.' },
];

/** What the editor needs to know: on, and for which of this workspace's connections. */
export interface AssistantStatus {
  enabled: boolean;
  connectionIds: string[];
}

export interface AssistantAsk {
  task: AssistantTask;
  connectionId: string;
  /** Session password of a connection saved without one. */
  password?: string;
  question?: string;
  sql?: string;
  error?: string;
}

export interface AssistantAnswer {
  answer: string;
  /** The drafted SQL, or null when there is none to offer. */
  sql: string | null;
  /** The draft would change data, structure or privileges. */
  changes: boolean;
  /** Tables and views whose structure was sent. */
  tables: string[];
  /** Tables and views left out because the schema is large. */
  tablesLeftOut: number;
}

/** The admin screen. The key itself is never returned. */
export interface AssistantSettings {
  enabled: boolean;
  hasKey: boolean;
  model: string;
  /** This workspace's connections, and whether the assistant may use each. */
  connections: Array<{ id: string; name: string; dialect: string; allowed: boolean }>;
}

export interface AssistantSettingsInput {
  enabled?: boolean;
  /** A new key replaces the stored one; an empty string removes it. */
  apiKey?: string;
  model?: string;
  connectionIds?: string[];
}
