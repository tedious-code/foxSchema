/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Checking and installing a dialect's driver, and testing a connection —
 * the steps before a connection can be saved or used.
 */
import type { FastifyReply } from 'fastify';
import { DriverDetector, IBM_DB_VERSION, type ConnectionModule } from '@foxschema/db';
import type { AppRequest, AuthedRequest } from '../../platform/http/types';
import { Router, reads } from '../../platform/http/router';
import { scopeOf } from '../../platform/http/scope';
import { sendError, sendThrown } from '../../platform/http/respond';
import { driversManaged, MANAGED_DRIVERS_ERROR } from '../../platform/runtime/deployment';
import { toApiError } from '../../platform/contracts/actor';
import { requireAnyPermission, requirePermissions } from '../../platform/authorization/rbac.guard';
import type { ConnectionRef, ConnectionResolver } from '../../platform/connections/resolve';

export function createConnectionToolRoutes(deps: {
  connectionModule: ConnectionModule;
  resolveRef: ConnectionResolver['resolveRef'];
}): Router {
  const router = Router();
  const { connectionModule, resolveRef } = deps;

  router.get('/driver/check', (req: AppRequest, res: FastifyReply) => {
    const dialect = String(req.query.dialect ?? '');
    try {
      const driver = connectionModule.checkDriver(dialect);
      res.send(driversManaged() ? { ...driver, managed: true } : driver);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Invalid dialect';
      sendError(res, 'invalid_input', message);
    }
  });

  // Installing runs npm (and, for Db2, a native build) on the server, for every
  // workspace. Any signed-in account could do it while the only button was in
  // the credential form; the SQL editor now offers it on every failed run.
  router.post('/driver/install', requirePermissions('admin.drivers'), async (req: AppRequest, res: FastifyReply) => {
    if (driversManaged()) {
      sendError(res, 'forbidden', MANAGED_DRIVERS_ERROR, { extra: { success: false } });
      return;
    }
    const { dialect } = (req.body ?? {}) as { dialect?: unknown };
    // Without this, a missing dialect reached DriverDetector and came back as a
    // 500 — the caller's malformed request reported as a server fault.
    if (typeof dialect !== 'string' || !dialect.trim()) {
      sendError(res, 'invalid_input', 'A dialect is required to install a driver.', {
        extra: { success: false },
      });
      return;
    }

    try {
      const packageName = DriverDetector.getPackageName(dialect);
      const versionPin = packageName === 'ibm_db' ? IBM_DB_VERSION : undefined;

      // Resolve monorepo vs packaged cwd (bundled ui-server used to install into `/`).
      // ibm_db must run install scripts so clidriver downloads + native binding builds.
      const {
        installAndVerifyDriver,
        driverInstallHints,
        npmErrorExcerpt,
        publicNpmCommand,
      } = await import('../../internal/driver-install');

      const result = await installAndVerifyDriver(packageName, versionPin);

      const tryCmd = publicNpmCommand(result.manualCommand);
      const failed = { extra: { success: false } };

      if (result.code === null) {
        // npm never started (not on PATH, blocked by policy). The spawn error
        // is the only useful detail; without this it was reported as "install
        // finished but the driver failed to load", which sends the user off
        // debugging the driver instead of their PATH.
        const detail = npmErrorExcerpt(result.stderr, result.stdout);
        sendError(
          res,
          'failed',
          `Could not run npm for ${packageName}${detail ? `: ${detail}` : ''}. ` +
            `Try it yourself: ${tryCmd}. ${driverInstallHints(packageName)}`,
          failed
        );
        return;
      }

      if (result.code !== 0) {
        const detail = npmErrorExcerpt(result.stderr, result.stdout);
        sendError(
          res,
          'failed',
          `npm install ${packageName} failed (exit ${result.code})${detail ? `: ${detail}` : ''}. ` +
            `Try: ${tryCmd}. ${driverInstallHints(packageName)}`,
          failed
        );
        return;
      }

      if (!result.ok) {
        // npm exited 0 but driver still does not load (scripts skipped / wrong arch).
        sendError(
          res,
          'failed',
          `Install finished but ${packageName} still failed to load` +
            (result.error ? `: ${result.error}` : '') +
            `. Try: ${tryCmd}. ${driverInstallHints(packageName)}` +
            ` Then restart Fox Schema (\`foxschema stop && foxschema\`).`,
          failed
        );
        return;
      }

      res.send({
        success: true,
        hint: 'If the driver still shows missing, restart Fox Schema so the process reloads native bindings.',
      });
    } catch (error: unknown) {
      sendThrown(res, error, 'Installation failed', { extra: { success: false } });
    }
  });

  router.post(
    '/connection/test',
    reads,
    requireAnyPermission('schema.browse', 'schema.compare', 'editor.run', 'utility.access'),
    async (req: AppRequest, res: FastifyReply) => {
      let resolved: Awaited<ReturnType<typeof resolveRef>>;
      try {
        resolved = await resolveRef(scopeOf(req as AuthedRequest), req.body as ConnectionRef);
      } catch (error: unknown) {
        sendThrown(res, error, 'Connection failed', { extra: { success: false } });
        return;
      }
      const normalizedDialect = resolved.dialect.trim().toLowerCase();
      if (normalizedDialect === 'sqlite' || normalizedDialect === 'duckdb') {
        const opt = (resolved.option ?? {}) as Record<string, unknown>;
        const hasPath = [opt.database, opt.connectionString, opt.filename, opt.file].some(
          (v) => typeof v === 'string' && v.trim().length > 0
        );
        if (!hasPath) {
          const label = normalizedDialect === 'duckdb' ? 'DuckDB' : 'SQLite';
          sendError(res, 'invalid_input', `Database file path is required for ${label}.`, {
            extra: { success: false },
          });
          return;
        }
      }
      try {
        const { success, version } = await connectionModule.testConnection(resolved.dialect, resolved.option);
        res.send({ success, version, error: success ? undefined : 'Connection test returned false' });
      } catch (error: unknown) {
        // A refused login or an unreachable host is the answer to the test, not
        // a fault in Fox: it came back as a 500. It is the form's details that
        // need fixing, so it answers 400 with the driver's (redacted) message.
        const body = toApiError(error, 'Connection failed');
        if (body.code === 'failed') {
          sendError(res, 'invalid_input', body.error, { extra: { success: false } });
        } else {
          sendThrown(res, error, 'Connection failed', { extra: { success: false } });
        }
      }
    }
  );

  return router;
}
