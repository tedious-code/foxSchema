/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkflowEngineConfig } from '@foxschema/shared';
import { bindRoutes } from '../../platform/http/fastify-bind';
import { readBackgroundWork } from './background-work';
import { createWorkflowAppRoutes } from './workflow.routes';

const trigger = (kind: string, enabled = true) => ({ triggers: [{ id: kind, kind, enabled }] });

/** An engine as the sandbox answers it: lists over its private channel. */
function engine(state: WorkflowEngineConfig['state'], workflows: unknown, runs: unknown = []) {
  return {
    settings: { getConfig: async () => ({ state }) },
    backend: {
      injectHttp: async ({ url }: { url: string }) => ({
        statusCode: 200,
        headers: {},
        bodyBase64: Buffer.from(JSON.stringify(url.startsWith('/engine/runs') ? runs : workflows)).toString('base64'),
      }),
    },
  } as unknown as Parameters<typeof readBackgroundWork>[0];
}

describe('readBackgroundWork', () => {
  it('counts workflows that start by themselves, not manual or switched-off ones', async () => {
    const workflows = [trigger('manual'), trigger('parent'), trigger('cron'), trigger('webhook'), trigger('cron', false)];
    expect(await readBackgroundWork(engine('enabled', workflows))).toEqual({ automatic: 2, running: 0 });
  });

  it('counts no future starts while the engine is disabled or draining, only what still runs', async () => {
    const runs = [{ status: 'running' }, { status: 'queued' }, { status: 'succeeded' }, { status: 'paused' }];
    for (const state of ['disabled', 'draining'] as const) {
      expect(await readBackgroundWork(engine(state, [trigger('cron')], runs))).toEqual({ automatic: 0, running: 2 });
    }
  });

  it('has nothing to do without an engine, and does not guess when it gives no list', async () => {
    expect(await readBackgroundWork(undefined)).toEqual({ automatic: 0, running: 0 });
    await expect(readBackgroundWork(engine('enabled', { error: 'busy' }))).rejects.toThrow('did not answer');
  });
});

describe('GET /api/workflow/background', () => {
  let app: FastifyInstance;
  afterEach(() => app.close());

  it('answers only the program that holds the key', async () => {
    const key = 'k'.repeat(64);
    app = Fastify();
    bindRoutes(app, createWorkflowAppRoutes(key, async () => ({ automatic: 1, running: 0 })).flatten());
    const ask = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/background', headers: { host: 'localhost', ...headers } });
    expect((await ask({})).statusCode).toBe(403);
    expect((await ask({ 'x-fox-app-key': 'x'.repeat(64) })).statusCode).toBe(403);
    expect((await ask({ 'x-fox-app-key': key, 'x-forwarded-for': '203.0.113.9' })).statusCode).toBe(403);
    const answer = await ask({ 'x-fox-app-key': key });
    expect(answer.json()).toEqual({ automatic: 1, running: 0 });
    expect(answer.headers['cache-control']).toBe('no-store');
  });

  it('answers no one when the server was not started by an app', async () => {
    app = Fastify();
    bindRoutes(app, createWorkflowAppRoutes('', async () => ({ automatic: 1, running: 0 })).flatten());
    expect((await app.inject({ url: '/background', headers: { host: 'localhost', 'x-fox-app-key': '' } })).statusCode).toBe(403);
  });
});
