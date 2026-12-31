/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant's public surface. The panel and the settings screen load on
 * demand; the store and the small button are all the other screens pay for.
 */
export { useAssistant, type Question } from './state/assistantStore';
export { AskAiButton } from './components/AskAiButton';
export const loadAssistantPanel = () =>
  import('./components/AssistantPanel').then((m) => ({ default: m.AssistantPanel }));
export const loadAssistantSettings = () =>
  import('./components/AssistantSettingsPanel').then((m) => ({ default: m.AssistantSettingsPanel }));
export const loadAiSetupModal = () =>
  import('./components/AiSetupModal').then((m) => ({ default: m.AiSetupModal }));
