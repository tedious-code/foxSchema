/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which model answers: the person's choice of a mode or a model, and what
 * Auto makes of a message.
 *
 * Auto goes by the message alone. Asking an AI which AI to ask would cost time
 * and tokens on every message; a rule is free, and the person sees its choice.
 */
import type { Effort } from '../core/types';

/** What Auto goes by. */
export interface Asked {
  text?: string;
  sql?: string;
  error?: string;
  report?: string;
}
/** The model behind each mode. */
export interface RoutedModels {
  fast: string;
  save: string;
  standard: string;
  deep: string;
}

/** Weakest first: within a chat, Auto only goes up. */
export const LEVELS = ['save', 'standard', 'deep'] as const;
export type Level = (typeof LEVELS)[number];

const EFFORT: Record<Level | 'fast', Effort> = { fast: 'low', save: 'medium', standard: 'medium', deep: 'high' };
const HARD = /\b(slow|faster|optimi[sz]\w*|performance|deadlocks?|execution plan|query plan|refactor\w*|normali[sz]\w*|race condition)\b/i;

export function levelFor({ text = '', sql = '', error, report }: Asked): Level {
  if (HARD.test(text) || sql.length > 4_000) return 'deep';
  return error || sql || report || /\bworkflows?\b/i.test(text) || text.length > 300 ? 'standard' : 'save';
}

/** Which AI a model belongs to. Not its name: that can be given to another one later. */
export const aiOf = (model: string): string => (model.includes('/') ? model.slice(0, model.indexOf('/')) : '');

export interface Picked {
  model: string;
  effort: Effort;
  /** Only when Auto chose. */
  level?: Level;
}

export function pickModel(
  choice: string,
  message: Asked,
  models: RoutedModels,
  before?: Level
): Picked {
  if (choice === 'fast' || choice === 'save' || choice === 'deep') return { model: models[choice], effort: EFFORT[choice] };
  if (choice !== 'auto') return { model: choice, effort: EFFORT.standard };
  const now = levelFor(message);
  const level = before && LEVELS.indexOf(before) > LEVELS.indexOf(now) ? before : now;
  return { model: models[level], effort: EFFORT[level], level };
}
