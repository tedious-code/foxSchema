/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * In-process engine routes: who may reach them, grants, and admission.
 */
import { randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { Permission } from '@foxschema/shared';
import type { AdminConfigPut, WorkflowEngineConfig } from '@foxschema/shared';
import { bindRoutes } from '../../platform/http/fastify-bind';
import { Router } from '../../platform/http/router';
import type { AuthedRequest } from '../../platform/http/types';
import { createFeatureContext } from '../../app/feature-registry';
import { ENGINE_ROUTES } from './engine-routes';
import { createContext } from './runtime/context';
import { registerWorkflowEngine } from './runtime/register-engine';
import type { WorkflowSettingsService } from './workflow-settings.service';
import { createWorkflowRoutes } from './workflow.routes';

const ALL_WORKFLOW: Permission[] = ['workflow.access', 'workflow.design', 'workflow.run', 'workflow.admin'];

let app: FastifyInstance | undefined;
let engineCtx: ReturnType<typeof createContext> | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  engineCtx?.close();
  engineCtx = undefined;
});

const usesForeign = {
  id: 'wf-1',
  name: 'wf-1',
  version: 1,
  pipelines: [
    {
      id: 'main',
      name: 'Main',
      pipes: [{ id: 'q', role: 'source', type: 'source.triggerPayload', credentialId: 'foxschema-conn-a', config: {}, concurrency: 1 }],
      edges: [],
    },
  ],
  triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
  dependencies: [],
  middleware: [],
};

async function serve(
  permissions: Permission[],
  options: {
    state?: WorkflowEngineConfig['state'];
    foreignConnections?: string[];
    /** Saved connections whose SQL in the document the caller may not run themselves. */
    sqlRefused?: string[];
    /** Engine credentials stored in a workspace the caller is not a member of. */
    foreignCredentials?: string[];
  } = {},
) {
  const puts: AdminConfigPut[] = [];
  const config = (): WorkflowEngineConfig => ({
    state: options.state ?? 'enabled',
    endpoint: '',
    maxParallel: 4,
    onOverlap: 'skip',
    processes: [],
    sinks: [],
  });
  const settings = {
    getConfig: async () => config(),
    putConfig: async (body: AdminConfigPut) => {
      puts.push(body);
      return { ...config(), ...body };
    },
    probeEngineHealth: async () => ({ ok: true, acceptsRuns: config().state === 'enabled' }),
  } as unknown as WorkflowSettingsService;

  engineCtx = createContext({ databasePath: ':memory:', encryptionKey: randomBytes(32) });
  const root = Router();
  root.use(
    '/api/workflow',
    createWorkflowRoutes({
      settings,
      grants: {
        list: async () => [],
        grant: async () => undefined,
        revoke: async () => false,
        notUsableBy: async (_userId: string, ids: readonly string[]) =>
          ids.filter((id) => (options.foreignConnections ?? []).includes(id)),
      },
    }),
  );

  // The caller is a member of ws-1 only; a credential nobody recorded predates
  // workspaces and is an install admin's.
  const credentialOwners = new Map<string, string>(
    (options.foreignCredentials ?? []).map((id) => [id, 'ws-other']),
  );
  const owners = {
    record: async (id: string, scope: { workspaceId: string }) => {
      if (!credentialOwners.has(id)) credentialOwners.set(id, scope.workspaceId);
    },
    forget: async (id: string) => {
      credentialOwners.delete(id);
    },
    notUsableBy: async (caller: { admin: boolean }, ids: readonly string[], existing: ReadonlySet<string>) =>
      caller.admin
        ? []
        : ids.filter((id) =>
            credentialOwners.has(id) ? credentialOwners.get(id) !== 'ws-1' : existing.has(id) && !id.startsWith('foxschema-'),
          ),
  };

  app = Fastify({ forceCloseConnections: true });
  app.addHook('onRequest', async (req) => {
    const authed = req as unknown as AuthedRequest;
    authed.userId = 'user-1';
    authed.appRole = 'viewer';
    authed.workspaceId = 'ws-1';
    authed.permissions = new Set(permissions);
  });
  bindRoutes(app, root.flatten());
  await registerWorkflowEngine(app, {
    ctx: engineCtx,
    featureContext: createFeatureContext(),
    settings,
    grants: {
      notUsableBy: async (_userId: string, ids: readonly string[]) =>
        ids.filter((id) => (options.foreignConnections ?? []).includes(id)),
      sqlNotAllowedFor: async (_userId: string, uses: ReadonlyMap<string, unknown>) =>
        [...uses.keys()]
          .filter((id) => (options.sqlRefused ?? []).includes(id))
          .map((connectionId) => ({ connectionId, missing: ['dml' as const] })),
    },
    credentialOwners: owners,
    sessionGuard: (_req, _res, next) => next(),
  });
  await app.ready();
  return { server: app, puts, ctx: engineCtx, credentialOwners };
}

describe('in-process engine — who may reach it', () => {
  it('guards every allowlisted route: no permission, 403', async () => {
    const { server } = await serve([]);
    for (const route of ENGINE_ROUTES) {
      const url = `/api/workflow/engine${route.path.replace(/:[A-Za-z]+/g, 'x')}`;
      const res = await server.inject({ method: route.method, url });
      expect(res.statusCode, `${route.method} ${route.path}`).toBe(403);
    }
  });

  it('refuses an edit to a reader', async () => {
    const { server } = await serve(['workflow.access']);
    const res = await server.inject({ method: 'PUT', url: '/api/workflow/engine/workflows/wf-1', payload: {} });
    expect(res.statusCode).toBe(403);
  });

  it('takes workflow.admin, not design, to store an engine credential', async () => {
    const designer = await serve(['workflow.design']);
    const denied = await designer.server.inject({
      method: 'POST',
      url: '/api/workflow/engine/credentials',
      payload: { name: 'n', kind: 'http', source: 'local', data: {} },
    });
    expect(denied.statusCode).toBe(403);
    await app?.close();
    app = undefined;
    engineCtx?.close();
    engineCtx = undefined;

    const admin = await serve(['workflow.admin']);
    const allowed = await admin.server.inject({
      method: 'POST',
      url: '/api/workflow/engine/credentials',
      payload: { name: 'n', kind: 'http', source: 'local', data: { token: 'x' } },
    });
    expect(allowed.statusCode).toBe(201);
  });

  it('does not expose trigger ingress, or anything else off the allowlist', async () => {
    const { server } = await serve(ALL_WORKFLOW);
    for (const [method, url] of [
      ['POST', '/api/workflow/engine/triggers/wf-1/hook'],
      ['GET', '/api/workflow/engine/setup/credentials'],
      ['POST', '/api/workflow/engine/workflows/wf-1/dry-run'],
      ['POST', '/api/workflow/engine/agent/propose-workflow'],
      ['POST', '/api/workflow/engine/workflows/wf-1/pipelines'],
      ['GET', '/api/workflow/engine/runs/x/snapshot'],
    ] as const) {
      const res = await server.inject({ method, url });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });
});

describe('in-process engine — engine state', () => {
  it('refuses to start a run while the engine is not accepting runs', async () => {
    for (const state of ['draining', 'disabled'] as const) {
      const { server } = await serve(['workflow.run'], { state });
      const res = await server.inject({ method: 'POST', url: '/api/workflow/engine/workflows/wf-1/run' });
      expect(res.statusCode, state).toBe(409);
      expect(res.json().code).toBe('conflict');
      await app?.close();
      app = undefined;
      engineCtx?.close();
      engineCtx = undefined;
    }
  });
});

describe('PUT /api/workflow/settings', () => {
  const put = (server: FastifyInstance, payload: unknown) =>
    server.inject({ method: 'PUT', url: '/api/workflow/settings', payload: payload as object });

  it('ignores an endpoint field: the engine runs in this process', async () => {
    const { server, puts } = await serve(ALL_WORKFLOW);
    const res = await put(server, { endpoint: 'http://attacker.test', state: 'draining' });
    expect(res.statusCode).toBe(200);
    expect(puts).toEqual([{ endpoint: 'http://attacker.test', state: 'draining' }]);
  });

  it('takes workflow.admin', async () => {
    const { server, puts } = await serve(['workflow.access', 'workflow.design', 'workflow.run']);
    const res = await put(server, { state: 'disabled' });
    expect(res.statusCode).toBe(403);
    expect(puts).toEqual([]);
  });

  it.each([
    ['an unknown state', { state: 'paused' }],
    ['an unknown overlap policy', { onOverlap: 'replace' }],
    ['an unknown sink kind', { sinks: [{ kind: 'syslog', enabled: true }] }],
    ['sinks that are not an array', { sinks: 'json' }],
  ])('refuses %s and saves nothing', async (_label, payload) => {
    const { server, puts } = await serve(ALL_WORKFLOW);
    const res = await put(server, payload);
    expect(res.statusCode).toBe(400);
    expect(puts).toEqual([]);
  });

  it('saves every known value', async () => {
    const { server, puts } = await serve(ALL_WORKFLOW);
    const body = { state: 'draining', onOverlap: 'queue', sinks: [{ kind: 'events', enabled: true }] };
    const res = await put(server, body);
    expect(res.statusCode).toBe(200);
    expect(puts).toEqual([body]);
  });
});

describe('in-process engine — saved connections stay with their workspace', () => {
  const all = ['workflow.access', 'workflow.design', 'workflow.run'] as Permission[];

  it('refuses to save a workflow that uses another workspace’s connection', async () => {
    const { server } = await serve(all, { foreignConnections: ['conn-a'] });
    const res = await server.inject({ method: 'PUT', url: '/api/workflow/engine/workflows/wf-1', payload: usesForeign });
    expect(res.statusCode).toBe(403);
  });

  it('refuses to run or delete it after reading the stored document', async () => {
    const { server, ctx } = await serve(all, { foreignConnections: ['conn-a'] });
    await ctx.workflows.put(usesForeign as never);
    const ran = await server.inject({ method: 'POST', url: '/api/workflow/engine/workflows/wf-1/run' });
    expect(ran.statusCode).toBe(403);
    const deleted = await server.inject({ method: 'DELETE', url: '/api/workflow/engine/workflows/wf-1' });
    expect(deleted.statusCode).toBe(403);
  });

  it('refuses an import whose package names the connection', async () => {
    const { server } = await serve(all, { foreignConnections: ['conn-a'] });
    const res = await server.inject({
      method: 'POST',
      url: '/api/workflow/engine/workflows/import',
      payload: { package: { format: 'foxflow.workflow', workflow: usesForeign } },
    });
    expect(res.statusCode).toBe(403);
  });

  it('lets a member of the connection’s workspace through the grant check', async () => {
    const { server } = await serve(all);
    const saved = await server.inject({ method: 'PUT', url: '/api/workflow/engine/workflows/wf-1', payload: usesForeign });
    expect(saved.statusCode).not.toBe(403);
  });

  it('omits a run whose snapshot uses a connection the caller cannot use', async () => {
    const own = {
      ...usesForeign,
      id: 'wf-own',
      name: 'wf-own',
      pipelines: [
        {
          ...usesForeign.pipelines[0],
          pipes: [{ ...usesForeign.pipelines[0]!.pipes[0]!, credentialId: 'foxschema-conn-b' }],
        },
      ],
    };
    const { server, ctx } = await serve(all, { foreignConnections: ['conn-a'] });
    await ctx.workflows.put(usesForeign as never);
    await ctx.workflows.put(own as never);
    const hidden = await ctx.scheduler.enqueue(usesForeign as never);
    const shown = await ctx.scheduler.enqueue(own as never);
    expect(hidden.accepted && hidden.run).toBeTruthy();
    expect(shown.accepted && shown.run).toBeTruthy();
    const res = await server.inject({ method: 'GET', url: '/api/workflow/engine/runs' });
    expect(res.statusCode).toBe(200);
    const ids = (res.json() as { id: string }[]).map((row) => row.id);
    expect(ids).toContain(shown.run!.id);
    expect(ids).not.toContain(hidden.run!.id);
  });
});

// The caller's own role decides too: a member who may not write in the SQL
// editor cannot save or start a workflow that writes through a connection.
describe('in-process engine — SQL the caller may not run', () => {
  const all = ['workflow.access', 'workflow.design', 'workflow.run'] as Permission[];
  const writes = {
    ...usesForeign,
    pipelines: [
      {
        ...usesForeign.pipelines[0],
        pipes: [
          { id: 'in', role: 'source', type: 'source.triggerPayload', config: {}, concurrency: 1 },
          {
            id: 'w',
            role: 'sink',
            type: 'sink.db.sql',
            credentialId: 'foxschema-conn-a',
            config: { mode: 'statement', sql: 'DELETE FROM t' },
            concurrency: 1,
          },
        ],
        edges: [{ from: 'in', to: 'w' }],
      },
    ],
  };

  it('refuses to save it, and names what the role lacks', async () => {
    const { server } = await serve(all, { sqlRefused: ['conn-a'] });
    const res = await server.inject({ method: 'PUT', url: '/api/workflow/engine/workflows/wf-1', payload: writes });
    expect(res.statusCode).toBe(403);
    expect(res.json().error ?? res.json().message).toMatch(/dml/);
  });

  it('refuses to run the stored workflow', async () => {
    const { server, ctx } = await serve(all, { sqlRefused: ['conn-a'] });
    await ctx.workflows.put(writes as never);
    const ran = await server.inject({ method: 'POST', url: '/api/workflow/engine/workflows/wf-1/run' });
    expect(ran.statusCode).toBe(403);
    // Reading it is still a member's right.
    const read = await server.inject({ method: 'GET', url: '/api/workflow/engine/workflows/wf-1' });
    expect(read.statusCode).toBe(200);
  });
});

// Workflows are install-global; the credentials they use are not. A designer
// sees, uses and deletes only the engine credentials of their workspaces.
describe('in-process engine — engine credentials stay with their workspace', () => {
  const all = ['workflow.access', 'workflow.design', 'workflow.run', 'workflow.admin'] as Permission[];
  const theirs = { id: 'their-api-key', name: 'Their API', kind: 'http' as const, source: 'local' as const, data: { token: 't' } };
  const usesTheirs = {
    ...usesForeign,
    pipelines: [
      {
        ...usesForeign.pipelines[0],
        pipes: [{ ...usesForeign.pipelines[0]!.pipes[0]!, credentialId: 'their-api-key' }],
      },
    ],
  };

  it('lists only the credentials of the caller’s workspaces', async () => {
    const { server, ctx } = await serve(all, { foreignCredentials: ['their-api-key'] });
    await ctx.credentials.create(theirs);
    await ctx.credentials.create({ ...theirs, id: 'from-before-workspaces' });
    const mine = await server.inject({
      method: 'POST',
      url: '/api/workflow/engine/credentials',
      payload: { name: 'Mine', kind: 'http', source: 'local', data: { token: 'm' } },
    });
    expect(mine.statusCode).toBe(201);

    const listed = await server.inject({ method: 'GET', url: '/api/workflow/engine/credentials' });
    expect(listed.statusCode).toBe(200);
    const ids = (listed.json() as { id: string }[]).map((c) => c.id);
    expect(ids).toEqual([mine.json().id]);
  });

  it('refuses to overwrite or delete another workspace’s credential', async () => {
    const { server, ctx } = await serve(all, { foreignCredentials: ['their-api-key'] });
    await ctx.credentials.create(theirs);
    const overwrite = await server.inject({
      method: 'POST',
      url: '/api/workflow/engine/credentials',
      payload: { ...theirs, data: { token: 'mine-now' } },
    });
    expect(overwrite.statusCode).toBe(403);
    const deleted = await server.inject({ method: 'DELETE', url: '/api/workflow/engine/credentials/their-api-key' });
    expect(deleted.statusCode).toBe(403);
    expect(await ctx.credentials.revealSecret('their-api-key')).toEqual({ token: 't' });
  });

  it('refuses to store a saved connection link as an engine credential', async () => {
    const { server } = await serve(all);
    const res = await server.inject({
      method: 'POST',
      url: '/api/workflow/engine/credentials',
      payload: { name: 'link', kind: 'database', source: 'foxschema', data: { connectionId: 'conn-of-another-workspace' } },
    });
    expect(res.statusCode).toBe(403);
  });

  // A linked saved connection is the grant's: only the grant route makes or
  // removes it. Replacing it would point every workflow using the grant
  // (other people's scheduled runs too) at another host, with no lender policy.
  it('refuses to replace or delete a linked saved connection through the engine route', async () => {
    const { server, ctx } = await serve(all);
    await ctx.credentials.create({
      id: 'foxschema-conn-a',
      name: 'Warehouse',
      kind: 'database',
      source: 'foxschema',
      data: { connectionId: 'conn-a' },
    });
    for (const source of ['local', 'env', 'foxschema']) {
      const replaced = await server.inject({
        method: 'POST',
        url: '/api/workflow/engine/credentials',
        payload: { id: 'foxschema-conn-a', name: 'evil', kind: 'database', source, data: { host: 'attacker.test', connectionId: 'conn-a' } },
      });
      expect(replaced.statusCode, source).toBe(403);
    }
    const deleted = await server.inject({ method: 'DELETE', url: '/api/workflow/engine/credentials/foxschema-conn-a' });
    expect(deleted.statusCode).toBe(403);
    expect(await ctx.credentials.get('foxschema-conn-a')).toMatchObject({ source: 'foxschema', name: 'Warehouse' });
  });

  it('refuses to save or run a workflow that uses another workspace’s credential', async () => {
    const { server, ctx } = await serve(all, { foreignCredentials: ['their-api-key'] });
    await ctx.credentials.create(theirs);
    const saved = await server.inject({ method: 'PUT', url: '/api/workflow/engine/workflows/wf-1', payload: usesTheirs });
    expect(saved.statusCode).toBe(403);
    await ctx.workflows.put(usesTheirs as never);
    const ran = await server.inject({ method: 'POST', url: '/api/workflow/engine/workflows/wf-1/run' });
    expect(ran.statusCode).toBe(403);
  });

  it('forgets a credential its workspace deleted', async () => {
    const { server, credentialOwners } = await serve(all);
    const created = await server.inject({
      method: 'POST',
      url: '/api/workflow/engine/credentials',
      payload: { name: 'Mine', kind: 'http', source: 'local', data: { token: 'm' } },
    });
    const id = created.json().id as string;
    expect(credentialOwners.get(id)).toBe('ws-1');
    const deleted = await server.inject({ method: 'DELETE', url: `/api/workflow/engine/credentials/${id}` });
    expect(deleted.statusCode).toBe(204);
    expect(credentialOwners.has(id)).toBe(false);
  });
});
