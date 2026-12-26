/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 * The workflow feature: engine settings, connection grants, and the sandboxed engine host.
 */
import type { ServerFeatureModule } from '../../platform/feature-module';
import { getLogger } from '../../platform/logger/logger';
import { createWorkflowAppRoutes, createWorkflowRoutes } from './workflow.routes';
import {
  resolveWorkflowEncryptionKey,
  startProductionWorkflowEngine,
  stopProductionWorkflowEngine,
} from './runtime/engine-host';
import { registerWorkflowEngine } from './runtime/register-engine';

export const workflowFeature: ServerFeatureModule = {
  id: 'workflow',
  mounts: [
    { prefix: '/api/workflow', access: 'public', routes: () => createWorkflowAppRoutes() },
    { prefix: '/api/workflow', access: 'user', routes: () => createWorkflowRoutes() },
  ],
  async registerFastify(app, context) {
    if (!resolveWorkflowEncryptionKey().trim()) {
      getLogger().warn(
        { component: 'workflow' },
        'FOXFLOW_ENCRYPTION_KEY is not set; the sandboxed workflow engine is not started',
      );
      return;
    }
    try {
      const { backend, ctx, settings, grants } = await startProductionWorkflowEngine(context);
      await registerWorkflowEngine(app, {
        backend,
        ...(ctx ? { ctx } : {}),
        featureContext: context,
        settings,
        grants,
        startLifecycle: true,
      });
    } catch (err: unknown) {
      getLogger().warn(
        { component: 'workflow', err },
        'sandboxed workflow engine is not started',
      );
      await stopProductionWorkflowEngine().catch(() => undefined);
    }
  },
};

/** For the system feature's service status: the engine's state and health. */
export { WorkflowSettingsService } from './workflow-settings.service';
