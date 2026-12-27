/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Calls to /api/assistant. No business rules here.
 */
import { api } from '@/shared/api/client';
import type {
  AssistantAnswer,
  AssistantAsk,
  AssistantSettings,
  AssistantSettingsInput,
  AssistantStatus,
} from '@foxschema/shared';

export const fetchAssistantStatus = (): Promise<AssistantStatus> => api.get<AssistantStatus>('/assistant');
export const askAssistant = (ask: AssistantAsk, signal?: AbortSignal): Promise<AssistantAnswer> =>
  api.post<AssistantAnswer>('/assistant/ask', ask, { signal });

export const fetchAssistantSettings = (): Promise<AssistantSettings> => api.get<AssistantSettings>('/assistant/settings');
export const saveAssistantSettings = (input: AssistantSettingsInput): Promise<AssistantSettings> =>
  api.put<AssistantSettings>('/assistant/settings', input);
export const testAssistantKey = (): Promise<unknown> => api.post('/assistant/settings/test', {});
