/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * /sql/execute allows 120 requests a minute per user (was 60).
 *
 * 2026-12-07 walks: a long script hit the limit past about 55 statements. The
 * editor now batches plain statements into one request (up to MAX_STATEMENTS),
 * and the limit is raised for headroom: several destinations, paging, Peek.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEditorRoutes } from './editor.routes';
import { bindRoutes } from '../../platform/http/fastify-bind';
import type { AuthedRequest } from '../../platform/http/types';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve() {
  const router = createEditorRoutes({
    resolveRef: vi.fn().mockResolvedValue({ dialect: 'postgres', schema: 'public', option: {} }),
    MAX_STATEMENTS: 25,
    MAX_STATEMENT_LENGTH: 10_000,
    isRunnableStatement: () => true,
  });
  app = Fastify();
  app.addHook('onRequest', async (req) => {
    const authed = req as unknown as AuthedRequest;
    authed.userId = 'limit-user';
    authed.appRole = 'admin';
  });
  bindRoutes(app, router.flatten());
  await app.ready();
  return app;
}

describe('/sql/execute request limit', () => {
  it('is 120 a minute', async () => {
    const server = await serve();
    // An empty statements[] is refused by the route, after the limiter counted it.
    const res = await server.inject({ method: 'POST', url: '/sql/execute', payload: { statements: [] } });
    expect(res.statusCode).toBe(400);
    expect(res.headers['ratelimit-limit']).toBe('120');
  });
});
