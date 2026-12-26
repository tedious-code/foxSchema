/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The link in an alert email: `#drift=<workspace>.<alert>`.
 *
 * It is moved from the address bar to this tab's storage at once, because
 * opening it may first need a sign-in, or a switch to the workspace the alert
 * belongs to, which reloads the page.
 *
 * Imported by the first screen: keep it small.
 */
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { apiSelectWorkspace } from '@/features/workspaces';
import { toast } from '@/platform/toastStore';
import { useUiStore } from '@/platform/uiStore';
import { activeEditorWorkspaceId, prepareWorkspaceSwitch } from '@/shared/lib/editorWorkspaceStorage';
import { reloadPage } from '@/shared/lib/reloadPage';

const KEY = 'fox.drift.link';
const LINK = /^#drift=([^.&]+)\.([^.&]+)$/;

interface PendingLink {
  workspaceId: string;
  alertId: string;
  /** A switch was already made for it; never make a second. */
  switched?: boolean;
}

/** The alert a link asked for. The drift view opens it and sets it back to null. */
export const useLinkedAlert = create<{ alertId: string | null; open: (alertId: string | null) => void }>((set) => ({
  alertId: null,
  open: (alertId) => set({ alertId }),
}));

function captureLink(): void {
  const match = LINK.exec(window.location.hash);
  if (!match) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  try {
    const link: PendingLink = { workspaceId: decodeURIComponent(match[1]!), alertId: decodeURIComponent(match[2]!) };
    sessionStorage.setItem(KEY, JSON.stringify(link));
  } catch {
    /* a malformed link, or no storage: Fox opens as usual */
  }
}

function pendingLink(): PendingLink | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as PendingLink | null;
  } catch {
    return null;
  }
}

async function followLink(reload: () => void): Promise<void> {
  const link = pendingLink();
  if (!link) return;
  const current = activeEditorWorkspaceId();
  if (current === link.workspaceId) {
    sessionStorage.removeItem(KEY);
    useLinkedAlert.getState().open(link.alertId);
    useUiStore.getState().setActiveView('drift');
    return;
  }
  sessionStorage.removeItem(KEY);
  const refused = () =>
    toast({
      tone: 'warning',
      title: 'This alert could not be opened',
      body: 'It belongs to a workspace this account is not in.',
    });
  if (link.switched) {
    refused();
    return;
  }
  const undo = prepareWorkspaceSwitch(current, link.workspaceId);
  try {
    await apiSelectWorkspace(link.workspaceId);
  } catch {
    undo();
    refused();
    return;
  }
  sessionStorage.setItem(KEY, JSON.stringify({ ...link, switched: true }));
  reload();
}

/** Follow an alert link once the account is signed in and ready. */
export function useDriftLink(ready: boolean, reload: () => void = reloadPage): void {
  // Once the page is on its way out, the link is the next page's to open.
  const leaving = useRef(false);
  useEffect(() => {
    const follow = () => {
      captureLink();
      if (!ready || leaving.current) return;
      void followLink(() => {
        leaving.current = true;
        reload();
      });
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [ready, reload]);
}
