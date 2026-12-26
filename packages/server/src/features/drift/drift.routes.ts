/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The drift routes, mounted at /api/drift for a signed-in user.
 *
 * Seeing monitors and alerts takes `schema.compare`, which already lets a
 * person see the same diff. Changing them takes `schema.monitor`.
 */
import type { FastifyReply } from 'fastify';
import { requirePermissions } from '../../platform/authorization/rbac.guard';
import { rateLimit } from '../../platform/guards/rate-limit';
import { Router } from '../../platform/http/router';
import { sendThrown } from '../../platform/http/respond';
import { scopeOf, type WorkspaceScope } from '../../platform/http/scope';
import type { AuthedRequest } from '../../platform/http/types';
import { ServiceError } from '../../platform/contracts/actor';
import type { DriftService } from './drift.service';
import { parseMonitorInput } from './drift.schema';

export function createDriftRoutes(service: DriftService): Router {
  const router = Router();
  const view = requirePermissions('schema.compare');
  const manage = requirePermissions('schema.compare', 'schema.monitor');
  // Each of these reads a whole live schema.
  const liveReads = rateLimit({ windowMs: 60 * 1000, max: 20 });

  const answer =
    (work: (scope: WorkspaceScope, req: AuthedRequest) => Promise<unknown>) =>
    async (req: AuthedRequest, res: FastifyReply): Promise<void> => {
      try {
        const scope = scopeOf(req);
        if (!scope) throw new ServiceError('unauthenticated', 'Authentication required');
        res.send(await work(scope, req));
      } catch (error: unknown) {
        sendThrown(res, error, 'The drift request failed');
      }
    };
  const id = (req: AuthedRequest): string => String((req.params as { id?: string }).id);

  router.get('/', view, answer((scope) => service.overview(scope)));
  router.get('/monitors/:id/alerts', view, answer(async (scope, req) => ({ alerts: await service.alerts(scope, id(req)) })));
  router.get('/alerts/:id', view, answer(async (scope, req) => ({ alert: await service.alert(scope, id(req)) })));

  router.post('/monitors', liveReads, manage, answer(async (scope, req) => ({ monitor: await service.create(scope, parseMonitorInput(req.body)) })));
  router.put('/monitors/:id', liveReads, manage, answer(async (scope, req) => ({ monitor: await service.update(scope, id(req), parseMonitorInput(req.body)) })));
  router.put(
    '/monitors/:id/enabled',
    manage,
    answer(async (scope, req) => {
      const { enabled } = (req.body ?? {}) as { enabled?: unknown };
      if (typeof enabled !== 'boolean') throw new ServiceError('invalid_input', 'enabled must be true or false.');
      return { monitor: await service.setEnabled(scope, id(req), enabled) };
    })
  );
  router.delete(
    '/monitors/:id',
    manage,
    answer(async (scope, req) => {
      await service.remove(scope, id(req));
      return { ok: true };
    })
  );
  router.post('/monitors/:id/check', liveReads, manage, answer(async (scope, req) => ({ monitor: await service.checkNow(scope, id(req)) })));
  router.post('/monitors/:id/accept', liveReads, manage, answer(async (scope, req) => ({ monitor: await service.accept(scope, id(req)) })));

  return router;
}
