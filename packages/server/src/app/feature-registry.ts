/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Every server feature, and the one place they are composed into the API.
 *
 * Installing a feature is adding its module to FEATURES. Nothing registers
 * itself on import, and no feature attaches the session guard or the API
 * rate limit by hand: `composeFeatures` derives them from each mount's
 * `access` and `rateLimited`. Order does not matter: each route is bound
 * with its own guard chain, and Fastify matches routes by path, not by
 * registration order.
 */
import type { FastifyInstance } from 'fastify';
import { ConnectionModule } from '@foxschema/db';
import { Router } from '../platform/http/router';
import type { Middleware } from '../platform/http/types';
import { authGuard, requireRegisteredAccount } from '../platform/identity/auth.guard';
import { AuthModule } from '../platform/identity/auth.service';
import { ConnectionStore } from '../platform/connections/connection-store.service';
import { makeConnectionResolver } from '../platform/connections/resolve';
import { SqlActivityFeed } from '../platform/sql-activity/sql-activity';
import { defaultApiRateLimit } from '../platform/guards/rate-limit';
import { engineTokenGuard } from '../platform/guards/engine-token';
import { getLogger } from '../platform/logger/logger';
import type { FeatureContext, FeatureMount, ServerFeatureModule } from '../platform/feature-module';
import { systemFeature } from '../features/system';
import { authFeature } from '../features/auth';
import { usersFeature } from '../features/users';
import { workflowFeature } from '../features/workflow';
import { connectionsFeature } from '../features/connections';
import { adminFeature } from '../features/admin';
import { workspacesFeature } from '../features/workspaces';
import { backupFeature } from '../features/backup';
import { feedbackFeature } from '../features/feedback';
import { gitFeature } from '../features/git';
import { filesFeature } from '../features/files';
import { compareFeature } from '../features/compare';
import { accessFeature } from '../features/access';
import { schemaFeature } from '../features/schema';
import { dataMigrateFeature } from '../features/data-migrate';
import { migrationFeature } from '../features/migration';
import { sqlEditorFeature } from '../features/sql-editor';
import { historyFeature } from '../features/history';
import { sqlTraceFeature } from '../features/sql-trace';
import { driftFeature } from '../features/drift';
import { assistantFeature } from '../features/assistant';

export const FEATURES: readonly ServerFeatureModule[] = [
  systemFeature,
  authFeature,
  usersFeature,
  workflowFeature,
  connectionsFeature,
  adminFeature,
  workspacesFeature,
  backupFeature,
  feedbackFeature,
  gitFeature,
  filesFeature,
  compareFeature,
  accessFeature,
  schemaFeature,
  dataMigrateFeature,
  migrationFeature,
  sqlEditorFeature,
  historyFeature,
  sqlTraceFeature,
  driftFeature,
  assistantFeature,
];

/** The shared instances features receive: one of each per process. */
export function createFeatureContext(): FeatureContext {
  const connectionModule = new ConnectionModule();
  const connectionStore = new ConnectionStore();
  return {
    auth: new AuthModule(),
    connectionModule,
    connectionStore,
    resolver: makeConnectionResolver(connectionModule, connectionStore),
    sqlActivity: new SqlActivityFeed(),
  };
}

/** Runs each feature's startup housekeeping. A failure is logged and never blocks boot. */
export function bootFeatures(features: readonly ServerFeatureModule[] = FEATURES): void {
  for (const feature of features) {
    try {
      feature.onBoot?.();
    } catch (err: unknown) {
      getLogger().warn({ component: feature.id, err }, 'startup housekeeping skipped');
    }
  }
}

/** Native Fastify plugins features declare. `api/` calls this through the registry. */
export async function registerFeatureFastify(
  app: FastifyInstance,
  context: FeatureContext,
  features: readonly ServerFeatureModule[] = FEATURES,
): Promise<void> {
  for (const feature of features) {
    try {
      await feature.registerFastify?.(app, context);
    } catch (err: unknown) {
      getLogger().warn({ component: feature.id, err }, 'Fastify plugin skipped');
    }
  }
}

/** The route tree for `features`, with each mount's guards applied. */
export function composeFeatures(features: readonly ServerFeatureModule[], context: FeatureContext): Router {
  const seen = new Set<string>();
  for (const feature of features) {
    if (seen.has(feature.id)) throw new Error(`Feature "${feature.id}" is registered twice.`);
    seen.add(feature.id);
  }

  const session = authGuard(context.auth);
  const registeredOnly = requireRegisteredAccount();
  // One limiter for the whole group: a caller's budget is shared across features.
  const apiLimit = defaultApiRateLimit();
  // Every internal route returns what only the engine may have (decrypted
  // connection options among them), so the token belongs to the mount.
  const engineToken = engineTokenGuard();

  const guardsFor = (mount: FeatureMount): Middleware[] => {
    if (mount.access === 'public' || mount.access === 'internal') {
      if (mount.rateLimited) throw new Error(`${mount.prefix}: the API rate limit counts per signed-in caller; public mounts set their own limits.`);
      return mount.access === 'internal' ? [engineToken] : [];
    }
    const guards: Middleware[] = [session];
    if (mount.access === 'registered') guards.push(registeredOnly);
    if (mount.rateLimited) guards.push(apiLimit);
    return guards;
  };

  const root = Router();
  for (const mount of features.flatMap((feature) => feature.mounts)) {
    root.use(mount.prefix, ...guardsFor(mount), mount.routes(context));
  }
  return root;
}
