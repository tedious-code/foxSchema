/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Calls to /api/assistant. No business rules here.
 */
import { api } from '@/shared/api/client';
import type {
  AssistantActivity,
  AssistantDecision,
  AssistantMessage,
  AssistantProviderInput,
  AssistantReply,
  AssistantSessionConnectionInput,
  AssistantSessionConnectionSummary,
  AssistantSettings,
  AssistantSettingsInput,
  AssistantStatus,
  AssistantTest,
  AssistantUsage,
} from '@foxschema/shared';

export const fetchAssistantStatus = (): Promise<AssistantStatus> => api.get<AssistantStatus>('/assistant');
/** Sent again with the same key, a message is answered from memory, not asked twice. */
const once = (key: string) => ({ 'Idempotency-Key': key });
export const sendToAssistant = (message: AssistantMessage, key: string, signal?: AbortSignal): Promise<AssistantReply> =>
  api.post<AssistantReply>('/assistant/chat', message, { signal, headers: once(key) });
export const answerAssistant = (decision: AssistantDecision, key: string, signal?: AbortSignal): Promise<AssistantReply> =>
  api.post<AssistantReply>('/assistant/chat/decide', decision, { signal, headers: once(key) });

export const fetchAssistantSettings = (): Promise<AssistantSettings> => api.get<AssistantSettings>('/assistant/settings');
export const saveAssistantSettings = (input: AssistantSettingsInput): Promise<AssistantSettings> =>
  api.put<AssistantSettings>('/assistant/settings', input);
export const findAssistantModels = async (target: Pick<AssistantProviderInput, 'baseUrl' | 'apiKey'>): Promise<string[]> =>
  (await api.post<{ models: string[] }>('/assistant/settings/providers/models', target)).models;
export const addAssistantProvider = (input: AssistantProviderInput): Promise<AssistantSettings> =>
  api.post<AssistantSettings>('/assistant/settings/providers', input);
export const removeAssistantProvider = (id: string): Promise<AssistantSettings> =>
  api.delete<AssistantSettings>(`/assistant/settings/providers/${encodeURIComponent(id)}`);
/** Free: no question is asked. Without an id it tests Claude's key. */
export const testAssistantProvider = (id?: string): Promise<AssistantTest> => api.post<AssistantTest>('/assistant/settings/test', id ? { id } : {});
export const fetchAssistantUsage = (days: number): Promise<AssistantUsage> => api.get<AssistantUsage>(`/assistant/usage?days=${days}`);
export const fetchAssistantActivity = async (): Promise<AssistantActivity[]> =>
  (await api.get<{ activity: AssistantActivity[] }>('/assistant/activity')).activity;

export const createSessionConnection = async (
  input: AssistantSessionConnectionInput
): Promise<AssistantSessionConnectionSummary> =>
  (await api.post<{ connection: AssistantSessionConnectionSummary }>('/assistant/session-connections', input)).connection;

export const deleteSessionConnection = async (id: string): Promise<void> => {
  await api.delete<{ ok: true }>(`/assistant/session-connections/${encodeURIComponent(id)}`);
};
