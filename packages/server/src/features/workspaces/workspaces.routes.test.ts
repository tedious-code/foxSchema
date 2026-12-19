/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The invite route decides who sees a new account's one-time code: only an
 * admin. Anyone else holding it could claim an account under someone else's
 * address, so a non-admin inviter learns only how it went out.
 */
import { describe, expect, it, vi } from 'vitest';
import { fakeReply, routeHandler } from '../../platform/http/route-doubles';
import { createWorkspaceRoutes } from './workspaces.routes';
import type { WorkspaceDirectory } from './workspace-directory.service';
import type { WorkspaceInvites } from './workspace-invites.service';
import type { AuthMailer } from '../../platform/identity/auth-mail';

function inviteHandler(invites: Partial<WorkspaceInvites>, mailer: Partial<AuthMailer>) {
  const routes = createWorkspaceRoutes({} as WorkspaceDirectory, invites as WorkspaceInvites, mailer as AuthMailer);
  return routeHandler(routes, 'POST', '/:id/invites');
}

const invite = { id: 'i1', workspaceId: 'w1', workspaceName: 'Team', email: 'new@x.com', role: 'viewer', invitedBy: 'o@x.com', createdAt: '', expiresAt: '' };
const madeAccount = { code: 'SECRET-CODE', email: 'new@x.com', expiresAt: '2026-10-20T00:00:00.000Z' };

async function call(appRole: 'admin' | 'editor', delivery: 'email' | 'log') {
  const handler = inviteHandler(
    { invite: vi.fn().mockResolvedValue({ invite, newAccount: madeAccount }) },
    { send: vi.fn().mockResolvedValue(delivery), link: vi.fn().mockResolvedValue('https://fox/#invite=SECRET-CODE') }
  );
  const { reply, sent } = fakeReply();
  await handler(
    { params: { id: 'w1' }, body: { email: 'new@x.com', role: 'viewer' }, userId: 'u1', appRole, permissions: new Set() } as never,
    reply as never
  );
  return sent.body;
}

describe('POST /api/workspaces/:id/invites — a new account’s code', () => {
  it('goes back to an admin, to pass on', async () => {
    const body = await call('admin', 'log');
    expect(body.newAccount).toMatchObject({ code: 'SECRET-CODE', link: expect.stringContaining('SECRET-CODE'), delivery: 'log' });
  });

  it('never goes back to anyone else, emailed or not', async () => {
    for (const delivery of ['log', 'email'] as const) {
      const body = await call('editor', delivery);
      expect(body.newAccount).toEqual({ expiresAt: madeAccount.expiresAt, delivery });
      expect(JSON.stringify(body)).not.toContain('SECRET-CODE');
    }
  });
});

describe('POST /api/workspaces/:id/invites — how often', () => {
  it('is rate-limited per inviter: each invite can send an email', async () => {
    const invites = { invite: vi.fn().mockResolvedValue({ invite, newAccount: madeAccount }) };
    const mailer = { send: vi.fn().mockResolvedValue('email'), link: vi.fn() };
    const route = createWorkspaceRoutes({} as WorkspaceDirectory, invites as never, mailer as never)
      .flatten()
      .find((r) => r.method === 'POST' && r.path === '/:id/invites')!;
    /** Through the route's own guards, then its handler, as one caller. */
    const post = async (userId: string) => {
      const { reply, sent } = fakeReply();
      const req = { params: { id: 'w1' }, body: { email: 'new@x.com', role: 'viewer' }, userId, ip: '10.0.0.9', appRole: 'editor', permissions: new Set() } as never;
      for (const guard of route.middlewares) {
        let passed = false;
        await guard(req, reply, () => (passed = true));
        if (!passed) return sent;
      }
      await route.handler(req, reply);
      return sent;
    };

    const statuses: Array<number | undefined> = [];
    for (let i = 0; i < 25; i++) statuses.push((await post('flooder')).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(mailer.send.mock.calls.length).toBeLessThanOrEqual(20);
    // Another inviter has an allowance of their own.
    expect((await post('someone-else')).status).toBeUndefined();
  });
});
