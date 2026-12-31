/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant feature: a chat with an AI beside Fox's screens, and the
 * question a workflow step may ask.
 * Off until an admin adds a key, turns it on and allows a connection.
 */
import type { FeatureContext, ServerFeatureModule } from '../../platform/feature-module';
import { AssistantActivityStore } from './assistant-activity.store';
import { AssistantGuards } from './assistant-guards';
import { AssistantSettingsStore } from './assistant-settings.service';
import { createAssistantRoutes } from './assistant.routes';
import { AssistantService } from './assistant.service';
import { SessionConnectionStore } from './session-connections';

interface Assistant {
  settings: AssistantSettingsStore;
  activity: AssistantActivityStore;
  service: AssistantService;
  guards: AssistantGuards;
  sessionConnections: SessionConnectionStore;
}
const made = new WeakMap<FeatureContext, Assistant>();

/** One for the whole server: chats and workflows share the limits, and the pause while an AI is down. */
export function assistantFor(ctx: FeatureContext): Assistant {
  const known = made.get(ctx);
  if (known) return known;
  const settings = new AssistantSettingsStore(ctx.connectionStore);
  const activity = new AssistantActivityStore();
  const guards = new AssistantGuards({ settings, activity });
  const sessionConnections = new SessionConnectionStore({
    testConnection: (dialect, option) => ctx.connectionModule.testConnection(dialect, option),
  });
  const service = new AssistantService({
    settings,
    activity,
    guards,
    connections: ctx.connectionStore,
    resolver: ctx.resolver,
    sessionConnections,
  });
  const assistant = { settings, activity, service, guards, sessionConnections };
  made.set(ctx, assistant);
  return assistant;
}

export type { AssistantService } from './assistant.service';

export const assistantFeature: ServerFeatureModule = {
  id: 'assistant',
  mounts: [
    {
      prefix: '/api/assistant',
      access: 'user',
      rateLimited: true,
      routes: (ctx) => {
        const { service, settings, activity, guards, sessionConnections } = assistantFor(ctx);
        return createAssistantRoutes(service, settings, activity, guards, sessionConnections);
      },
    },
  ],
};
