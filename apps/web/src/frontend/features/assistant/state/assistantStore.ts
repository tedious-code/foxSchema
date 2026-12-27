/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Whether the assistant is on, and the panel's open state. The editor's toolbar
 * and the "Fix with AI" button under a failed statement both open the panel.
 */
import { create } from 'zustand';
import type { AssistantStatus } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { fetchAssistantStatus } from '../api/assistantApi';

/** A statement that failed, as the results show it. */
export interface FailedStatement {
  connectionId: string;
  sql: string;
  error: string;
}

const OFF: AssistantStatus = { enabled: false, connectionIds: [], models: [], modes: { fast: '', save: '', deep: '', standard: '' } };

interface AssistantState {
  status: AssistantStatus;
  open: boolean;
  /** What "Fix with AI" was clicked on, until the panel takes it. */
  failed: FailedStatement | null;
  load: () => Promise<void>;
  toggle: () => void;
  close: () => void;
  fix: (failed: FailedStatement) => void;
  /** The panel has put the failed statement in its box. */
  taken: () => void;
}

export const useAssistant = create<AssistantState>((set) => ({
  status: OFF,
  open: false,
  failed: null,
  load: async () => {
    const { can } = useAuthStore.getState();
    // The server asks for the same. The Demo role (no `app.write`) may not spend the owner's key.
    if (!can('editor.run') || !can('schema.browse') || !can('app.write')) return set({ status: OFF, open: false });
    // Not worth a message: without an answer the button stays away.
    const status = await fetchAssistantStatus().catch(() => OFF);
    set(status.enabled ? { status } : { status, open: false });
  },
  toggle: () => set((s) => ({ open: !s.open, failed: null })),
  close: () => set({ open: false, failed: null }),
  fix: (failed) => set({ open: true, failed }),
  taken: () => set({ failed: null }),
}));
