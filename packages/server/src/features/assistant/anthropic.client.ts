/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One question to Claude, and its answer as JSON of a known shape.
 *
 * Plain `fetch`, no SDK: it is one endpoint. Neither the key, the question nor
 * the answer is ever logged, and an error says what to do without quoting them.
 */
import { ServiceError } from '../../platform/contracts/actor';

const API_VERSION = '2026-10-21';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const TIMEOUT_MS = 120_000;
/** Thinking counts towards it, so a short answer still needs room. */
const MAX_TOKENS = 16_000;

export interface ModelRequest {
  apiKey: string;
  model: string;
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
}

/** The API's address; `FOX_ANTHROPIC_URL` points it at a gateway of your own. */
const endpoint = (path: string): string =>
  `${(process.env.FOX_ANTHROPIC_URL?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '')}${path}`;

function refusalFor(status: number, retryAfter: string | null): ServiceError {
  const wait = Number(retryAfter);
  const later = Number.isFinite(wait) && wait > 0 ? { retryAfterSec: Math.ceil(wait) } : undefined;
  if (status === 401) return new ServiceError('unavailable', 'Anthropic did not accept the AI key. An admin can replace it in Access control → AI.');
  if (status === 402) return new ServiceError('unavailable', 'The Anthropic account behind the AI key has a billing problem or no credit left.');
  if (status === 403) return new ServiceError('unavailable', 'The AI key may not use this model. An admin can choose another in Access control → AI.');
  if (status === 404) return new ServiceError('unavailable', 'Anthropic does not offer the chosen model to this key. An admin can choose another in Access control → AI.');
  if (status === 413) return new ServiceError('payload_too_large', 'The question is too large for the AI.');
  if (status === 429) return new ServiceError('unavailable', 'The AI key has reached its limit at Anthropic. Try again in a little while.', later);
  if (status >= 500) return new ServiceError('unavailable', 'Anthropic is busy or has a problem right now. Try again in a little while.', later);
  // A 400 is mostly Fox's own mistake, but an empty balance is one too.
  return new ServiceError(
    'unavailable',
    `Anthropic refused the request (${status}). Check that the account behind the AI key has credit and may use this model.`
  );
}

async function send(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    // A redirect would carry the key to another host.
    const res = await fetch(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw refusalFor(res.status, res.headers.get('retry-after'));
    }
    return res;
  } catch (error: unknown) {
    if (error instanceof ServiceError) throw error;
    if (timeout.aborted) throw new ServiceError('timeout', 'The AI took too long to answer. Try a shorter question.');
    throw new ServiceError('unavailable', 'Fox could not reach Anthropic. Check that this server can connect to the internet.');
  }
}

const headers = (apiKey: string): Record<string, string> => ({
  'x-api-key': apiKey,
  'anthropic-version': API_VERSION,
  'content-type': 'application/json',
});

/** Whether the key works and may use the model. Costs nothing: no question is asked. */
export async function checkKey(apiKey: string, model: string): Promise<void> {
  const res = await send(endpoint(`/v1/models/${encodeURIComponent(model)}`), { headers: headers(apiKey) });
  await res.body?.cancel().catch(() => undefined);
}

export async function askModel(request: ModelRequest): Promise<unknown> {
  const { apiKey, model, system, prompt, schema, signal } = request;
  // Haiku has no fallback model.
  const fallback = !model.startsWith('claude-haiku');
  const res = await send(
    endpoint('/v1/messages'),
    {
      method: 'POST',
      headers: { ...headers(apiKey), ...(fallback ? { 'anthropic-beta': FALLBACK_BETA } : {}) },
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        system,
        messages: [{ role: 'user', content: prompt }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        ...(fallback ? { fallbacks: 'default' } : {}),
      }),
    },
    signal
  );

  let message: { stop_reason?: string; content?: Array<{ type?: string; text?: string }> };
  try {
    message = (await res.json()) as typeof message;
  } catch {
    throw new ServiceError('unavailable', 'The AI answer was cut off. Try again.');
  }
  if (message.stop_reason === 'refusal') throw new ServiceError('unavailable', 'The AI declined to answer this one. Try asking in another way.');
  if (message.stop_reason === 'max_tokens') throw new ServiceError('unavailable', 'The AI answer was too long. Ask about a smaller piece.');
  if (message.stop_reason !== 'end_turn') throw new ServiceError('unavailable', 'The AI did not finish its answer. Try again.');
  // After a fallback the answer is in the last text block.
  const text = (message.content ?? []).filter((b) => b.type === 'text').at(-1)?.text ?? '';
  try {
    return JSON.parse(text);
  } catch {
    throw new ServiceError('unavailable', 'The AI answer could not be read. Try again.');
  }
}
