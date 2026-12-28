/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One turn of a conversation with Claude.
 *
 * Plain `fetch`, no SDK: it is one endpoint.
 */
import { AiError } from '../../core/ai-error';
import { callAi, count, MODELS_MAX_BYTES } from '../../core/ai-http';
import type { AiAdapter, Block, ModelAnswer, ModelRequest, Tokens } from '../../core/types';

const API_VERSION = '2026-10-21';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Thinking counts towards it, so a short answer still needs room. */
const MAX_TOKENS = 16_000;

/** The API's address; `FOX_ANTHROPIC_URL` points it at a gateway of your own. */
const endpoint = (path: string): string =>
  `${(process.env.FOX_ANTHROPIC_URL?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '')}${path}`;

const headers = (apiKey: string): Record<string, string> => ({
  'x-api-key': apiKey,
  'anthropic-version': API_VERSION,
  'content-type': 'application/json',
});

async function listModels({ provider, apiKey }: { provider: string; apiKey: string }): Promise<string[]> {
  const answer = await callAi<{ data?: Array<{ id?: unknown }> }>(
    provider,
    endpoint('/v1/models?limit=1000'),
    { headers: headers(apiKey) },
    undefined,
    { maxBytes: MODELS_MAX_BYTES }
  );
  return (Array.isArray(answer?.data) ? answer.data : []).flatMap((m) => (typeof m?.id === 'string' ? [m.id] : []));
}

/**
 * What may be sent back of an answer. Where another model took over, the first
 * one's thinking and tool calls go; its text and the marker stay in place.
 */
function returnable(content: readonly Block[]): Block[] {
  const last = content.map((b) => b.type).lastIndexOf('fallback');
  return content.filter((b, i) => i >= last || b.type === 'text' || b.type === 'fallback');
}

interface Usage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
  /** One entry for each attempt, when another model took over. All are billed. */
  iterations?: Usage[] | null;
}

function tokensOf(usage: Usage | undefined): Tokens {
  const attempts = usage?.iterations?.length ? usage.iterations : [usage ?? {}];
  const total = { input: 0, cached: 0, output: 0 };
  for (const a of attempts) {
    const cached = count(a.cache_read_input_tokens);
    total.input += count(a.input_tokens) + count(a.cache_creation_input_tokens) + cached;
    total.cached += cached;
    total.output += count(a.output_tokens);
  }
  return total;
}

async function ask(request: ModelRequest): Promise<ModelAnswer> {
  const { apiKey, model, effort, system, tools, messages, mustAnswer, signal } = request;
  // Haiku has no fallback model. It still has to read a chat another model's fallback is part of.
  const fallback = !model.startsWith('claude-haiku');
  const beta = fallback || messages.some((m) => m.content.some((b) => b.type === 'fallback'));
  const message = await callAi<{ stop_reason?: string; content?: Block[]; usage?: Usage }>(
    'Anthropic',
    endpoint('/v1/messages'),
    {
      method: 'POST',
      headers: { ...headers(apiKey), ...(beta ? { 'anthropic-beta': FALLBACK_BETA } : {}) },
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        // The structure is sent with every turn; the cache makes the repeats cheap.
        cache_control: { type: 'ephemeral' },
        system,
        // `tool_choice` is refused without tools.
        ...(tools.length ? { tools, tool_choice: mustAnswer ? { type: 'none' } : { type: 'auto', disable_parallel_tool_use: true } } : {}),
        messages,
        output_config: { effort },
        ...(fallback ? { fallbacks: 'default' } : {}),
      }),
    },
    signal
  );
  if (message.stop_reason === 'refusal') throw new AiError('unavailable', 'The AI declined to answer this one. Try asking in another way.');
  if (message.stop_reason === 'max_tokens') throw new AiError('unavailable', 'The AI answer was too long. Ask about a smaller piece.');
  if (message.stop_reason === 'model_context_window_exceeded') throw new AiError('unavailable', 'This chat is too long for the AI. Start a new one.');
  if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'tool_use') {
    throw new AiError('unavailable', 'The AI did not finish its answer. Try again.');
  }
  if (!Array.isArray(message.content) || message.content.length === 0) throw new AiError('unavailable', 'The AI answer was empty. Try again.');
  return { content: returnable(message.content), tokens: tokensOf(message.usage) };
}

export const anthropicAdapter: AiAdapter = { ask, listModels };
