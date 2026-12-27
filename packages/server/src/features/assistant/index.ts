/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant feature: Claude writes, explains and fixes SQL in the editor.
 * Off until an admin adds a key, turns it on and allows a connection.
 */
import type { ServerFeatureModule } from '../../platform/feature-module';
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
        return createAssistantRoutes(new AssistantService({ settings, resolver: ctx.resolver }), settings);
      },
    },
  ],
};
