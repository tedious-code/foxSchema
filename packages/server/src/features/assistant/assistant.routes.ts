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
import { listModels, notListed, testAi } from '@foxschema/ai';
import { ASSISTANT_USAGE_DAYS, CLAUDE_PROVIDER, permissionSatisfied, type AssistantSettings, type AssistantTest, type AssistantUsage } from '@foxschema/shared';
import { requirePermissions } from '../../platform/authorization/rbac.guard';
import { ServiceError } from '../../platform/contracts/actor';
import { idempotency } from '../../platform/guards/idempotency';
import { rateLimit } from '../../platform/guards/rate-limit';
import { sendThrown } from '../../platform/http/respond';
import { Router } from '../../platform/http/router';
import { scopeOf, type WorkspaceScope } from '../../platform/http/scope';
import type { AuthedRequest } from '../../platform/http/types';
import type { AssistantActivityStore } from './assistant-activity.store';
import { asServiceError, type AssistantGuards } from './assistant-guards';
import { summarise } from './assistant-usage';
import { parseDecision, parseMessage, type AssistantService } from './assistant.service';
import { parseProviderInput, parseSettingsInput, parseTarget, type AssistantSettingsStore } from './assistant-settings.service';
import { parseSessionConnectionInput, type SessionConnectionStore } from './session-connections';

export function createAssistantRoutes(
  service: AssistantService,
  settings: AssistantSettingsStore,
  activity: AssistantActivityStore,
  guards: Pick<AssistantGuards, 'pausedFor'>,
  sessionConnections: SessionConnectionStore
): Router {
  const router = Router();
  const use = requirePermissions('editor.run', 'schema.browse');
  const useSession = requirePermissions('editor.run', 'schema.browse', 'app.write');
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
  const sessionConnect = rateLimit({
    name: 'assistant-session-connect',
    windowMs: 60_000,
    max: 15,
    message: 'Too many connection attempts in one minute. Wait a little and try again.',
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
        sendThrown(res, asServiceError(error), 'The assistant request failed');
      }
    };

  router.get(
    '/',
    use,
    answer(async (scope) => {
      const status = await settings.status(scope);
      const sessions = sessionConnections.list(scope);
      if (sessions.length === 0) return status;
      return {
        ...status,
        connectionIds: status.enabled ? [...status.connectionIds, ...sessions.map((s) => s.id)] : status.connectionIds,
        sessionConnections: sessions,
      };
    })
  );

  router.post(
    '/session-connections',
    sessionConnect,
    useSession,
    answer(async (scope, req) => {
      const connection = await sessionConnections.create(scope, parseSessionConnectionInput(req.body));
      return { connection };
    })
  );

  router.delete(
    '/session-connections/:id',
    useSession,
    answer(async (scope, req) => {
      const id = String((req.params as { id: string }).id);
      sessionConnections.remove(scope, id);
      return { ok: true };
    })
  );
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
  router.get(
    '/usage',
    manage,
    answer(async (_scope, req): Promise<AssistantUsage> => {
      const days = Number((req.query as { days?: unknown }).days ?? 30);
      if (!ASSISTANT_USAGE_DAYS.some((d) => d === days)) throw new ServiceError('invalid_input', `days must be one of ${ASSISTANT_USAGE_DAYS.join(', ')}.`);
      const [rows, prices] = await Promise.all([activity.spending(days), settings.prices()]);
      return summarise(days, rows, prices);
    })
  );
  const readSettings = async (scope: WorkspaceScope): Promise<AssistantSettings> => {
    const [read, used, tokensToday] = await Promise.all([settings.read(scope), activity.usage(scope), activity.tokensByModel()]);
    const paused = (name: string) => {
      const pausedSec = guards.pausedFor(name);
      return pausedSec ? { pausedSec } : {};
    };
    return {
      ...read,
      claude: { ...read.claude, ...paused(CLAUDE_PROVIDER) },
      others: read.others.map((o) => ({ ...o, ...paused(o.name) })),
      usedToday: used.all,
      tokensToday,
    };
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
    answer(async (_scope, req): Promise<AssistantTest> => {
      const { id } = (req.body ?? {}) as { id?: unknown };
      if (id !== undefined && typeof id !== 'string') throw new ServiceError('invalid_input', 'Choose one of the listed AIs.');
      const { target, models } = await settings.provider(id);
      const found = await testAi(target);
      return { ok: true, notListed: notListed(models, found.models), keyChecked: found.keyChecked };
    })
  );
  router.post(
    '/settings/providers/models',
    questions,
    manage,
    answer(async (_scope, req) => ({ models: await listModels({ adapter: 'openai', provider: 'This AI', ...parseTarget(req.body) }) }))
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
