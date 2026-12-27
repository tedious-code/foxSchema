/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { costOf, notListed, pickModel, SERVICES, parseBaseUrl } from './index';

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
