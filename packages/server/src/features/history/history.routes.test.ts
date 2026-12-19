/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A refused connection lookup is a refusal, not bad input: inline connection
 * details from a caller who may not use them answer 403 on revert and
 * force-migrate, as on every other route that connects.
 */
import { describe, expect, it, vi } from 'vitest';
import { fakeReply, routeHandler } from '../../platform/http/route-doubles';
import { ServiceError } from '../../platform/contracts/actor';
import { INLINE_CONNECTION_REFUSED } from '../../platform/authorization/connection-access';
import { createHistoryRoutes } from './history.routes';

function routes(resolveRef: ReturnType<typeof vi.fn>) {
  return createHistoryRoutes({
    lokee: {} as never,
    captureLiveSchema: vi.fn(),
    resolveRef: resolveRef as never,
    migrationModule: {} as never,
    loadScopedTables: vi.fn(),
    commitRequired: vi.fn().mockResolvedValue(false),
  });
}

const inline = { dialect: 'postgres', option: { host: '10.0.0.5', port: 5432 } };

describe('history routes that resolve a connection', () => {
  it.each([
    ['/lokee/databases/:id/revert', { toVersionId: 'v1' }],
    ['/lokee/databases/:id/force-migrate/plan', { versionId: 'v1' }],
    ['/lokee/databases/:id/force-migrate', { versionId: 'v1' }],
  ])('%s answers a refused lookup with 403', async (path, body) => {
    const resolveRef = vi.fn().mockRejectedValue(new ServiceError('forbidden', INLINE_CONNECTION_REFUSED));
    const handler = routeHandler(routes(resolveRef), 'POST', path);
    const { reply, sent } = fakeReply();
    await handler({ params: { id: 'd1' }, body: { ...inline, ...body }, userId: 'u1', workspaceId: 'w1' } as never, reply);
    expect(resolveRef).toHaveBeenCalledOnce();
    expect(sent.status).toBe(403);
    expect(sent.body).toMatchObject({ code: 'forbidden', error: INLINE_CONNECTION_REFUSED });
  });

  it('still answers a connection it cannot find as bad input', async () => {
    const resolveRef = vi.fn().mockRejectedValue(new Error('A connectionId or (dialect + option) is required'));
    const handler = routeHandler(routes(resolveRef), 'POST', '/lokee/databases/:id/revert');
    const { reply, sent } = fakeReply();
    await handler({ params: { id: 'd1' }, body: { toVersionId: 'v1' }, userId: 'u1', workspaceId: 'w1' } as never, reply);
    expect(sent.status).toBe(400);
  });
});
