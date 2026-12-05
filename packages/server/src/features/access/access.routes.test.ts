/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionModule } from '@foxschema/db';
import type { Permission } from '@foxschema/shared';
import type { AuthedRequest } from '../../platform/http/types';
import { bindRoutes } from '../../platform/http/fastify-bind';
import { createAccessRoutes } from './access.routes';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(permissions: Permission[]) {
  const resolveRef = vi.fn().mockResolvedValue({
    dialect: 'unsupported',
    schema: 'public',
    option: {},
  });
  const router = createAccessRoutes({
    resolveRef,
    connectionModule: {} as ConnectionModule,
  });
  app = Fastify();
  app.addHook('onRequest', async (req) => {
    const authed = req as unknown as AuthedRequest;
    authed.userId = 'viewer-user';
    authed.appRole = 'viewer';
    authed.permissions = new Set(permissions);
  });
  bindRoutes(app, router.flatten());
  await app.ready();
  return { server: app, resolveRef };
}

describe('db-access catalog permissions', () => {
  it('allows Access workspace viewers with access.access (not only utility.access)', async () => {
    const { server, resolveRef } = await serve(['access.access']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/db-access',
      payload: { connectionId: 'c1' },
    });

    // Unsupported dialect fails after the permission check — not 403.
    expect(res.statusCode).not.toBe(403);
    expect(resolveRef).toHaveBeenCalledOnce();
  });

  it('still allows Utilities → Database Access via utility.access', async () => {
    const { server, resolveRef } = await serve(['utility.access']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/db-access',
      payload: { connectionId: 'c1' },
    });

    expect(res.statusCode).not.toBe(403);
    expect(resolveRef).toHaveBeenCalledOnce();
  });

  it('rejects callers with neither utility.access nor access.*', async () => {
    const { server, resolveRef } = await serve(['editor.run']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/db-access',
      payload: { connectionId: 'c1' },
    });

    expect(res.statusCode).toBe(403);
    expect(resolveRef).not.toHaveBeenCalled();
  });
});

describe('top-sql profiler permissions and input validation', () => {
  it('rejects callers who only have utility.access without utility.trace', async () => {
    const { server, resolveRef } = await serve(['utility.access']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/top-sql',
      payload: { connectionId: 'c1', sortBy: 'totalTime', limit: 25 },
    });

    expect(res.statusCode).toBe(403);
    expect(resolveRef).not.toHaveBeenCalled();
  });

  it('rejects invalid sortBy values outside the explicit allowlist', async () => {
    const { server, resolveRef } = await serve(['utility.trace']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/top-sql',
      payload: { connectionId: 'c1', sortBy: 'total_exec_time; DROP TABLE users;--' },
    });

    expect(res.statusCode).toBe(400);
    expect(resolveRef).not.toHaveBeenCalled();
  });

  it('allows utility.trace callers and clamps limit strictly to 1..100', async () => {
    const { server, resolveRef } = await serve(['utility.trace']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/top-sql',
      payload: { connectionId: 'c1', sortBy: 'meanTime', limit: 999 },
    });

    expect(res.statusCode).toBe(200);
    expect(resolveRef).toHaveBeenCalledOnce();
    const json = res.json() as { supported: boolean; available: boolean; limit: number; sortBy: string; rows: unknown[] };
    expect(json.supported).toBe(false);
    expect(json.available).toBe(false);
    expect(json.limit).toBe(100);
    expect(json.sortBy).toBe('meanTime');
    expect(json.rows).toEqual([]);
  });
});

describe('server-config inspector permissions', () => {
  it('rejects callers without utility.access with 403', async () => {
    const { server, resolveRef } = await serve(['editor.run']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/server-config',
      payload: { connectionId: 'c1' },
    });

    expect(res.statusCode).toBe(403);
    expect(resolveRef).not.toHaveBeenCalled();
  });

  it('allows utility.access callers and returns unsupported cleanly', async () => {
    const { server, resolveRef } = await serve(['utility.access']);
    const res = await server.inject({
      method: 'POST',
      url: '/schema/server-config',
      payload: { connectionId: 'c1' },
    });

    expect(res.statusCode).toBe(200);
    expect(resolveRef).toHaveBeenCalledOnce();
    const json = res.json() as { supported: boolean; available: boolean; parameters: unknown[] };
    expect(json.supported).toBe(false);
    expect(json.available).toBe(false);
    expect(json.parameters).toEqual([]);
  });
});
