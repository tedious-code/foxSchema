/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * @foxschema/ai — which AIs Fox can ask, how, which one answers, and the cost.
 */
export { AiDown, AiError } from './core/ai-error';
export type { AiTarget, Block, Effort, ModelAnswer, ModelRequest, Tokens, Turn } from './core/types';
export { SERVICES, askAi, listModels, notListed, testAi, type AiService, type ConnectionTest } from './providers/registry';
export { isModelName, parseBaseUrl } from './providers/openai/openai.adapter';
export { aiOf, pickModel, type Level, type Picked } from './router/router';
export { costOf, type Price } from './usage/cost';
