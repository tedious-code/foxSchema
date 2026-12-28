/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Model identity and fallback resolution.
 */

const LEGACY_MODES = new Set(['auto', 'fast', 'save', 'standard', 'deep']);

/** Which AI a model belongs to. Not its name: that can be given to another one later. */
export const aiOf = (model: string): string => (model.includes('/') ? model.slice(0, model.indexOf('/')) : '');

/** Resolve a requested model id, falling back to `defaultModel` when omitted or a legacy mode name. */
export const resolveModel = (choice: string | undefined, defaultModel: string): string => {
  const trimmed = choice?.trim();
  if (!trimmed || LEGACY_MODES.has(trimmed)) return defaultModel;
  return trimmed;
};
