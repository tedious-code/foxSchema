/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One turn with any AI that speaks the OpenAI "chat completions" API: OpenAI,
 * Gemini, Mistral, Groq, OpenRouter, or a local one such as Ollama.
 *
 * Only what all of them take is sent. The chat keeps its history in Claude's
 * blocks; this translates both ways.
 */
import { randomUUID } from 'node:crypto';
import { AiError } from '../../core/ai-error';
import { callAi, count, isMetadataHost, MODELS_MAX_BYTES } from '../../core/ai-http';
import type { AiAdapter, AiTarget, Block, ModelAnswer, ModelRequest, Turn } from '../../core/types';

interface ToolCall {
  id?: string;
  function?: { name?: string; arguments?: unknown };
}
interface Message {
  role?: string;
  content?: string | null;
  tool_calls?: ToolCall[] | null;
  reasoning_content?: unknown;
}
interface Completion {
  choices?: Array<{ finish_reason?: string; message?: Message }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null };
}

/** An answer as the AI wrote it. Gemini refuses a tool call that comes back without its signature. */
const ORIGINAL = 'original_message';
/** Defensive cap matching the Anthropic adapter so a runaway response cannot exhaust budget. */
const MAX_TOKENS = 16_000;

const invalid = (message: string): AiError => new AiError('invalid_input', message);

/** http only where the key and the question stay on your own network. */
const isOwnNetwork = (host: string): boolean =>
  host === '[::1]' ||
  !/[.:]/.test(host) ||
  /\.(local|internal|lan)$/.test(host) ||
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$/.test(host);
/** Where cloud machines keep their own credentials. */
const isMetadata = (host: string): boolean => isMetadataHost(host);

export function parseBaseUrl(value: unknown): string {
  let url: URL;
  try {
    url = new URL(typeof value === 'string' ? value.trim() : '');
  } catch {
    throw invalid('Enter the full address of the AI, such as https://api.example.com/v1.');
  }
  const host = url.hostname.replace(/\.$/, '');
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash || isMetadata(host)) {
    throw invalid('Fox cannot use this address for an AI.');
  }
  if (url.protocol === 'http:' && !isOwnNetwork(host)) throw invalid('Use https: over http, others could read the key and the questions.');
  return url.href.replace(/\/+$/, '');
}

const headers = (apiKey: string): Record<string, string> => ({
  'content-type': 'application/json',
  ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
});

/** The models this key may use. Costs nothing: no question is asked. */
async function listModels({ provider, baseUrl, apiKey }: AiTarget): Promise<string[]> {
  const answer = await callAi<{ data?: Array<{ id?: unknown }> }>(
    provider,
    `${baseUrl}/models`,
    { headers: headers(apiKey) },
    undefined,
    { maxBytes: MODELS_MAX_BYTES }
  );
  const ids = Array.isArray(answer?.data) ? answer.data.map((m) => m?.id) : [];
  const names = ids.filter((id): id is string => typeof id === 'string' && isModelName(id));
  return [...new Set(names)].sort().slice(0, 1_000);
}

export const isModelName = (name: string): boolean => /^[\x21-\x7e]{1,200}$/.test(name);

function toMessages(turn: Turn): object[] {
  const original = turn.content.find((b) => b.type === ORIGINAL);
  if (original) return [original.message as object];
  const results = turn.content
    .filter((b) => b.type === 'tool_result')
    .map((b) => ({ role: 'tool', tool_call_id: b.tool_use_id, content: b.content }));
  const text = turn.content.filter((b) => b.type === 'text').map((b) => b.text);
  return [...results, ...(text.length ? [{ role: turn.role, content: text.join('\n\n') }] : [])];
}

function inputOf(call: ToolCall): unknown {
  const given = call.function?.arguments;
  if (typeof given !== 'string') return given ?? {};
  try {
    return JSON.parse(given);
  } catch {
    return {}; // the tool then refuses it, and says so
  }
}

async function ask(request: ModelRequest): Promise<ModelAnswer> {
  const { provider, baseUrl, apiKey, model, system, tools, messages, mustAnswer, signal } = request;
  const answer = await callAi<Completion>(
    provider,
    `${baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: headers(apiKey),
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        messages: [{ role: 'system', content: system }, ...messages.flatMap(toMessages)],
        // Not every one knows `tool_choice: none`; without tools there is nothing to call.
        ...(mustAnswer
          ? {}
          : {
              tools: (tools as Array<{ name: string; description: string; input_schema: object }>).map((t) => ({
                type: 'function',
                function: { name: t.name, description: t.description, parameters: t.input_schema },
              })),
            }),
      }),
    },
    signal
  );
  const choice = answer?.choices?.[0];
  if (!choice?.message) throw new AiError('unavailable', 'The AI answer was empty. Try again.');
  if (choice.finish_reason === 'content_filter') throw new AiError('unavailable', 'The AI declined to answer this one. Try asking in another way.');
  if (choice.finish_reason === 'length') throw new AiError('unavailable', 'The AI answer was too long. Ask about a smaller piece.');

  const { message } = choice;
  const calls = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map((c) => ({ ...c, id: c.id || `call_${randomUUID()}` }));
  // Some local models print their thinking first.
  const text = typeof message.content === 'string' ? message.content.replace(/^\s*<think>[\s\S]*?<\/think>/, '').trim() : '';
  if (!text && calls.length === 0) throw new AiError('unavailable', 'The AI answer was empty. Try again.');
  const content: Block[] = [
    {
      type: ORIGINAL,
      message: {
        role: 'assistant',
        content: text || null,
        ...(calls.length ? { tool_calls: calls } : {}),
        ...(calls.length && message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}),
      },
    },
    ...(text ? [{ type: 'text', text }] : []),
    ...calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.function?.name ?? '', input: inputOf(c) })),
  ];
  const usage = answer.usage;
  return {
    content,
    tokens: { input: count(usage?.prompt_tokens), cached: count(usage?.prompt_tokens_details?.cached_tokens), output: count(usage?.completion_tokens) },
  };
}

export const openAiAdapter: AiAdapter = { ask, listModels };
