/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { costOf, notListed, pickModel, SERVICES, parseBaseUrl, askAi } from './index';
import { callAi, isMetadataIp, createAiPinnedLookup } from './core/ai-http';

const models = { fast: 'f', save: 's', standard: 'n', deep: 'd' };

describe('the router', () => {
  it.each([
    [{ text: 'list the orders' }, 's'],
    [{ text: 'fix it', error: 'syntax' }, 'n'],
    [{ text: 'why is this slow' }, 'd'],
  ])('Auto takes %j to %s', (message, model) => {
    expect(pickModel('auto', message, models).model).toBe(model);
  });

  it('takes a mode or a model as it was chosen, and Auto never goes down', () => {
    expect(pickModel('fast', { text: 'why is this slow' }, models)).toEqual({ model: 'f', effort: 'low' });
    expect(pickModel('x1/any', {}, models).model).toBe('x1/any');
    expect(pickModel('auto', { text: 'thanks' }, models, 'deep').model).toBe('d');
  });
});

it('counts cached tokens at their own price, or at the full one', () => {
  const tokens = { input: 1_000_000, cached: 500_000, output: 100_000 };
  expect(costOf(tokens, { input: 2, cached: 0.2, output: 10 })).toBeCloseTo(1 + 0.1 + 1);
  expect(costOf(tokens, { input: 2, output: 10 })).toBeCloseTo(3);
});

it('knows a model by the names Gemini and Ollama list it under', () => {
  expect(notListed(['gemini-x', 'llama', 'gone'], ['models/gemini-x', 'llama:latest'])).toEqual(['gone']);
});

it('offers only services whose address it would also accept typed in', () => {
  for (const s of SERVICES) expect(parseBaseUrl(s.baseUrl)).toBe(s.baseUrl);
});

describe('SSRF metadata blocking & connect-time DNS pinning', () => {
  it.each([
    'http://metadata/computeMetadata/v1',
    'https://metadata/v1',
    'http://metadata.google.internal/v1',
    'https://sub.metadata.google.internal/v1',
    'https://metadata.goog/v1',
    'https://169.254.169.254/latest',
    'http://169.254.0.1/v1',
    'https://100.100.100.200/latest',
    'https://192.0.0.192/opc/v2',
    'https://[fe80::1]/v1',
    'https://[fd00:ec2::254]/latest',
    'https://[::ffff:169.254.169.254]/latest',
    'https://[::ffff:a9fe:a9fe]/latest',
    'https://[::ffff:100.100.100.200]/latest',
    'https://[::ffff:6464:64c8]/latest',
    'https://[::ffff:192.0.0.192]/latest',
    'https://[::ffff:c000:c0]/latest',
  ])('refuses metadata address %s in parseBaseUrl', (url) => {
    expect(() => parseBaseUrl(url)).toThrow();
  });

  it.each([
    'http://127.0.0.1:11434/v1',
    'http://[::1]:11434/v1',
    'http://localhost:11434/v1',
    'http://192.168.1.50:11434/v1',
    'http://10.0.0.5:11434/v1',
    'https://api.openai.com/v1',
  ])('allows intentional local and public AI address %s', (url) => {
    expect(parseBaseUrl(url)).toBe(url);
  });

  it('blocks metadata IPs and allows loopback/private/public IPs in isMetadataIp', () => {
    for (const ip of [
      '169.254.169.254',
      '169.254.0.1',
      '100.100.100.200',
      '192.0.0.192',
      'fe80::1',
      'fd00:ec2::254',
      '::ffff:169.254.169.254',
      '::ffff:a9fe:a9fe',
      '::ffff:100.100.100.200',
      '::ffff:6464:64c8',
      '::ffff:192.0.0.192',
      '::ffff:c000:c0',
    ]) {
      expect(isMetadataIp(ip), ip).toBe(true);
    }
    for (const ip of ['127.0.0.1', '::1', '10.0.0.5', '172.16.0.1', '192.168.1.10', '104.18.6.192', '2606:4700::1']) {
      expect(isMetadataIp(ip), ip).toBe(false);
    }
  });

  it('refuses custom hostnames resolving to metadata IPs at connect time while allowing local/public IPs', async () => {
    const runLookup = (records: Array<{ address: string; family: number }>) =>
      new Promise<{ err: Error | null; address?: string }>((resolve) => {
        const lookup = createAiPinnedLookup(async () => records);
        lookup('custom-ai.example.com', {}, (err, address) => resolve({ err, address: typeof address === 'string' ? address : undefined }));
      });

    for (const bad of [
      { address: '169.254.169.254', family: 4 },
      { address: '100.100.100.200', family: 4 },
      { address: '192.0.0.192', family: 4 },
      { address: 'fe80::1', family: 6 },
      { address: 'fd00:ec2::254', family: 6 },
      { address: '::ffff:169.254.169.254', family: 6 },
    ]) {
      const res = await runLookup([bad]);
      expect(res.err).toBeTruthy();
      expect((res.err as { code?: string }).code).toBe('ERR_FOX_AI_METADATA');
    }

    for (const ok of [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
      { address: '192.168.1.25', family: 4 },
      { address: '104.18.6.192', family: 4 },
    ]) {
      const res = await runLookup([ok]);
      expect(res.err).toBeNull();
      expect(res.address).toBe(ok.address);
    }
  });
});

describe('callAi bounded response body & OpenAI max_tokens', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects oversized streamed responses before JSON.parse and cancels the stream', async () => {
    let canceled = false;
    let chunksSent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent += 1;
        if (chunksSent > 10) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(64).fill(97));
      },
      cancel() {
        canceled = true;
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));
    await expect(callAi('TestAI', 'https://api.openai.com/v1/chat/completions', {}, undefined, { maxBytes: 128 })).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringMatching(/too large/i),
    });
    expect(canceled).toBe(true);
  });

  it('rejects responses whose Content-Length exceeds the cap immediately', async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        canceled = true;
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(stream, { status: 200, headers: { 'content-length': '9999999' } }))
    );
    await expect(callAi('TestAI', 'https://api.openai.com/v1/models', {}, undefined, { maxBytes: 1024 })).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringMatching(/too large/i),
    });
    expect(canceled).toBe(true);
  });

  it('sends max_tokens cap in OpenAI chat completions requests', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }))
    );
    vi.stubGlobal('fetch', mockFetch);
    await askAi({
      adapter: 'openai',
      provider: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      effort: 'medium',
      system: 'sys',
      tools: [],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      mustAnswer: true,
    });
    const [, init] = mockFetch.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toMatchObject({ max_tokens: 16_000 });
  });
});
