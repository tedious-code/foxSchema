/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant feature: a chat with Claude next to the SQL editor.
 * Off until an admin adds a key, turns it on and allows a connection.
 */
import type { ServerFeatureModule } from '../../platform/feature-module';
import { AssistantActivityStore } from './assistant-activity.store';
import { AssistantGuards } from './assistant-guards';
import { AssistantSettingsStore } from './assistant-settings.service';
import { createAssistantRoutes } from './assistant.routes';
import { AssistantService } from './assistant.service';

export const assistantFeature: ServerFeatureModule = {
  id: 'assistant',
  mounts: [
    {
      prefix: '/api/assistant',
      access: 'user',
      rateLimited: true,
      routes: (ctx) => {
        const settings = new AssistantSettingsStore(ctx.connectionStore);
        const activity = new AssistantActivityStore();
        const service = new AssistantService({
          settings,
          activity,
          guards: new AssistantGuards({ settings, activity }),
          connections: ctx.connectionStore,
          resolver: ctx.resolver,
        });
        return createAssistantRoutes(service, settings, activity);
      },
    },
  ],
};
