/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The drift feature: scheduled checks of a saved connection against a
 * baseline, and alerts when its schema changed.
 *
 * Its own feature rather than a workflow template: workflows belong to the
 * whole install and keep nothing between runs, and a monitor belongs to a
 * workspace, remembers what it reported, and must show when it cannot run.
 */
import type { FeatureContext, ServerFeatureModule } from '../../platform/feature-module';
import { captureLiveSchemaFor, LokeeWeaveStore } from '../history';
import { SmtpDriftMailer } from './drift-mail';
import { DriftReader } from './drift-reader.service';
import { DriftScheduler } from './drift-scheduler.service';
import { DriftStore } from './drift-store.service';
import { createDriftRoutes } from './drift.routes';
import { DriftService } from './drift.service';

function build(ctx: FeatureContext): { store: DriftStore; service: DriftService } {
  const lokee = new LokeeWeaveStore();
  const store = new DriftStore();
  const service = new DriftService({
    store,
    reader: new DriftReader({ resolver: ctx.resolver, lokee, capture: captureLiveSchemaFor(ctx, lokee) }),
    mailer: new SmtpDriftMailer(),
    connections: ctx.connectionStore,
  });
  return { store, service };
}

export const driftFeature: ServerFeatureModule = {
  id: 'drift',
  mounts: [{ prefix: '/api/drift', access: 'user', rateLimited: true, routes: (ctx) => createDriftRoutes(build(ctx).service) }],
  registerFastify(app, ctx) {
    const { store, service } = build(ctx);
    const scheduler = new DriftScheduler(store, service);
    // Listening, not ready: a test that only injects requests runs no checks.
    app.addHook('onListen', async () => scheduler.start());
    app.addHook('onClose', async () => scheduler.stop());
  },
};
