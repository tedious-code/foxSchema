/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Block } from '../../core/types';
import { askAi } from '../registry';

const KEY = 'test-ai-key-0001';
const claude = vi.fn();
vi.stubGlobal('fetch', claude);
beforeEach(() => void claude.mockReset());
afterAll(() => void vi.unstubAllGlobals());

const message = (content: Block[], stop_reason = 'end_turn') => new Response(JSON.stringify({ stop_reason, content }));
const says = (text: string) => message([{ type: 'text', text }]);
const script = (answer: Response) => claude.mockResolvedValueOnce(answer);
const sent = () => {
  const [, init] = claude.mock.calls.at(-1)! as [string, { headers: Record<string, string>; body: string }];
  return { headers: init.headers, body: JSON.parse(init.body) as object };
};

describe('Anthropic', () => {
  const request = { adapter: 'anthropic' as const, provider: 'Anthropic', apiKey: KEY, model: 'claude-haiku-5-5', effort: 'low' as const, system: 's', tools: [], messages: [], mustAnswer: false };
  const failure = async (answer: Response | Error) => {
    if (answer instanceof Error) claude.mockRejectedValue(answer);
    else claude.mockResolvedValue(answer);
    return askAi(request).then(
      () => '',
      (e: Error) => e.message
    );
  };

  it('says what to do about each failure, without the key or its words', async () => {
    const quoted = (status: number) => new Response(`key ${KEY} is bad`, { status });
    expect(await failure(quoted(401))).toMatch(/did not accept the AI key/);
    expect(await failure(quoted(402))).toMatch(/billing/);
    expect(await failure(quoted(429))).toMatch(/limit/);
    expect(await failure(quoted(529))).toMatch(/busy/);
    expect(await failure(new TypeError(`fetch failed ${KEY}`))).toMatch(/could not reach/);
    expect(await failure(quoted(400))).not.toContain(KEY);
  });

  it('gives no answer when the model declined, ran out of room or did not finish', async () => {
    const text = [{ type: 'text', text: 'x' }];
    expect(await failure(message(text, 'refusal'))).toMatch(/declined/);
    expect(await failure(message(text, 'max_tokens'))).toMatch(/too long/);
    expect(await failure(message(text, 'pause_turn'))).toMatch(/did not finish/);
    expect(await failure(message([]))).toMatch(/empty/);
    expect(await failure(new Response('{'))).toMatch(/cut off/);
  });

  it('asks Haiku without the fallback it does not have', async () => {
    await failure(says('ok'));
    expect(sent().body).not.toHaveProperty('fallbacks');
    expect(sent().headers).not.toHaveProperty('anthropic-beta');
  });

  it('drops the tool calls and thinking of a model that was replaced midway', async () => {
    const took = { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } };
    script(message([{ type: 'thinking' }, { type: 'text', text: 'x' }, { type: 'tool_use', id: '1' }, took, { type: 'text', text: 'y' }]));
    expect((await askAi(request)).content).toEqual([{ type: 'text', text: 'x' }, took, { type: 'text', text: 'y' }]);
  });
});
