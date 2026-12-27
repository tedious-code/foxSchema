/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant routes, mounted at /api/assistant for a signed-in user.
 *
 * Asking takes the right to run queries and to see the schema it is about.
 * The Demo role may not ask: its login is public, and each question costs the
 * key's owner money. Settings are for whoever manages users.
 */
import type { FastifyReply } from 'fastify';
import { requirePermissions } from '../../platform/authorization/rbac.guard';
import { ServiceError } from '../../platform/contracts/actor';
import { rateLimit } from '../../platform/guards/rate-limit';
import { sendThrown } from '../../platform/http/respond';
import { Router } from '../../platform/http/router';
import { scopeOf, type WorkspaceScope } from '../../platform/http/scope';
import type { AuthedRequest } from '../../platform/http/types';
import { checkKey } from './anthropic.client';
import { parseAsk, type AssistantService } from './assistant.service';
import { parseSettingsInput, type AssistantSettingsStore } from './assistant-settings.service';

export function createAssistantRoutes(service: AssistantService, settings: AssistantSettingsStore): Router {
  const router = Router();
  const use = requirePermissions('editor.run', 'schema.browse');
  const manage = requirePermissions('admin.users');
  const questions = rateLimit({
    name: 'assistant',
    windowMs: 60_000,
    max: 10,
    message: 'That is a lot of questions in one minute. Wait a little and ask again.',
  });

  const answer =
    (work: (scope: WorkspaceScope, req: AuthedRequest, res: FastifyReply) => Promise<unknown>) =>
    async (req: AuthedRequest, res: FastifyReply): Promise<void> => {
      try {
        const scope = scopeOf(req);
        if (!scope) throw new ServiceError('unauthenticated', 'Authentication required');
        res.send(await work(scope, req, res));
      } catch (error: unknown) {
        sendThrown(res, error, 'The assistant request failed');
      }
    };

  router.get('/', use, answer((scope) => settings.status(scope)));
  router.post(
    '/ask',
    questions,
    use,
    answer(async (scope, req, res) => {
      const ask = parseAsk(req.body);
      // Closing the panel stops the question, and what it would still cost.
      const gone = new AbortController();
      const onClose = () => gone.abort();
      res.raw.once('close', onClose);
      try {
        return await service.ask(scope, ask, gone.signal);
      } finally {
        res.raw.off('close', onClose);
      }
    })
  );

  router.get('/settings', manage, answer((scope) => settings.read(scope)));
  router.put(
    '/settings',
    manage,
    answer(async (scope, req) => {
      await settings.write(scope, parseSettingsInput(req.body));
      return settings.read(scope);
    })
  );
  router.post(
    '/settings/test',
    questions,
    manage,
    answer(async () => {
      const { apiKey, model } = await settings.access();
      await checkKey(apiKey, model);
      return { ok: true };
    })
  );

  return router;
}
