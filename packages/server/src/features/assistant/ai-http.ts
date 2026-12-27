/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What every AI service has in common: one request, and what to say when it
 * fails. Neither the key, the question nor the answer is ever logged, and an
 * error says what to do without quoting them.
 */
import { ServiceError } from '../../platform/contracts/actor';

const TIMEOUT_MS = 120_000;

/** Content blocks as Claude writes them. Claude's own go back exactly as they came. */
export type Block = { type: string; [key: string]: unknown };
export interface Turn {
  role: 'user' | 'assistant';
  content: Block[];
}

export type Effort = 'low' | 'medium' | 'high';

/** Whom to ask. Without `baseUrl` it is Claude. */
export interface AiTarget {
  provider: string;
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

/** It did not answer or has no room: worth pausing for, unlike a bad key. */
export class AiDown extends ServiceError {}

const WHERE = 'App users & roles → AI';

function refusalFor(who: string, status: number, retryAfter: string | null): ServiceError {
  const wait = Number(retryAfter);
  const later = Number.isFinite(wait) && wait > 0 ? { retryAfterSec: Math.ceil(wait) } : undefined;
  if (status === 401) return new ServiceError('unavailable', `${who} did not accept the AI key. An admin can replace it in ${WHERE}.`);
  if (status === 402) return new ServiceError('unavailable', `The ${who} account behind the AI key has a billing problem or no credit left.`);
  if (status === 403) return new ServiceError('unavailable', `The AI key may not use this model. An admin can choose another in ${WHERE}.`);
  if (status === 404) return new ServiceError('unavailable', `${who} does not offer the chosen model to this key. An admin can choose another in ${WHERE}.`);
  if (status === 413) return new ServiceError('payload_too_large', 'The question is too large for the AI.');
  if (status === 429) return new AiDown('unavailable', `The AI key has reached its limit at ${who}. Try again in a little while.`, later);
  if (status >= 500) return new AiDown('unavailable', `${who} is busy or has a problem right now. Try again in a little while.`, later);
  // A 400 is mostly Fox's own mistake, but an empty balance is one too.
  return new ServiceError(
    'unavailable',
    `${who} refused the request (${status}). Check that the account behind the AI key has credit and that the model can use tools.`
  );
}

/** The answer's JSON. */
export async function callAi<T>(who: string, url: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const failed = (otherwise: ServiceError): ServiceError => {
    if (signal?.aborted) return new ServiceError('unavailable', 'Stopped.');
    return timeout.aborted ? new AiDown('timeout', 'The AI took too long to answer. Try a shorter question or a faster model.') : otherwise;
  };
  let res: Response;
  try {
    // A redirect would carry the key to another host.
    res = await fetch(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch {
    throw failed(new AiDown('unavailable', `Fox could not reach ${who}. Check that this server can connect to it.`));
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw refusalFor(who, res.status, res.headers.get('retry-after'));
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw failed(new ServiceError('unavailable', 'The AI answer was cut off. Try again.'));
  }
}

export const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
