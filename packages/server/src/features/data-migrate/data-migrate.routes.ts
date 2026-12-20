/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Data migration routes.
 */
import { scopeOf } from '../../platform/http/scope';
import type { ConnectionResolver } from '../../platform/connections/resolve';
import type { FastifyReply } from 'fastify';
import type { AppRequest } from '../../platform/http/types';
import { Router } from '../../platform/http/router';
import { requirePermissions, denyUnless } from '../../platform/authorization/rbac.guard';
import type { AuthedRequest } from '../../platform/http/types';
import type { ConnectionRef } from '../../platform/connections/resolve';
import { rateLimit } from '../../platform/guards/rate-limit';
import { DATA_MIGRATE_MAX_OPS } from '@foxschema/shared';
import { MAX_STATEMENT_LENGTH } from '../sql-editor';
import type { Permission } from '@foxschema/shared';
import { CATEGORY_PERMISSION, DATAGRID_ACTION_PERMISSION } from '@foxschema/shared';
import { sqlStatementCategories, statementVerb } from '@foxschema/sql';
import { dialectFeatures } from '@foxschema/features';
import { isSingleSqlStatement } from '../../platform/statements/single-statement';
import { executeDataMigrateOps, type DataMigrateExecOp } from './data-migrate-execute';
import { identitySessionSql } from './identity-session';
import { sequenceResyncSql, type DataMigrateSequenceResync } from './sequence-resync';
import type {
  DataMigrateHistoryStore,
  DataMigrateOpResult,
  DataMigrateRunStatus,
} from './data-migrate-history.service';
import { sendConnectionRefError, sendError, sendThrown } from '../../platform/http/respond';

export interface DataMigrateRouteDeps {
  resolveRef: ConnectionResolver['resolveRef'];
  dataMigrateHistory: DataMigrateHistoryStore;
}

export function createDataMigrateRoutes(deps: DataMigrateRouteDeps): Router {
  const router = Router();
  const sqlExecuteLimiter = rateLimit({ windowMs: 60 * 1000, max: 60 });
  router.post(
    '/data-migrate/execute',
    requirePermissions('editor.dml'),
    sqlExecuteLimiter,
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as ConnectionRef & {
        ops?: unknown;
        useTransaction?: unknown;
        continueOnError?: unknown;
        identityInsertTable?: unknown;
        sequenceResync?: unknown;
      };
      const authed = req as AuthedRequest;
      if (!Array.isArray(body.ops) || body.ops.length === 0) {
        sendError(res, 'invalid_input', 'ops[] is required.');
        return;
      }
      if (body.ops.length > DATA_MIGRATE_MAX_OPS) {
        sendError(res, 'invalid_input', `At most ${DATA_MIGRATE_MAX_OPS} ops per data migrate.`);
        return;
      }
      // The connection first: each op is classified as its database reads it.
      let resolved;
      try {
        resolved = await deps.resolveRef(scopeOf(authed), body);
      } catch (error: unknown) {
        sendConnectionRefError(res, error);
        return;
      }
      const { dialect } = resolved;
      // Redis, MongoDB and ClickHouse open no transaction: each row is final as
      // it runs, so "roll back the whole batch" is a promise they cannot keep.
      // Refuse an explicit request, as /sql/execute does for One transaction.
      // An omitted flag defaults to whatever the engine can do.
      const transactions = dialectFeatures(dialect).transactions;
      if (body.useTransaction === true && !transactions.supported) {
        sendError(res, 'invalid_input', `${transactions.reason} Turn Transaction off to migrate without one.`);
        return;
      }
      const ops: DataMigrateExecOp[] = [];
      const needed = new Set<Permission>(['editor.dml']);
      for (const raw of body.ops) {
        if (!raw || typeof raw !== 'object') {
          sendError(res, 'invalid_input', 'Each op must be an object.');
          return;
        }
        const o = raw as Record<string, unknown>;
        if (o.op !== 'insert' && o.op !== 'update' && o.op !== 'delete') {
          sendError(res, 'invalid_input', 'op must be insert, update, or delete.');
          return;
        }
        if (typeof o.key !== 'string' || typeof o.sql !== 'string' || !o.sql.trim()) {
          sendError(res, 'invalid_input', 'Each op needs key and sql.');
          return;
        }
        if (o.sql.length > MAX_STATEMENT_LENGTH) {
          sendError(res, 'invalid_input', `Each op.sql must be under ${MAX_STATEMENT_LENGTH} characters.`);
          return;
        }
        if (o.params !== undefined && !Array.isArray(o.params)) {
          sendError(res, 'invalid_input', 'op.params must be an array when set.');
          return;
        }
        // Fail-closed like /sql/execute: classify the SQL itself so a client cannot
        // label op=insert while sending DELETE/DDL/GRANT and bypass finer permissions.
        const categories = sqlStatementCategories(o.sql, dialect);
        if (categories.length === 0) {
          sendError(res, 'invalid_input', 'Could not classify op.sql.');
          return;
        }
        for (const category of categories) {
          const permission = CATEGORY_PERMISSION[category as keyof typeof CATEGORY_PERMISSION];
          if (permission) needed.add(permission);
          if (category !== 'dml') {
            sendError(res, 'invalid_input', `Data migrate op.sql must be DML (got ${category}).`);
            return;
          }
        }
        // Same batch-smuggling guard as /sql/execute — see isSingleSqlStatement.
        if (!isSingleSqlStatement(o.sql, dialect)) {
          sendError(res, 'invalid_input', 'Each op.sql must be a single statement.');
          return;
        }
        const verb = statementVerb(o.sql, dialect);
        if (verb !== o.op) {
          sendError(res, 'invalid_input', `op.sql verb (${verb ?? 'unknown'}) must match op (${o.op}).`);
          return;
        }
        needed.add(DATAGRID_ACTION_PERMISSION[o.op]);
        ops.push({
          op: o.op,
          key: o.key,
          sql: o.sql,
          params: Array.isArray(o.params) ? o.params : [],
        });
      }
      if (denyUnless(authed, res, ...needed)) return;

      // Include identity on SQL Server / Azure SQL needs the session opened
      // around the ops. See identity-session.ts for why it is derived here
      // rather than sent by the client.
      const session = identitySessionSql(
        resolved.dialect,
        typeof body.identityInsertTable === 'string' ? body.identityInsertTable : '',
        resolved.schema
      );
      if (!session.ok) {
        sendError(res, 'invalid_input', session.error);
        return;
      }
      const sessionSql = session.sessionSql;

      // Inserts that write an id themselves leave a Postgres-family sequence
      // behind. The client names the table and columns; the statement is built
      // here (sequence-resync.ts), for the same reason as the session above.
      let sequenceResync: DataMigrateSequenceResync | undefined;
      if (body.sequenceResync !== undefined && body.sequenceResync !== null) {
        const raw = body.sequenceResync as { table?: unknown; columns?: unknown };
        if (
          typeof raw !== 'object' ||
          typeof raw.table !== 'string' ||
          !Array.isArray(raw.columns) ||
          raw.columns.some((c) => typeof c !== 'string')
        ) {
          sendError(res, 'invalid_input', 'sequenceResync needs table and columns[].');
          return;
        }
        const built = sequenceResyncSql(resolved.dialect, raw.table, raw.columns as string[], resolved.schema);
        if (!built.ok) {
          sendError(res, 'invalid_input', built.error);
          return;
        }
        if (built.statements || built.manual) {
          sequenceResync = { statements: built.statements, manual: built.manual };
        }
      }

      try {
        const out = await executeDataMigrateOps(
          resolved.dialect,
          resolved.option,
          resolved.schema,
          ops,
          {
            useTransaction: body.useTransaction !== false && transactions.supported,
            continueOnError: Boolean(body.continueOnError),
            sessionSql,
            sequenceResync,
          }
        );
        res.send(out);
      } catch (error: unknown) {
        sendThrown(res, error, 'Data migrate failed');
      }
    }
  );

  router.get('/data-migrations', requirePermissions('editor.dml'), async (req: AppRequest, res: FastifyReply) => {
    res.send({ runs: await deps.dataMigrateHistory.list(scopeOf(req as AuthedRequest)!) });
  });

  router.post(
    '/data-migrations/start',
    requirePermissions('editor.dml'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as {
        dialect?: string;
        sourceHost?: string;
        targetHost?: string;
        database?: string;
        schema?: string;
        tableName?: string;
        rowCount?: number;
        opsEnabled?: { insert?: boolean; update?: boolean; delete?: boolean };
        includeIdentity?: boolean;
        keyColumns?: string[];
        script?: string;
        snapshotJson?: string;
      };
      if (!body.dialect || typeof body.script !== 'string') {
        sendError(res, 'invalid_input', 'dialect and script are required');
        return;
      }
      const started = await deps.dataMigrateHistory.start(scopeOf(req as AuthedRequest)!, {
        dialect: body.dialect,
        sourceHost: body.sourceHost,
        targetHost: body.targetHost,
        database: body.database,
        schema: body.schema,
        tableName: body.tableName,
        rowCount: typeof body.rowCount === 'number' ? body.rowCount : 0,
        opsEnabled: {
          insert: Boolean(body.opsEnabled?.insert),
          update: Boolean(body.opsEnabled?.update),
          delete: Boolean(body.opsEnabled?.delete),
        },
        includeIdentity: Boolean(body.includeIdentity),
        keyColumns: Array.isArray(body.keyColumns)
          ? body.keyColumns.filter((k): k is string => typeof k === 'string')
          : [],
        script: body.script,
        snapshotJson: body.snapshotJson,
      });
      res.send(started);
    }
  );

  router.post(
    '/data-migrations/:id/finish',
    requirePermissions('editor.dml'),
    async (req: AppRequest, res: FastifyReply) => {
      const body = req.body as {
        status?: DataMigrateRunStatus;
        results?: DataMigrateOpResult[];
        error?: string;
      };
      const status = body.status;
      if (status !== 'SUCCESS' && status !== 'PARTIAL_SUCCESS' && status !== 'FAILED') {
        sendError(res, 'invalid_input', 'Invalid status');
        return;
      }
      const run = await deps.dataMigrateHistory.get(
        scopeOf(req as AuthedRequest)!,
        String(req.params.id)
      );
      if (!run) {
        sendError(res, 'not_found', 'Data migrate run not found');
        return;
      }
      await deps.dataMigrateHistory.finish(String(req.params.id), {
        status,
        results: Array.isArray(body.results) ? body.results : [],
        error: body.error,
      });
      res.send({ ok: true });
    }
  );

  router.get(
    '/data-migrations/:id',
    requirePermissions('editor.dml'),
    async (req: AppRequest, res: FastifyReply) => {
      const run = await deps.dataMigrateHistory.get(
        scopeOf(req as AuthedRequest)!,
        String(req.params.id)
      );
      if (!run) {
        sendError(res, 'not_found', 'Data migrate run not found');
        return;
      }
      res.send({ run });
    }
  );

  router.delete(
    '/data-migrations/:id',
    requirePermissions('editor.dml'),
    async (req: AppRequest, res: FastifyReply) => {
      const removed = await deps.dataMigrateHistory.remove(
        scopeOf(req as AuthedRequest)!,
        String(req.params.id)
      );
      if (!removed) {
        sendError(res, 'not_found', 'Data migration run not found');
        return;
      }
      res.send({ ok: true });
    }
  );

  return router;
}
