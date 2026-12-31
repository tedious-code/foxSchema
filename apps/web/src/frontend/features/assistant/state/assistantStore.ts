/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Whether the assistant is on, and the panel's open state. The toolbars open
 * the panel, and so does an "Ask AI" button beside what a screen shows.
 */
import { create } from 'zustand';
import type { AssistantStatus } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { fetchAssistantStatus } from '../api/assistantApi';

/** What a screen puts in the panel. The person sees it there first, and sends it or not. */
export interface Question {
  connectionId: string;
  /** Only when it is not the connection's own. */
  schema?: string;
  text?: string;
  sql?: string;
  error?: string;
  /** What the screen shows, such as a health report. */
  report?: string;
}

type OpenWorkflow = (document: Record<string, unknown>, connections: ReadonlyArray<{ id: string; name: string }>) => Promise<void>;

const OFF: AssistantStatus = { enabled: false, connectionIds: [], models: [], defaultModel: '' };

export type AiSetupModalTab = 'providers' | 'permissions';

interface AssistantState {
  status: AssistantStatus;
  open: boolean;
  /** Opens the AI setup / settings modal when Ask AI is clicked before AI is configured or to manage permissions. */
  setupModalOpen: boolean;
  setupModalTab: AiSetupModalTab;
  /** What an "Ask AI" button was clicked on, until the panel takes it. */
  asked: Question | null;
  /** Shows a drafted workflow in the designer. The shell sets it: this feature does not know that one. */
  openWorkflow: OpenWorkflow | null;
  load: () => Promise<void>;
  toggle: () => void;
  close: () => void;
  openSetupModal: (tab?: AiSetupModalTab) => void;
  closeSetupModal: () => void;
  ask: (question: Question) => void;
  /** The panel has put the question in its box. */
  taken: () => void;
}

export const useAssistant = create<AssistantState>((set) => ({
  status: OFF,
  open: false,
  setupModalOpen: false,
  setupModalTab: 'providers',
  asked: null,
  openWorkflow: null,
  load: async () => {
    const { can } = useAuthStore.getState();
    // The server asks for the same. The Demo role (no `app.write`) may not spend the owner's key.
    if (!can('editor.run') || !can('schema.browse') || !can('app.write')) return set({ status: OFF, open: false });
    // Not worth a message: without an answer the button opens the setup modal.
    const status = await fetchAssistantStatus().catch(() => OFF);
    set(status.enabled ? { status } : { status, open: false });
  },
  toggle: () =>
    set((s) =>
      s.status.enabled
        ? { open: !s.open, asked: null }
        : { setupModalOpen: true, setupModalTab: 'providers', open: false, asked: null }
    ),
  close: () => set({ open: false, asked: null }),
  openSetupModal: (tab = 'providers') => set({ setupModalOpen: true, setupModalTab: tab }),
  closeSetupModal: () => set({ setupModalOpen: false }),
  ask: (asked) => set({ open: true, asked }),
  taken: () => set({ asked: null }),
}));
