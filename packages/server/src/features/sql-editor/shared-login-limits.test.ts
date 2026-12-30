/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A shared login's visitors must not hold each other up: each run is short,
 * and each visitor has only a few at once.
 */
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ signals: [] as Array<AbortSignal | undefined>, finish: [] as Array<() => void> }));

vi.mock('./editor-session.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./editor-session.service')>()),
  // A SELECT that runs until it is stopped or the test finishes it.
  executeEditorStatements: (_registry: unknown, input: { signal?: AbortSignal }) =>
    new Promise((resolve) => {
      fake.signals.push(input.signal);
      input.signal?.addEventListener('abort', () =>
        resolve({ results: [{ ok: false, error: 'Query execution was interrupted', durationMs: 50 }] })
      );
      fake.finish.push(() => resolve({ results: [{ ok: true, columns: ['a'], rows: [[1]], rowCount: 1, truncated: false, durationMs: 1 }] }));
    }),
}));

import { createEditorRoutes } from './editor.routes';
import { bindRoutes } from '../../platform/http/fastify-bind';
import type { AuthedRequest } from '../../platform/http/types';
import type { StatementResult } from './sql-execute.service';
import {
  SHARED_LOGIN_BUSY,
  SHARED_LOGIN_RUNS,
  SHARED_LOGIN_RUNS_PER_VISITOR,
  SharedLoginRuns,
  sharedLoginQuerySeconds,
  sharedLoginTimeout,
  withTimeout,
} from './shared-login-limits.service';

let app: FastifyInstance | undefined;
beforeEach(() => {
  fake.signals.length = 0;
  fake.finish.length = 0;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  fake.finish.forEach((finish) => finish());
  await app?.close();
  app = undefined;
});

async function serve(sharedLogin: boolean) {
  const router = createEditorRoutes({
    resolveRef: vi.fn().mockResolvedValue({ dialect: 'mariadb', schema: 'demo_a', option: {} }),
    MAX_STATEMENTS: 10,
    MAX_STATEMENT_LENGTH: 10_000,
    isRunnableStatement: () => true,
  });
  app = Fastify({ trustProxy: true });
  app.addHook('onRequest', async (req) => {
    Object.assign(req as unknown as AuthedRequest, {
      userId: 'demo',
      appRole: 'demo',
      sharedLogin,
      permissions: new Set(['editor.access', 'editor.run']),
    });
  });
  bindRoutes(app, router.flatten());
  await app.ready();
  return (ip: string) =>
    app!.inject({
      method: 'POST',
      url: '/sql/execute',
      headers: { 'x-forwarded-for': ip },
      payload: { connectionId: 'c', statements: ['SELECT SLEEP(60)'] },
    });
}

/** Start `n` runs and wait until they are all going. */
async function start(run: (ip: string) => Promise<LightMyRequestResponse>, ip: string, n: number) {
  const before = fake.finish.length;
  const runs = Array.from({ length: n }, () => run(ip));
  await vi.waitFor(() => expect(fake.finish.length).toBe(before + n));
  return runs;
}

describe('POST /sql/execute on a shared login', () => {
  it('stops a run at the time limit and says why', async () => {
    vi.stubEnv('FOX_SHARED_LOGIN_QUERY_SECONDS', '0.05');
    const run = await serve(true);
    const res = await run('203.0.113.1');
    expect(res.statusCode).toBe(200);
    expect(res.json().results).toEqual([{ ok: false, error: sharedLoginTimeout(0.05), durationMs: 50 }]);
  });

  it('leaves everyone else’s runs without a time limit', async () => {
    vi.stubEnv('FOX_SHARED_LOGIN_QUERY_SECONDS', '0.01');
    const run = await serve(false);
    const [pending] = await start(run, '203.0.113.1', 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.signals).toEqual([undefined]);
    fake.finish.forEach((finish) => finish());
    expect((await pending!).json().results[0].ok).toBe(true);
  });

  it('refuses a visitor’s extra runs, serves the next visitor, and frees the places after', async () => {
    const run = await serve(true);
    const first = await start(run, '203.0.113.1', SHARED_LOGIN_RUNS_PER_VISITOR);
    const refused = await run('203.0.113.1');
    expect(refused.statusCode).toBe(429);
    expect(refused.json().error).toBe(SHARED_LOGIN_BUSY);

    const second = await start(run, '203.0.113.2', 1);
    fake.finish.forEach((finish) => finish());
    for (const res of await Promise.all([...first, ...second])) expect(res.statusCode).toBe(200);
    await start(run, '203.0.113.1', SHARED_LOGIN_RUNS_PER_VISITOR);
  });
});

describe('SharedLoginRuns', () => {
  it('caps all visitors together, and leaving twice frees one place', () => {
    const runs = new SharedLoginRuns();
    const leave = Array.from({ length: SHARED_LOGIN_RUNS }, (_, i) => runs.enter('demo', `203.0.113.${i}`));
    expect(leave.every(Boolean)).toBe(true);
    expect(runs.enter('demo', '203.0.113.99')).toBeNull();
    // Another shared login has places of its own.
    expect(runs.enter('other', '203.0.113.99')).not.toBeNull();
    leave[0]!();
    leave[0]!();
    expect(runs.enter('demo', '203.0.113.99')).not.toBeNull();
    expect(runs.enter('demo', '203.0.113.98')).toBeNull();
  });
});

describe('withTimeout', () => {
  const ok = (durationMs: number): StatementResult => ({ ok: true, columns: [], rows: [], rowCount: 0, truncated: false, hasNext: false, durationMs });

  it('replaces the stopped statement, even one the database calls a success', () => {
    // MySQL's SLEEP returns 1 when it is killed.
    expect(withTimeout([ok(3), ok(5000)], 3, 5)).toEqual([ok(3), { ok: false, error: sharedLoginTimeout(5), durationMs: 5000 }]);
  });

  it('keeps a finished statement when the time ran out before the next', () => {
    expect(withTimeout([ok(3)], 2, 5).map((r) => r.ok)).toEqual([true, false]);
    // Stopped while waiting for a connection: nothing ran.
    expect(withTimeout([], 1, 5).map((r) => r.ok)).toEqual([false]);
  });
});

describe('sharedLoginQuerySeconds', () => {
  it('reads the setting, and falls back to 5 seconds on anything that is not a time', () => {
    expect(sharedLoginQuerySeconds('12')).toBe(12);
    expect(sharedLoginQuerySeconds('100000')).toBe(300);
    for (const bad of [undefined, '', ' ', '0', '-1', 'soon']) expect(sharedLoginQuerySeconds(bad), String(bad)).toBe(5);
  });
});
