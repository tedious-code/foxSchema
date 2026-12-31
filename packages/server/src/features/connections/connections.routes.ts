import type { FastifyReply } from 'fastify';
import { checkConnectionName } from '@foxschema/shared';
import { scopeOf } from '../../platform/http/scope';
import type { AppRequest } from '../../platform/http/types';
import { Router } from '../../platform/http/router';
import { ConnectionStore } from '../../platform/connections/connection-store.service';
import { pruneOrphanFileQueryConnections } from '../files';
import type { AuthedRequest } from '../../platform/http/types';
import { sendError, sendThrown } from '../../platform/http/respond';
import { canManageConnections } from '../../platform/authorization/connection-access';

/** CRUD for the signed-in user's saved connections (credentials encrypted at rest). */
export function createConnectionStoreRoutes(store: ConnectionStore): Router {
  const router = Router();

  router.get('/', async (req: AuthedRequest, res: FastifyReply) => {
    // Drop stale Query-files workspaces whose temp DB expired — keeps upgrades
    // and long-running sessions free of dead `Files:` credentials.
    await pruneOrphanFileQueryConnections(store, scopeOf(req)!).catch(() => undefined);
    const list = await store.list(scopeOf(req)!);
    // Demo visitors use saved connections by ID only: never expose the backing
    // database server IP/host, port, username, TLS details, or server file path.
    const connections =
      req.appRole === 'demo'
        ? list.map((c) => {
            const isFile = c.dialect === 'sqlite' || c.dialect === 'duckdb';
            return {
              id: c.id,
              name: c.name,
              dialect: c.dialect,
              ...(c.schema ? { schema: c.schema } : {}),
              ...(!isFile && c.database ? { database: c.database } : {}),
              hasPassword: c.hasPassword,
              createdAt: c.createdAt,
            };
          })
        : list;
    res.send({ connections });
  });

  router.post('/', async (req: AuthedRequest, res: FastifyReply) => {
    // Admin, workspace owner/editor, or a viewer in its own personal workspace.
    if (!canManageConnections(req)) {
      sendError(res, 'forbidden', 'Viewers can use shared workspace connections. An editor or owner saves or deletes them.');
      return;
    }
    const { name, dialect, schema, option, savePassword } = req.body as {
      name?: string;
      dialect?: string;
      schema?: string;
      option?: Record<string, unknown>;
      savePassword?: boolean;
    };
    if (!dialect || !option) {
      sendError(res, 'invalid_input', 'dialect and option are required');
      return;
    }
    const checked = checkConnectionName(name);
    if (!checked.ok) {
      sendError(res, 'invalid_input', checked.error);
      return;
    }
    try {
      res.send({
        connection: await store.create(scopeOf(req)!, { name: checked.name || undefined, dialect, schema, option, savePassword }),
      });
    } catch (error: unknown) {
      sendThrown(res, error, 'Failed to save connection');
    }
  });

  router.put('/:id', async (req: AuthedRequest, res: FastifyReply) => {
    // Admin, workspace owner/editor, or a viewer in its own personal workspace.
    if (!canManageConnections(req)) {
      sendError(res, 'forbidden', 'Viewers can use shared workspace connections. An editor or owner saves or deletes them.');
      return;
    }
    const { name, dialect, schema, option, savePassword } = req.body as {
      name?: string;
      dialect?: string;
      schema?: string;
      option?: Record<string, unknown>;
      savePassword?: boolean;
    };
    if (!dialect || !option) {
      sendError(res, 'invalid_input', 'dialect and option are required');
      return;
    }
    const checked = checkConnectionName(name);
    if (!checked.ok) {
      sendError(res, 'invalid_input', checked.error);
      return;
    }
    try {
      const updated = await store.update(scopeOf(req)!, String(req.params.id), {
        name: checked.name || undefined,
        dialect,
        schema,
        option,
        savePassword,
      });
      if (!updated) {
        sendError(res, 'not_found', 'Connection not found');
        return;
      }
      res.send({ connection: updated });
    } catch (error: unknown) {
      sendThrown(res, error, 'Failed to update connection');
    }
  });

  router.delete('/:id', async (req: AuthedRequest, res: FastifyReply) => {
    // Admin, workspace owner/editor, or a viewer in its own personal workspace.
    if (!canManageConnections(req)) {
      sendError(res, 'forbidden', 'Viewers can use shared workspace connections. An editor or owner saves or deletes them.');
      return;
    }
    const removed = await store.remove(scopeOf(req)!, String(req.params.id));
    if (!removed) {
      sendError(res, 'not_found', 'Saved connection not found');
      return;
    }
    res.send({ ok: true });
  });

  return router;
}
