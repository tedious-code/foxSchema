/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant's public surface. The panel and the settings screen load on
 * demand; the store and the small button are all the editor pays for.
 */
export { useAssistant } from './state/assistantStore';
export { FixWithAiButton } from './components/FixWithAiButton';
export const loadAssistantPanel = () =>
  import('./components/AssistantPanel').then((m) => ({ default: m.AssistantPanel }));
export const loadAssistantSettings = () =>
  import('./components/AssistantSettingsPanel').then((m) => ({ default: m.AssistantSettingsPanel }));
