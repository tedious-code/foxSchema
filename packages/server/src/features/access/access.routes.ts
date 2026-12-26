/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Access routes: index fragmentation, DBA utilities, database access.
 */
import { scopeOf } from '../../platform/http/scope';
import type { WorkspaceScope } from '../../platform/http/scope';
import type { FastifyReply } from 'fastify';
import type { AppRequest } from '../../platform/http/types';
import { Router, reads } from '../../platform/http/router';
import type { ConnectionModule } from '@foxschema/db';
import { requireAnyPermission, requirePermissions } from '../../platform/authorization/rbac.guard';
import { rateLimit } from '../../platform/guards/rate-limit';
import type { AuthedRequest } from '../../platform/http/types';
import type { ConnectionRef } from '../../platform/connections/resolve';
import { probeTableFragmentation, mapPool } from './index-fragmentation.service';
import {
  executeSessionControl,
  executeTableMaintenance,
  probeDbaUtility,
  probeSessionLocks,
  probeTableHealth,
} from './dba-utilities.service';
import {
  clampTopSqlLimit,
  isTopSqlSortBy,
  probeTopSql,
  TOP_SQL_SORT_OPTIONS,
  type TopSqlSortBy,
} from './top-sql.service';
import { probeServerConfig } from './server-config.service';
import { scanColumnDrop } from './column-drop-scan.service';
import { probeEarlyWarnings } from './early-warning.service';
import type { DbaUtilityKind } from '@foxschema/features';
import { probeDbAccess } from './db-access.service';
import { buildIndexFragmentationCustomTemplate, dialectSupportsIndexFragmentation } from '@foxschema/features';
import { dialectFamily } from '@foxschema/sql';
import { sendError, sendThrown } from '../../platform/http/respond';

export interface AccessRouteDeps {
  resolveRef: (
    scope: WorkspaceScope | undefined,
    ref: ConnectionRef
  ) => Promise<{ dialect: string; option: Record<string, unknown>; schema: string }>;
  connectionModule: ConnectionModule;
}

export function createAccessRoutes(deps: AccessRouteDeps): Router {
  const router = Router();
  const indexFragLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
  const indexFragBatchLimiter = rateLimit({ windowMs: 60 * 1000, max: 10 });
  const dbaUtilityLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
  const topSqlLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
  const serverConfigLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
  const columnDropLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
  const dbAccessLimiter = rateLimit({ windowMs: 60 * 1000, max: 20 });

  router.post(
    '/schema/index-fragmentation',
    reads,
    indexFragLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
    const body = req.body as ConnectionRef & {
      table?: unknown;
      schema?: unknown;
      customSql?: unknown;
      preferCustom?: unknown;
    };
    const table = typeof body.table === 'string' ? body.table.trim() : '';
    if (!table) {
      sendError(res, 'invalid_input', 'table is required.');
      return;
    }
    const customSql = typeof body.customSql === 'string' ? body.customSql.trim() : '';
    const preferCustom = body.preferCustom === true;
    try {
      const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
      const schema =
        (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
      const probed = await probeTableFragmentation({
        dialect: resolved.dialect,
        option: resolved.option,
        schema,
        table,
        customSql,
        preferCustom,
      });
      if (!probed.ok) {
        const { status, ...rest } = probed.failure;
        res.status(status).send(rest);
        return;
      }
      res.send(probed.value);
    } catch (error: unknown) {
      sendThrown(res, error, 'Failed to load index fragmentation');
    }
  });

  router.post(
    '/schema/index-fragmentation-batch',
    reads,
    indexFragBatchLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & {
        tables?: unknown;
        schema?: unknown;
      };
      const tables = Array.isArray(body.tables)
        ? body.tables
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter(Boolean)
        : [];
      if (tables.length === 0) {
        sendError(res, 'invalid_input', 'tables[] is required.');
        return;
      }
      if (tables.length > 80) {
        sendError(res, 'invalid_input', 'At most 80 tables per batch request.');
        return;
      }
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const schema =
          (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
        const support = dialectSupportsIndexFragmentation(resolved.dialect);
        const results = await mapPool(tables, 3, async (table) => {
          const probed = await probeTableFragmentation({
            dialect: resolved.dialect,
            option: resolved.option,
            schema,
            table,
          });
          if (!probed.ok) {
            return {
              table,
              ok: false as const,
              error: probed.failure.error,
              rows: [],
              defrag: {} as Record<string, string[]>,
            };
          }
          return {
            table,
            ok: true as const,
            rows: probed.value.rows,
            defrag: probed.value.defrag,
            mode: probed.value.mode,
            source: probed.value.source,
            warning: probed.value.warning,
          };
        });
        res.send({
          support,
          dialect: resolved.dialect,
          schema,
          results,
          customSqlTemplate: buildIndexFragmentationCustomTemplate({
            dialect: resolved.dialect,
            schema,
            table: tables[0]!,
          }),
        });
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to load index fragmentation batch');
      }
    }
  );

  router.post(
    '/schema/column-dependencies',
    reads,
    columnDropLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & { schema?: unknown; table?: unknown; column?: unknown };
      const table = typeof body.table === 'string' ? body.table : '';
      const column = typeof body.column === 'string' ? body.column : '';
      if (!table.trim() || !column.trim()) {
        sendError(res, 'invalid_input', 'table and column are required.');
        return;
      }
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const database = typeof resolved.option.database === 'string' ? resolved.option.database : '';
        const mysql = dialectFamily(resolved.dialect) === 'mysql';
        const schema =
          (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || (mysql ? database : '');
        const scanned = await scanColumnDrop({
          dialect: resolved.dialect,
          option: resolved.option,
          target: { schema, table, column },
        });
        if (!scanned.ok) {
          sendError(res, 'invalid_input', scanned.error);
          return;
        }
        res.send(scanned.scan);
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to scan the column');
      }
    }
  );

  router.post(
    '/schema/dba-utility',
    reads,
    dbaUtilityLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
    const body = req.body as ConnectionRef & {
      kind?: unknown;
      schema?: unknown;
    };
    const kindRaw = typeof body.kind === 'string' ? body.kind.trim() : '';
    const allowed: DbaUtilityKind[] = ['pool', 'sessions', 'system', 'sizes'];
    if (!allowed.includes(kindRaw as DbaUtilityKind)) {
      sendError(res, 'invalid_input', 'kind must be one of: pool, sessions, system, sizes.');
      return;
    }
    const kind = kindRaw as DbaUtilityKind;
    try {
      const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
      const schema =
        (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
      const probed = await probeDbaUtility({
        dialect: resolved.dialect,
        option: resolved.option,
        kind,
        schema,
      });
      if (!probed.ok) {
        const { status, ...rest } = probed.failure;
        res.status(status).send(rest);
        return;
      }
      res.send({ ...probed.value, dialect: resolved.dialect, schema });
    } catch (error: unknown) {
      sendThrown(res, error, 'Failed to run DBA utility');
    }
  });

  router.post(
    '/schema/session-locks',
    reads,
    dbaUtilityLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & { schema?: unknown };
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const schema =
          (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
        const probed = await probeSessionLocks({
          dialect: resolved.dialect,
          option: resolved.option,
        });
        if (!probed.ok) {
          const { status, ...rest } = probed.failure;
          res.status(status).send(rest);
          return;
        }
        res.send({ ...probed.value, dialect: resolved.dialect, schema });
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to probe session locks');
      }
    },
  );

  router.post(
    '/schema/session-control',
    dbaUtilityLimiter,
    requirePermissions('utility.access', 'utility.dba.control'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & { action?: unknown; sessionId?: unknown };
      const action = typeof body.action === 'string' ? body.action.trim() : '';
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      if (action !== 'cancel' && action !== 'terminate') {
        sendError(res, 'invalid_input', 'action must be cancel or terminate.');
        return;
      }
      if (!sessionId) {
        sendError(res, 'invalid_input', 'sessionId is required.');
        return;
      }
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const result = await executeSessionControl({
          dialect: resolved.dialect,
          option: resolved.option,
          action,
          sessionId,
        });
        if (!result.ok) {
          res.status(result.failure.status).send({ error: result.failure.error });
          return;
        }
        res.send(result.value);
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to control session');
      }
    },
  );

  router.post(
    '/schema/table-health',
    reads,
    dbaUtilityLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & { schema?: unknown };
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const schema =
          (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
        const probed = await probeTableHealth({
          dialect: resolved.dialect,
          option: resolved.option,
          schema,
        });
        if (!probed.ok) {
          const { status, ...rest } = probed.failure;
          res.status(status).send(rest);
          return;
        }
        res.send({ ...probed.value, dialect: resolved.dialect, schema });
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to probe table health');
      }
    },
  );

  router.post(
    '/schema/early-warnings',
    reads,
    dbaUtilityLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & { schema?: unknown };
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const schema =
          (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
        const checks = await probeEarlyWarnings({ dialect: resolved.dialect, option: resolved.option, schema });
        res.send({ dialect: resolved.dialect, schema, checks });
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to run the early-warning checks');
      }
    },
  );

  router.post(
    '/schema/table-maintenance',
    dbaUtilityLimiter,
    requirePermissions('utility.access', 'utility.dba.control'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & {
        action?: unknown;
        schema?: unknown;
        table?: unknown;
      };
      const action = typeof body.action === 'string' ? body.action.trim() : '';
      const table = typeof body.table === 'string' ? body.table.trim() : '';
      if (action !== 'analyze' && action !== 'vacuum' && action !== 'optimize') {
        sendError(res, 'invalid_input', 'action must be analyze, vacuum, or optimize.');
        return;
      }
      if (!table) {
        sendError(res, 'invalid_input', 'table is required.');
        return;
      }
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const schema =
          (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
        const result = await executeTableMaintenance({
          dialect: resolved.dialect,
          option: resolved.option,
          action,
          schema,
          table,
        });
        if (!result.ok) {
          res.status(result.failure.status).send({ error: result.failure.error });
          return;
        }
        res.send(result.value);
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to run table maintenance');
      }
    },
  );

  router.post(
    '/schema/db-access',
    reads,
    dbAccessLimiter,
    // Access workspace tabs use access.*; Utilities → Database Access uses
    // utility.access. Either family may load the catalog.
    requireAnyPermission(
      'utility.access',
      'access.access',
      'access.users',
      'access.builder',
      'access.diff',
      'access.inspector',
      'access.report',
    ),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & { schema?: unknown };
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const schema =
          (typeof body.schema === 'string' && body.schema.trim()) || resolved.schema || '';
        const probed = await probeDbAccess({
          dialect: resolved.dialect,
          option: resolved.option,
          schema,
        });
        if (!probed.ok) {
          const { status, ...rest } = probed.failure;
          res.status(status).send(rest);
          return;
        }
        res.send(probed.value);
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to load database users and privileges');
      }
    }
  );

  router.post(
    '/schema/top-sql',
    reads,
    topSqlLimiter,
    // Strictly gated by utility.trace: query digests can reveal other users' SQL.
    requirePermissions('utility.trace'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = (req.body ?? {}) as ConnectionRef & {
        sortBy?: unknown;
        limit?: unknown;
      };
      let sortBy: TopSqlSortBy = 'totalTime';
      if (body.sortBy !== undefined && body.sortBy !== null && body.sortBy !== '') {
        if (!isTopSqlSortBy(body.sortBy)) {
          sendError(
            res,
            'invalid_input',
            `sortBy must be one of: ${TOP_SQL_SORT_OPTIONS.join(', ')}.`,
          );
          return;
        }
        sortBy = body.sortBy;
      }
      const limit = clampTopSqlLimit(body.limit);
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const probed = await probeTopSql({
          dialect: resolved.dialect,
          option: resolved.option,
          sortBy,
          limit,
        });
        if (!probed.ok) {
          const { status, ...rest } = probed.failure;
          res.status(status).send(rest);
          return;
        }
        res.send(probed.value);
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to probe Top-SQL digests');
      }
    },
  );

  router.post(
    '/schema/server-config',
    reads,
    serverConfigLimiter,
    requirePermissions('utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = (req.body ?? {}) as ConnectionRef;
      try {
        const resolved = await deps.resolveRef(scopeOf(req as AuthedRequest), body);
        const probed = await probeServerConfig({
          dialect: resolved.dialect,
          option: resolved.option,
        });
        if (!probed.ok) {
          const { status, ...rest } = probed.failure;
          res.status(status).send(rest);
          return;
        }
        res.send(probed.value);
      } catch (error: unknown) {
        sendThrown(res, error, 'Failed to load server configuration');
      }
    },
  );

  return router;
}
