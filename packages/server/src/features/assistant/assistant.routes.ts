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
import { ASSISTANT_MODELS, permissionSatisfied, type AssistantSettings } from '@foxschema/shared';
import { requirePermissions } from '../../platform/authorization/rbac.guard';
import { ServiceError } from '../../platform/contracts/actor';
import { idempotency } from '../../platform/guards/idempotency';
import { rateLimit } from '../../platform/guards/rate-limit';
import { sendThrown } from '../../platform/http/respond';
import { Router } from '../../platform/http/router';
import { scopeOf, type WorkspaceScope } from '../../platform/http/scope';
import type { AuthedRequest } from '../../platform/http/types';
import { checkKey } from './anthropic.client';
import { listModels } from './compatible.client';
import type { AssistantActivityStore } from './assistant-activity.store';
import { parseDecision, parseMessage, type AssistantService } from './assistant.service';
import { parseProviderInput, parseSettingsInput, parseTarget, type AssistantSettingsStore } from './assistant-settings.service';

export function createAssistantRoutes(
  service: AssistantService,
  settings: AssistantSettingsStore,
  activity: AssistantActivityStore
): Router {
  const router = Router();
  const use = requirePermissions('editor.run', 'schema.browse');
  const manage = requirePermissions('admin.users');
  const may = (req: AuthedRequest) => ({ design: !!req.permissions && permissionSatisfied(req.permissions, 'workflow.design') });
  const questions = rateLimit({
    name: 'assistant',
    windowMs: 60_000,
    max: 10,
    message: 'That is a lot of questions in one minute. Wait a little and ask again.',
  });
  const decisions = rateLimit({
    name: 'assistant-decisions',
    windowMs: 60_000,
    max: 20,
    message: 'That is a lot of answers in one minute. Wait a little and try again.',
  });

  /** A message sent again because its reply got lost is not asked, or paid for, twice. */
  const once = idempotency();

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
  /** Closing the panel stops the work, and what it would still cost. */
  const whileOpen = async <T>(res: FastifyReply, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const gone = new AbortController();
    const onClose = () => gone.abort();
    res.raw.once('close', onClose);
    try {
      return await work(gone.signal);
    } finally {
      res.raw.off('close', onClose);
    }
  };

  router.post(
    '/chat',
    questions,
    use,
    once,
    answer((scope, req, res) => {
      const message = parseMessage(req.body);
      return whileOpen(res, (signal) => service.send(scope, message, may(req), signal));
    })
  );
  router.post(
    '/chat/decide',
    decisions,
    use,
    once,
    answer((scope, req, res) => {
      const decision = parseDecision(req.body);
      return whileOpen(res, (signal) => service.decide(scope, decision, may(req), signal));
    })
  );

  router.get('/activity', manage, answer(async (scope) => ({ activity: await activity.list(scope) })));
  const readSettings = async (scope: WorkspaceScope): Promise<AssistantSettings> => {
    const [read, used, tokensToday] = await Promise.all([settings.read(scope), activity.usage(scope), activity.tokensByModel()]);
    return { ...read, usedToday: used.all, tokensToday };
  };
  router.get('/settings', manage, answer(readSettings));
  router.put(
    '/settings',
    manage,
    answer(async (scope, req) => {
      await settings.write(scope, parseSettingsInput(req.body));
      return readSettings(scope);
    })
  );
  router.post(
    '/settings/test',
    questions,
    manage,
    answer(async (scope) => {
      const { model } = await settings.read(scope);
      await checkKey(await settings.claudeKey(), ASSISTANT_MODELS.some((m) => m.id === model) ? model : ASSISTANT_MODELS[0]!.id);
      return { ok: true };
    })
  );
  router.post(
    '/settings/providers/models',
    questions,
    manage,
    answer(async (_scope, req) => ({ models: await listModels({ provider: 'This AI', ...parseTarget(req.body) }) }))
  );
  router.post(
    '/settings/providers',
    manage,
    answer(async (scope, req) => {
      await settings.addProvider(parseProviderInput(req.body));
      return readSettings(scope);
    })
  );
  router.delete(
    '/settings/providers/:id',
    manage,
    answer(async (scope, req) => {
      await settings.removeProvider(String((req.params as { id: string }).id));
      return readSettings(scope);
    })
  );

  return router;
}
