/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The AI assistant's contract between the server and the web app.
 *
 * It talks and drafts. To read rows it has to ask, each time, and the server
 * runs only the query the person approved.
 */

export const ASSISTANT_MAX_QUESTION = 4_000;
export const ASSISTANT_MAX_SQL = 50_000;
export const ASSISTANT_MAX_ERROR = 4_000;
export const ASSISTANT_MAX_REPORT = 50_000;
/** Messages and answers in any 24 hours, until an admin sets other numbers. */
export const ASSISTANT_DAILY_PER_PERSON = 100;
export const ASSISTANT_DAILY_TOTAL = 500;
export const ASSISTANT_DAILY_MAX = 100_000;
export const ASSISTANT_DAILY_TOKENS = 5_000_000;
export const ASSISTANT_DAILY_TOKENS_MAX = 1_000_000_000;
export const CLAUDE_PROVIDER = 'Anthropic';

export interface AssistantModel {
  id: string;
  label: string;
  note: string;
}

/** Claude's models. The first is the default. */
export const ASSISTANT_MODELS: readonly AssistantModel[] = [
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    note: 'Best answers. Anthropic keeps requests to this model for 30 days.',
  },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', note: 'Good answers at a lower price.' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Lowest price. Best for short, simple queries.' },
];

/** A model of any connected AI. `id` is Claude's own, or `<AI's id>/<model>`. */
export interface AssistantModelChoice {
  id: string;
  label: string;
  /** Who receives what is sent to it. */
  provider: string;
}

/** The model behind each mode. */
export interface AssistantModes {
  fast: string;
  save: string;
  deep: string;
}

export const ASSISTANT_MODES = [
  { id: 'auto', label: 'Auto', note: 'Fox picks: the Save model for a simple question, the standard one for SQL and errors, Deep think for slow queries and design.' },
  { id: 'fast', label: 'Fastest', note: 'Thinks least. For quick, simple queries.' },
  { id: 'save', label: 'Save', note: 'The low-cost model.' },
  { id: 'deep', label: 'Deep think', note: 'Thinks longest. For hard queries, tuning and design. Uses the most tokens.' },
] as const;

/** What the editor needs to know: on, for which of this workspace's connections, and which AIs. */
export interface AssistantStatus {
  enabled: boolean;
  connectionIds: string[];
  models: AssistantModelChoice[];
  modes: AssistantModes & { standard: string };
}

/** One message from the person. Without `chatId` it starts a chat. */
export interface AssistantMessage {
  chatId?: string;
  connectionId: string;
  /** Session password of a connection saved without one. */
  password?: string;
  text?: string;
  /** The schema a new chat is about, when it is not the connection's own. */
  schema?: string;
  /** SQL from the editor or another screen, and the error it failed with. */
  sql?: string;
  error?: string;
  /** What a Fox screen shows, such as a health report. */
  report?: string;
  /** A mode or a model's id; `auto` when left out. */
  choice?: string;
}

/** The person's answer to a query the AI asked to run. Names it; cannot change it. */
export interface AssistantDecision {
  chatId: string;
  requestId: string;
  approve: boolean;
  password?: string;
}

/** Harm Fox found in SQL by its own fixed rules, not by asking an AI. */
export interface AssistantRisk {
  /** `error`: it can lose data, fail, or reach outside the database. */
  severity: 'error' | 'warning';
  message: string;
  /** What to do instead. */
  fix: string;
}

export type AssistantItem =
  | { kind: 'text'; text: string }
  /** Drafted SQL. `changes`: it would change data, structure or privileges. */
  | { kind: 'sql'; sql: string; changes: boolean; risks: AssistantRisk[] }
  /** What Fox found in the SQL the person sent. */
  | { kind: 'risks'; risks: AssistantRisk[] }
  /** Passwords or keys in what the person sent were replaced by `***`. */
  | { kind: 'hid' }
  /** Fox left out part of an answer. */
  | { kind: 'left_out'; why: string }
  /** The structure of these tables was sent. */
  | { kind: 'looked'; tables: string[]; leftOut: number; /** When it is not the chat's own. */ connection?: string }
  /** The names of these connections were sent, for a workflow. */
  | { kind: 'connections'; names: string[] }
  /** A workflow the AI drafted and Fox checked. It is not saved, and nothing has run. */
  | { kind: 'workflow'; name: string; document: Record<string, unknown>; steps: AssistantWorkflowStep[]; connections: Array<{ id: string; name: string }> }
  /** The AI asks to run this and read the rows. Nothing has run. */
  | {
      kind: 'request';
      requestId: string;
      sql: string;
      reason: string;
      maxRows: number;
      /** The database itself also refuses a write in this session. */
      databaseReadOnly: boolean;
      /** Whose AI gets the rows. */
      sendsTo: string;
    }
  /** Fox refused a query the AI wanted, so nobody was asked. */
  | { kind: 'blocked'; why: string }
  /** The question was not about databases or SQL, so it was not answered. */
  | { kind: 'off_topic' }
  /** What was sent after the person allowed it. */
  | { kind: 'rows'; columns: string[]; rows: string[][]; more: boolean; sentTo: string }
  /** An allowed query failed. */
  | { kind: 'failed'; error: string };

export interface AssistantWorkflowStep {
  /** What the AI says it does. */
  what: string;
  type: string;
  connection?: string;
  /** The table or file it writes. */
  into?: string;
  sql?: string;
  /** Code it runs on a value, as `column = expression`. */
  code?: string[];
  /** It would change data or structure. */
  changes: boolean;
}

/** What one answer took. `input` includes `cached`, which costs less. */
export interface AssistantUsed {
  model: string;
  provider: string;
  input: number;
  cached: number;
  output: number;
  seconds: number;
}

export interface AssistantReply {
  chatId: string;
  items: AssistantItem[];
  used: AssistantUsed;
}

/** One line of the record an admin can read. */
export interface AssistantActivity {
  id: string;
  at: string;
  userEmail: string | null;
  connectionName: string;
  /** `asked`: a message was sent. `blocked`: Fox refused a query the AI wanted, or left out what it wrote. */
  action: 'asked' | 'approved' | 'declined' | 'blocked' | 'off_topic';
  sql: string | null;
  /** Rows sent, or why it was blocked or failed. */
  detail: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** An AI that speaks the OpenAI chat API. */
export interface AssistantProvider {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  /** `none`: it takes no key. `unreadable`: saved under another install's key, so remove the AI and add it again. */
  key?: AssistantKeyState;
  /** It is not answering; Fox tries it again after this many seconds. */
  pausedSec?: number;
}

export type AssistantKeyState = 'saved' | 'none' | 'unreadable';

/** A service an admin can choose by name. */
export interface AssistantService {
  name: string;
  baseUrl: string;
  /** Where its keys are made. Without one it needs no key. */
  keyPage?: string;
}

/** US dollars for a million tokens, as an admin typed them. */
export interface AssistantPrice {
  input: number;
  /** For tokens read from the AI's cache; the input price when left out. */
  cached?: number;
  output: number;
}

export const ASSISTANT_PRICE_MAX = 10_000;

/** What a free connection test found. */
export interface AssistantTest {
  ok: true;
  /** Chosen models the AI did not list. */
  notListed: string[];
  /** False when the AI lists its models without a key too, so the key may still be wrong. */
  keyChecked: boolean;
}

export const ASSISTANT_USAGE_DAYS = [7, 30, 90] as const;

export interface AssistantUsageLine {
  /** A day (UTC), a person's email or a model. */
  name: string;
  messages: number;
  /** Includes `cached`. */
  input: number;
  cached: number;
  output: number;
  /** An estimate in US dollars, for the models with a price; null when none has one. */
  cost: number | null;
}

/** Tokens the AIs used, for this whole install. */
export interface AssistantUsage {
  days: number;
  total: AssistantUsageLine | null;
  byDay: AssistantUsageLine[];
  byPerson: AssistantUsageLine[];
  byModel: AssistantUsageLine[];
  /** Models without a price: no cost includes them. */
  unpriced: string[];
}

export interface AssistantProviderInput {
  name: string;
  baseUrl: string;
  /** Empty for a local AI that takes none. */
  apiKey: string;
  models: string[];
}

/** The admin screen. The key itself is never returned. */
export interface AssistantSettings {
  enabled: boolean;
  hasKey: boolean;
  /** Claude's key and state. `none`: not set up. */
  claude: { key: AssistantKeyState; pausedSec?: number };
  /** Services to choose from when adding an AI. */
  services: AssistantService[];
  /** By model id. */
  prices: Record<string, AssistantPrice>;
  model: string;
  /** The AI may ask a person to run a query and read its rows. Off by default. */
  mayAskForRows: boolean;
  /** A workflow's AI step may send the records that reach it. Off by default. */
  workflowsMaySend: boolean;
  /** Messages and answers in any 24 hours, for one person and for this whole install. */
  dailyPerPerson: number;
  dailyTotal: number;
  /** Of `dailyTotal`, in the last 24 hours. */
  usedToday: number;
  /** Read and written by the AIs in any 24 hours, for this whole install. */
  dailyTokens: number;
  /** The last 24 hours, by model, most first. */
  tokensToday: Array<{ model: string; messages: number; input: number; output: number }>;
  /** AIs besides Claude. Their keys are never returned either. */
  others: AssistantProvider[];
  /** Every model that can be chosen now. */
  models: AssistantModelChoice[];
  modes: AssistantModes;
  /** This workspace's connections, and whether the assistant may use each. */
  connections: Array<{ id: string; name: string; dialect: string; allowed: boolean }>;
}

export interface AssistantSettingsInput {
  enabled?: boolean;
  /** A new key replaces the stored one; an empty string removes it. */
  apiKey?: string;
  model?: string;
  mayAskForRows?: boolean;
  workflowsMaySend?: boolean;
  dailyPerPerson?: number;
  dailyTotal?: number;
  dailyTokens?: number;
  modes?: Partial<AssistantModes>;
  /** By model id; null removes a price. */
  prices?: Record<string, AssistantPrice | null>;
  connectionIds?: string[];
}
