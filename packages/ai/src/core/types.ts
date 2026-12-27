/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What a provider adapter takes and gives.
 */
/** Content blocks as Claude writes them. Claude's own go back exactly as they came. */
export type Block = { type: string; [key: string]: unknown };
export interface Turn {
  role: 'user' | 'assistant';
  content: Block[];
}

export type Effort = 'low' | 'medium' | 'high';

/** Whom to ask. */
export interface AiTarget {
  /** Which API it speaks: a name in `ADAPTERS`. */
  adapter: AdapterName;
  /** The name people know it by. */
  provider: string;
  /** Not needed by an adapter that has an address of its own. */
  baseUrl?: string;
  /** Empty for a local AI that takes none. */
  apiKey: string;
}

export interface ModelRequest extends AiTarget {
  model: string;
  effort: Effort;
  system: string;
  tools: readonly object[];
  messages: readonly Turn[];
  /** Take the tools away for this turn: it has to answer. */
  mustAnswer: boolean;
  signal?: AbortSignal;
}

/** `input` includes `cached`, the part read from the AI's cache at a lower price. */
export interface Tokens {
  input: number;
  cached: number;
  output: number;
}
export interface ModelAnswer {
  content: Block[];
  tokens: Tokens;
}

export type AdapterName = 'anthropic' | 'openai';

/** One API. To support another, write this and add it to `ADAPTERS`. */
export interface AiAdapter {
  /** One turn of a conversation. */
  ask(request: ModelRequest): Promise<ModelAnswer>;
  /** The models this key may use. Asks no question, so it costs nothing. */
  listModels(target: AiTarget): Promise<string[]>;
}
