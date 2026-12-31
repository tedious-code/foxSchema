/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * /api/workspaces — the caller's workspaces, choosing one, and running one
 * (name, archive, members). Mounted behind `authGuard`.
 */
import type { FastifyReply } from 'fastify';
import { Router, reads } from '../../platform/http/router';
import type { AuthedRequest } from '../../platform/http/types';
import { sendError } from '../../platform/http/respond';
import { ServiceError } from '../../platform/contracts/actor';
import { WorkspaceDirectory, type WorkspaceActor } from './workspace-directory.service';
import { WorkspaceInvites } from './workspace-invites.service';
import { WorkspaceScripts } from './workspace-scripts.service';
import { AuthMailer } from '../../platform/identity/auth-mail';
import { rateLimit } from '../../platform/guards/rate-limit';

function actorOf(req: AuthedRequest): WorkspaceActor {
  return { userId: req.userId!, appRole: req.appRole ?? 'viewer', permissions: req.permissions ?? new Set() };
}

/** The workspace this request acts in, or a clear error when none is selected. */
function workspaceOf(req: AuthedRequest): string {
  if (!req.workspaceId) throw new ServiceError('invalid_input', 'No workspace is selected.');
  return req.workspaceId;
}

function fail(res: FastifyReply, error: unknown): void {
  if (error instanceof ServiceError) sendError(res, error.code, error.message);
  else sendError(res, 'failed', error instanceof Error ? error.message : 'Request failed');
}

export function createWorkspaceRoutes(
  directory = new WorkspaceDirectory(),
  invites = new WorkspaceInvites(),
  mailer = new AuthMailer(),
  scripts = new WorkspaceScripts()
): Router {
  const router = Router();
  const id = (req: AuthedRequest) => String(req.params.id ?? '');
  // An invite can make an account and email it a code, so it is limited like
  // the other routes that send mail (sign-in, password reset): per inviter.
  const inviteLimiter = rateLimit({ name: 'workspace-invite', windowMs: 15 * 60 * 1000, max: 20 });

  // Invites waiting for the caller. Declared before /:id routes so "invites"
  // is never read as a workspace id.
  router.get('/invites', async (req: AuthedRequest, res: FastifyReply) => {
    res.send({ invites: await invites.mine(req.userId!) });
  });

  router.post('/invites/:inviteId/accept', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      res.send({ workspaceId: await invites.accept(req.userId!, String(req.params.inviteId ?? '')) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/invites/:inviteId/decline', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await invites.decline(req.userId!, String(req.params.inviteId ?? ''));
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Public workspaces the caller can join. */
  router.get('/discover', async (req: AuthedRequest, res: FastifyReply) => {
    res.send({ workspaces: await directory.discover(req.userId!) });
  });

  router.post('/:id/join', reads, async (req: AuthedRequest, res: FastifyReply) => {
    try {
      res.send({ role: await directory.join(req.userId!, id(req)) });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Every workspace, for an admin (`?archived=1` includes archived ones). */
  router.get('/all', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      const archived = (req.query as { archived?: string } | undefined)?.archived === '1';
      res.send({ workspaces: await directory.listAll(actorOf(req), archived) });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Scripts every member of the current workspace can open. */
  router.get('/scripts', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      res.send(await scripts.list(req.userId!, workspaceOf(req)));
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/scripts', async (req: AuthedRequest, res: FastifyReply) => {
    const body = (req.body ?? {}) as { title?: unknown; sql?: unknown };
    try {
      res.send({ script: await scripts.save(req.userId!, workspaceOf(req), body.title, body.sql) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete('/scripts/:scriptId', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await scripts.remove(req.userId!, workspaceOf(req), String(req.params.scriptId ?? ''));
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Where this session acts, everywhere it may, and whether it may make more. */
  router.get('/', async (req: AuthedRequest, res: FastifyReply) => {
    const actor = actorOf(req);
    res.send({
      currentId: req.workspaceId,
      workspaces: await directory.listMine(actor.userId),
      canCreate: await directory.canCreate(actor),
    });
  });

  router.post('/', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      res.send({ workspace: await directory.create(actorOf(req), (req.body as { name?: unknown } | undefined)?.name) });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Act in this workspace from now on (every tab and the CLI's next run follow). */
  router.post('/:id/select', reads, async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await directory.select(req.userId!, id(req));
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.patch('/:id', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      const body = (req.body ?? {}) as { name?: unknown; visibility?: unknown; joinRole?: unknown };
      await directory.updateSettings(actorOf(req), id(req), body);
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/:id/archive', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await directory.archive(actorOf(req), id(req));
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  /** An admin brings an archived workspace back. */
  router.post('/:id/restore', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await directory.restore(actorOf(req), id(req));
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.get('/:id/members', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      res.send({ members: await directory.members(actorOf(req), id(req)) });
    } catch (error) {
      fail(res, error);
    }
  });

  /** An admin adds an existing account directly; changing an existing member's role needs workspace.members. */
  router.put('/:id/members/:userId', async (req: AuthedRequest, res: FastifyReply) => {
    const role = (req.body as { role?: unknown } | undefined)?.role;
    const userId = String(req.params.userId ?? '');
    try {
      const actor = actorOf(req);
      const isMember = (await directory.members(actor, id(req)).catch(() => [])).some((m) => m.userId === userId);
      if (isMember) await directory.setMemberRole(actor, id(req), userId, role);
      else await directory.addMember(actor, id(req), userId, role);
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete('/:id/members/:userId', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await directory.removeMember(actorOf(req), id(req), String(req.params.userId ?? ''));
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.get('/:id/invites', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      res.send({ invites: await invites.listForWorkspace(actorOf(req), id(req)) });
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * Invite by email. When that made the account, its one-time code is
   * emailed. Only an admin also gets the code back to pass on: anyone else
   * holding it could claim an account under someone else's address.
   */
  router.post('/:id/invites', inviteLimiter, async (req: AuthedRequest, res: FastifyReply) => {
    const body = (req.body ?? {}) as { email?: unknown; role?: unknown };
    try {
      const actor = actorOf(req);
      const { invite, newAccount } = await invites.invite(actor, id(req), body.email, body.role);
      if (!newAccount) {
        res.send({ invite });
        return;
      }
      let delivery: string;
      try {
        delivery = await mailer.send('invite', newAccount, invite.invitedBy || undefined);
      } catch {
        delivery = 'failed';
      }
      res.send({
        invite,
        newAccount:
          actor.appRole === 'admin'
            ? { code: newAccount.code, link: await mailer.link('invite', newAccount.code), expiresAt: newAccount.expiresAt, delivery }
            : { expiresAt: newAccount.expiresAt, delivery },
      });
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete('/:id/invites/:inviteId', async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await invites.revoke(actorOf(req), id(req), String(req.params.inviteId ?? ''));
      res.send({ ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}
