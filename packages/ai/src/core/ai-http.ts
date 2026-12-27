/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What every AI service has in common: one request, and what to say when it
 * fails. Neither the key, the question nor the answer is ever logged, and an
 * error says what to do without quoting them.
 */
import { AiDown, AiError } from './ai-error';

const TIMEOUT_MS = 120_000;

const WHERE = 'App users & roles → AI';

function refusalFor(who: string, status: number, retryAfter: string | null): AiError {
  const wait = Number(retryAfter);
  const later = Number.isFinite(wait) && wait > 0 ? { retryAfterSec: Math.ceil(wait) } : undefined;
  if (status === 401) return new AiError('unavailable', `${who} did not accept the AI key. An admin can replace it in ${WHERE}.`);
  if (status === 402) return new AiError('unavailable', `The ${who} account behind the AI key has a billing problem or no credit left.`);
  if (status === 403) return new AiError('unavailable', `The AI key may not use this model. An admin can choose another in ${WHERE}.`);
  if (status === 404) return new AiError('unavailable', `${who} does not offer the chosen model to this key. An admin can choose another in ${WHERE}.`);
  if (status === 413) return new AiError('payload_too_large', 'The question is too large for the AI.');
  if (status === 429) return new AiDown('unavailable', `The AI key has reached its limit at ${who}. Try again in a little while.`, later);
  if (status >= 500) return new AiDown('unavailable', `${who} is busy or has a problem right now. Try again in a little while.`, later);
  // A 400 is mostly Fox's own mistake, but an empty balance is one too.
  return new AiError(
    'unavailable',
    `${who} refused the request (${status}). Check that the account behind the AI key has credit and that the model can use tools.`
  );
}

/** The answer's JSON. */
export async function callAi<T>(who: string, url: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const failed = (otherwise: AiError): AiError => {
    if (signal?.aborted) return new AiError('unavailable', 'Stopped.');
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
    throw failed(new AiError('unavailable', 'The AI answer was cut off. Try again.'));
  }
}

export const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
