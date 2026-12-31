/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `POST /schema/list` answers a refused login or an unreachable server as a
 * connection error (4xx), never a 500: it is the form's details that need
 * fixing, as on `/connection/test`.
 */
import { describe, expect, it, vi } from 'vitest';
import { fakeReply, routeHandler } from '../../platform/http/route-doubles';
import { createSchemaRoutes } from './schema.routes';

function listHandler(listSchemas: () => Promise<unknown>) {
  const deps = {
    resolveRef: vi.fn().mockResolvedValue({ dialect: 'postgres', option: { host: 'db' } }),
    connectionModule: { getProvider: () => ({ listSchemas }) },
    loadScopedTables: vi.fn(),
  };
  return routeHandler(createSchemaRoutes(deps as never), 'POST', '/schema/list');
}

async function call(listSchemas: () => Promise<unknown>) {
  const { reply, sent } = fakeReply();
  await listHandler(listSchemas)({ body: { dialect: 'postgres', option: {} }, userId: 'u1' } as never, reply as never);
  return sent;
}

describe('POST /schema/list', () => {
  it('lists schemas', async () => {
    const sent = await call(async () => ['public']);
    expect(sent.body).toEqual({ schemas: ['public'] });
  });

  it('places the resolved saved schema first so demo clients auto-select the configured schema', async () => {
    const deps = {
      resolveRef: vi.fn().mockResolvedValue({ dialect: 'postgres', option: { host: 'db' }, schema: 'demo_b' }),
      connectionModule: { getProvider: () => ({ listSchemas: async () => ['demo_a', 'demo_b', 'public'] }) },
      loadScopedTables: vi.fn(),
    };
    const handler = routeHandler(createSchemaRoutes(deps as never), 'POST', '/schema/list');
    const { reply, sent } = fakeReply();
    await handler({ body: { connectionId: 'c-demo-b' }, userId: 'u1' } as never, reply as never);
    expect(sent.body).toEqual({ schemas: ['demo_b', 'demo_a', 'public'] });
  });

  it('answers a failed login as a connection error (4xx), never a 500', async () => {
    const sent = await call(async () => {
      throw new Error('password authentication failed for user "app"');
    });
    expect(sent.status).toBeGreaterThanOrEqual(400);
    expect(sent.status).toBeLessThan(500);
    expect(JSON.stringify(sent.body)).toContain('password authentication failed');
  });
});
