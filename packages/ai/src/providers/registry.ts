/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Every API Fox speaks, and every service it knows by name.
 *
 * A service that speaks one of these APIs is one entry in `SERVICES`. A new API
 * is a folder here with an `AiAdapter`, and one entry in `ADAPTERS`.
 */
import { AiDown } from '../core/ai-error';
import type { AdapterName, AiAdapter, AiTarget, ModelAnswer, ModelRequest } from '../core/types';
import { anthropicAdapter } from './anthropic/anthropic.adapter';
import { openAiAdapter } from './openai/openai.adapter';

const ADAPTERS: Record<AdapterName, AiAdapter> = { anthropic: anthropicAdapter, openai: openAiAdapter };

export interface AiService {
  name: string;
  adapter: AdapterName;
  baseUrl: string;
  /** Where its keys are made. Without one it needs no key. */
  keyPage?: string;
}

/** Offered by name when an admin adds an AI. Any other address works too. */
export const SERVICES: readonly AiService[] = [
  { name: 'OpenAI', adapter: 'openai', baseUrl: 'https://api.openai.com/v1', keyPage: 'https://platform.openai.com/api-keys' },
  { name: 'Google Gemini', adapter: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyPage: 'https://aistudio.google.com/apikey' },
  { name: 'Mistral', adapter: 'openai', baseUrl: 'https://api.mistral.ai/v1', keyPage: 'https://console.mistral.ai/api-keys' },
  { name: 'Groq', adapter: 'openai', baseUrl: 'https://api.groq.com/openai/v1', keyPage: 'https://console.groq.com/keys' },
  { name: 'DeepSeek', adapter: 'openai', baseUrl: 'https://api.deepseek.com/v1', keyPage: 'https://platform.deepseek.com/api_keys' },
  { name: 'xAI', adapter: 'openai', baseUrl: 'https://api.x.ai/v1', keyPage: 'https://console.x.ai' },
  { name: 'OpenRouter', adapter: 'openai', baseUrl: 'https://openrouter.ai/api/v1', keyPage: 'https://openrouter.ai/settings/keys' },
  { name: 'Ollama', adapter: 'openai', baseUrl: 'http://localhost:11434/v1' },
];

export const askAi = (request: ModelRequest): Promise<ModelAnswer> => ADAPTERS[request.adapter].ask(request);
export const listModels = (target: AiTarget): Promise<string[]> => ADAPTERS[target.adapter].listModels(target);

export interface ConnectionTest {
  /** The models this key may use, as the AI names them. */
  models: string[];
  /** False when the AI lists its models to anyone: the key may still be wrong. */
  keyChecked: boolean;
}

/** Whether an AI answers and takes the key. No question is asked, so it costs nothing. */
export async function testAi(target: AiTarget): Promise<ConnectionTest> {
  const models = await listModels(target);
  if (!target.apiKey) return { models, keyChecked: false };
  const keyChecked = await listModels({ ...target, apiKey: '' }).then(
    () => false,
    (error: unknown) => !(error instanceof AiDown)
  );
  return { models, keyChecked };
}

/** Gemini lists `models/<name>` and Ollama `<name>:latest`; both also answer to the name alone. */
const plainName = (model: string): string => model.replace(/^models\//, '').replace(/:latest$/, '');

/** Those of `wanted` the AI does not list. */
export function notListed(wanted: readonly string[], listed: readonly string[]): string[] {
  const known = new Set(listed.map(plainName));
  return wanted.filter((m) => !known.has(plainName(m)));
}
