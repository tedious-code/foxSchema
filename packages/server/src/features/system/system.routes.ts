/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The app about itself: liveness and version, updates, where its metadata
 * lives, and what long-running work is in flight. No product domain owns
 * these, so they live here rather than in the HTTP bootstrap.
 */
import type { FastifyReply } from 'fastify';
import { API_CONTRACT, isDemoRole } from '@foxschema/shared';
import type { AppRequest, AuthedRequest } from '../../platform/http/types';
import { Router } from '../../platform/http/router';
import type { AppSettingsStore } from '../../platform/settings/app-settings.service';
import { targetLocks } from '../../platform/guards/target-lock';
import {
  driversManaged,
  isLocalSingleUser,
  MANAGED_DRIVERS_ERROR,
  MANAGED_UPDATE_ERROR,
} from '../../platform/runtime/deployment';
import { sendError } from '../../platform/http/respond';
import { redactCredentials, redactServerDetails } from '../../platform/http/redact';
import { requirePermissions } from '../../platform/authorization/rbac.guard';
import { WorkflowSettingsService } from '../workflow';
import { readServiceStatus, type ServiceStatusDeps } from './service-status';
import { readUiServiceStatus } from '../../platform/ui-bundle';
import {
  installDriverPackage,
  knownDriverPackage,
  listDriverInventory,
  removeDriverPackage,
  updateDriverPackage,
  type DriverActionResult,
} from './drivers.service';
import { keySchemeInfo } from '../../platform/crypto/crypto';
import { getMetadataDbConfig, SUPPORTED_ENGINES, type DbEngine } from '../../database/config';
import { resolveFrontendSentryConfig } from '../../platform/logger/sentry';
import { createMetadataStore } from '../../database/stores/registry';
import {
  applyNpmGlobalUpdate,
  canSelfUpdate,
  checkForUpdate,
  clearUpdateCache,
  MANUAL_UPDATE_COMMAND,
  resolveAppVersion,
  scheduleUiRelaunch,
} from '../../internal/updates.service';

/** Before sign-in: liveness, and the config older clients still ask for. */
export function createSystemPublicRoutes(): Router {
  const root = Router();
  // Public liveness check. Includes the version so `foxschema open` can detect
  // a stale pre-upgrade process on this port.
  root.get('/health', (_req: AppRequest, res: FastifyReply) => {
    res.send({ ok: true, version: resolveAppVersion(), apiContract: API_CONTRACT });
  });

  // Kept for clients built before sign-in became mandatory: every install now
  // signs in. First-run setup state is GET /api/auth/setup.
  root.get('/config', (_req: AppRequest, res: FastifyReply) => {
    const sentry = resolveFrontendSentryConfig(process.env, resolveAppVersion());
    res.send({
      localSingleUser: false,
      ...(sentry ? { sentry: { dsn: sentry.dsn, environment: sentry.environment, release: sentry.release } } : {}),
    });
  });

  return root;
}

/** Signed in: updates, app info, the metadata-database probe, activity. */
export function createSystemRoutes(
  _appSettings?: AppSettingsStore,
  serviceStatusDeps: ServiceStatusDeps = defaultServiceStatusDeps()
): Router {
  const router = Router();

  // The Services card on Home: is the workflow engine up, and if not, why.
  router.get('/system/services', async (_req: AppRequest, res: FastifyReply) => {
    res.send(await readServiceStatus(serviceStatusDeps));
  });

  // Home → Drivers: one row per npm package. `?latest=1` asks the registry.
  router.get('/system/drivers', async (req: AppRequest, res: FastifyReply) => {
    const raw = (req.query as { latest?: unknown } | undefined)?.latest;
    const latest = raw === '1' || raw === 'true' || raw === true;
    res.send(await listDriverInventory({ latest }));
  });

  router.post('/system/drivers/install', requirePermissions('admin.drivers'), async (req: AppRequest, res: FastifyReply) => {
    await runDriverAction(req, res, installDriverPackage);
  });
  router.post('/system/drivers/update', requirePermissions('admin.drivers'), async (req: AppRequest, res: FastifyReply) => {
    await runDriverAction(req, res, updateDriverPackage);
  });
  router.post('/system/drivers/remove', requirePermissions('admin.drivers'), async (req: AppRequest, res: FastifyReply) => {
    await runDriverAction(req, res, removeDriverPackage);
  });

  // In-app update check — compares the running version against npm (default).
  router.get('/updates/check', async (_req: AppRequest, res: FastifyReply) => {
    res.send(await checkForUpdate());
  });

  // One-click self-update for local npm CLI installs (`foxschema open`).
  // Runs `npm install -g foxschema@latest`, then relaunches the UI server.
  router.post('/updates/apply', requirePermissions('admin.drivers'), async (_req: AppRequest, res: FastifyReply) => {
    if (driversManaged()) {
      sendError(res, 'forbidden', MANAGED_UPDATE_ERROR);
      return;
    }
    if (!canSelfUpdate()) {
      sendError(
        res,
        'forbidden',
        'Automatic update is only available for local CLI installs. ' +
          `Run in a terminal: ${MANUAL_UPDATE_COMMAND}`,
        { extra: { upgradeCommand: MANUAL_UPDATE_COMMAND } }
      );
      return;
    }
    const result = await applyNpmGlobalUpdate();
    if (!result.ok) {
      res.status(500).send(result);
      return;
    }
    clearUpdateCache();
    res.send(result);
    // Respond first, then exit + relaunch so the client can start polling.
    scheduleUiRelaunch();
  });

  // Non-secret info about where the app's metadata DB lives and how the
  // credential-encryption key is bound — for the "Database & Security" settings
  // section. Strictly read-only. Never exposes the key itself, nor where on the
  // host the database is (a full path names the server's account and folders, a
  // URL its host and user): an admin gets the database's name, others nothing.
  router.get('/app-info', (req: AppRequest, res: FastifyReply) => {
    const isAdmin = (req as AuthedRequest).appRole === 'admin';
    const cfg = getMetadataDbConfig();
    const key = keySchemeInfo();
    res.send({
      version: resolveAppVersion(),
      features: { fileQuery: true },
      db: {
        engine: cfg.engine,
        ...(isAdmin
          ? {
              location: metadataDbName(cfg),
            }
          : {}),
      },
      security: {
        keyScheme: key.scheme,
        emailBound: key.emailBound,
        ...(isAdmin ? { boundEmail: key.boundEmail } : {}),
      },
    });
  });

  // Validate a candidate metadata-DB engine/URL before the user switches to it.
  // Opens a throwaway connection (no migrations, no effect on the live store).
  // Restricted to admins on local/community single-user installs — on multi-user
  // web the metadata DB is ops-managed, and a connection probe would be an SSRF vector.
  router.post('/db/test', requirePermissions('admin.drivers'), async (req: AppRequest, res: FastifyReply) => {
    if (!isLocalSingleUser()) {
      sendError(res, 'forbidden', 'Changing the metadata database is not available on this deployment.');
      return;
    }
    const { engine, url, path } = (req.body ?? {}) as { engine?: string; url?: string; path?: string };
    if (!engine || !SUPPORTED_ENGINES.includes(engine as DbEngine)) {
      sendError(res, 'invalid_input', `Unsupported engine. Supported: ${SUPPORTED_ENGINES.join(', ')}.`);
      return;
    }
    if ((engine === 'postgres' || engine === 'mysql') && !url) {
      sendError(res, 'invalid_input', 'A connection string is required.');
      return;
    }
    let store;
    try {
      store = createMetadataStore({ engine: engine as DbEngine, url, path });
      await store.init();
      res.send({ ok: true });
    } catch (error: unknown) {
      res.send({
        ok: false,
        error: redactCredentials(error instanceof Error ? error.message : 'Connection failed'),
      });
    } finally {
      try {
        await store?.close();
      } catch {
        /* ignore */
      }
    }
  });

  /**
   * What long-running work is in flight, for the UI's activity indicator.
   * Cheap and read-only — safe to poll. Scoped to the caller's current
   * workspace for non-admins so active targets from other workspaces are hidden.
   */
  router.get('/activity', (req: AppRequest, res: FastifyReply) => {
    const authed = req as AuthedRequest;
    const isAdmin = authed.appRole === 'admin';
    const isDemo = isDemoRole(authed.appRole);
    const running = targetLocks.active().filter((t) => {
      if (isAdmin) return true;
      if (t.workspaceId) return Boolean(authed.workspaceId && t.workspaceId === authed.workspaceId);
      return Boolean(authed.userId && t.userId === authed.userId);
    });
    res.send({
      count: running.length,
      tasks: running.map((t) => ({
        operation: t.operation,
        label: isDemo ? redactServerDetails(t.label) : t.label,
        startedAt: t.startedAt,
        // The key names host/database/schema, never a credential. Demo accounts
        // must not see internal connection hosts, database names or schemas.
        target: isDemo ? '' : t.key,
      })),
    });
  });

  return router;
}

/** The file name of a SQLite database, or the database name in a server's URL; '' when there is none to show. */
function metadataDbName(cfg: ReturnType<typeof getMetadataDbConfig>): string {
  if (cfg.engine === 'sqlite') return cfg.path ? (cfg.path.split(/[\\/]/).pop() ?? '') : '(default)';
  try {
    return decodeURIComponent(new URL(cfg.url ?? '').pathname.replace(/^\//, ''));
  } catch {
    return '';
  }
}

function sendDriverAction(res: FastifyReply, result: DriverActionResult): void {
  if (!result.ok) {
    sendError(res, result.code, result.message, { extra: result.extra });
    return;
  }
  res.send({ success: true, hint: result.hint });
}

/** ibm_db clidriver download + native build routinely exceeds the 120s default. */
const DRIVER_NPM_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

async function runDriverAction(
  req: AppRequest,
  res: FastifyReply,
  run: (packageName: string) => Promise<DriverActionResult>
): Promise<void> {
  if (driversManaged()) {
    sendError(res, 'forbidden', MANAGED_DRIVERS_ERROR, { extra: { success: false } });
    return;
  }
  req.raw.setTimeout(DRIVER_NPM_REQUEST_TIMEOUT_MS);
  const pkg = knownDriverPackage((req.body as { packageName?: unknown } | null)?.packageName);
  if (!pkg) {
    sendError(res, 'invalid_input', 'A known driver package name is required.');
    return;
  }
  sendDriverAction(res, await run(pkg));
}

function defaultServiceStatusDeps(): ServiceStatusDeps {
  const settings = new WorkflowSettingsService();
  return {
    probeEngine: () => settings.probeEngineHealth(),
    version: resolveAppVersion,
    uptimeSec: () => process.uptime(),
    ui: () =>
      readUiServiceStatus({
        packagedVersion: resolveAppVersion(),
        packagedDir: process.env.FOX_PACKAGED_STATIC_DIR || process.env.STATIC_DIR,
      }),
  };
}
