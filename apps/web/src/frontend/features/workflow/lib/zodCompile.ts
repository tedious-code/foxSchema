/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow designer — ported from FoxAgent (lib/zod-schema.ts).
 */
import { z } from 'zod';

const ZOD_MAX_CODE_LENGTH = 50_000;

/**
 * Explains an unsupported name to the author. Not a security boundary: split
 * strings get past it. The worker's own policy is what keeps the code off the
 * network (`WORKER_POLICIES` in the server's security-headers-core.ts).
 */
const BLOCKED_ZOD_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:window|document|globalThis|self|top|parent|frames)\b/, label: 'browser globals' },
  { re: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|navigator|location)\b/, label: 'network or navigation globals' },
  { re: /\b(?:localStorage|sessionStorage|indexedDB|caches|cookie)\b/, label: 'browser storage' },
  { re: /\b(?:eval|Function|import|require|Reflect|Proxy)\b/, label: 'dynamic execution' },
  { re: /\.constructor\b|__proto__|\bgetPrototypeOf\b|\bgetOwnPropertyDescriptor\b/, label: 'prototype access' },
  { re: /\[[\s]*['"]constructor['"][\s]*\]/, label: 'constructor access' },
];

const SHADOWED_GLOBALS = [
  'window',
  'document',
  'globalThis',
  'self',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'localStorage',
  'sessionStorage',
  'navigator',
  'location',
  'Function',
] as const;

function validateZodSnippetSafety(code: string): string | null {
  if (code.length > ZOD_MAX_CODE_LENGTH) {
    return `Schema code must be under ${ZOD_MAX_CODE_LENGTH} characters.`;
  }
  for (const { re, label } of BLOCKED_ZOD_PATTERNS) {
    if (re.test(code)) {
      return `Schema code may not reference ${label}.`;
    }
  }
  return null;
}

export type CompiledZodSchema = { schema: Record<string, unknown> } | { error: string };

/**
 * Compiles text, so it belongs in the worker (see `zodSchema.ts`). The author's
 * code gets the whole `z` namespace, so all of zod (340 kB) comes with it.
 */
export function compileZodCode(code: string): CompiledZodSchema {
  const blocked = validateZodSnippetSafety(code);
  if (blocked) return { error: blocked };
  try {
    let built: unknown;
    try {
      built = new Function('z', ...SHADOWED_GLOBALS, `"use strict"; return (${code});`)(z);
    } catch {
      built = new Function('z', ...SHADOWED_GLOBALS, `"use strict"; ${code}`)(z);
    }
    return { schema: z.toJSONSchema(built as never, { target: 'draft-7' }) as Record<string, unknown> };
  } catch (error) {
    return { error: (error as Error).message };
  }
}
