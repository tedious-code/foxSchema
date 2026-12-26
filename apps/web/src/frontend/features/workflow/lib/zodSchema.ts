/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow designer — ported from FoxAgent (lib/zod-schema.ts).
 */
import { loadOnce } from '@/shared/lib/loadOnce';
import type { CompiledZodSchema } from './zodCompile';

const TIMEOUT_MS = 5_000;
const NOT_LOADED: CompiledZodSchema = { error: 'Could not load Zod. Check the connection and try again.' };

// Fetched when someone first types a schema, not with the designer. The server
// matches this file name to keep the worker off the network
// (security-headers-core.ts), so rename both together.
const loadWorker = loadOnce(async () => (await import('./zodCompile.worker.ts?worker')).default);

let worker: Worker | null = null;
let previous: Promise<unknown> = Promise.resolve();

/** One at a time: the worker answers without saying to which question. */
async function compileInWorker(code: string): Promise<CompiledZodSchema> {
  const WorkerCtor = await loadWorker();
  const running = (worker ??= new WorkerCtor());
  return new Promise((resolve) => {
    const drop = (result: CompiledZodSchema) => {
      running.terminate();
      worker = null;
      resolve(result);
    };
    const timer = setTimeout(() => drop({ error: 'The schema took too long to compile.' }), TIMEOUT_MS);
    running.onmessage = (ev: MessageEvent<CompiledZodSchema>) => {
      clearTimeout(timer);
      resolve(ev.data);
    };
    running.onerror = () => {
      clearTimeout(timer);
      drop(NOT_LOADED);
    };
    running.postMessage(code);
  });
}

/**
 * Compile designer-authored Zod code into an ajv-compatible JSON Schema
 * (draft-7). Accepts a bare expression (`z.object({...})`) or statements
 * ending in `return`. Runs in the browser of whoever edits the schema, who may
 * not be its author — the server stores and enforces the compiled JSON Schema,
 * never the code — and there in a worker with no network access, because the
 * served page may not compile text.
 *
 * Answers arrive in the order they were asked for, an empty code's too.
 */
export function compileZodSchema(code: string): Promise<CompiledZodSchema | null> {
  const answer = previous.then(async () => {
    if (!code.trim()) return null;
    try {
      if (typeof Worker === 'undefined') return (await import('./zodCompile')).compileZodCode(code);
      return await compileInWorker(code);
    } catch {
      return NOT_LOADED;
    }
  });
  previous = answer;
  return answer;
}
