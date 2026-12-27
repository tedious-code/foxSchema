/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The AI chat beside every screen but the SQL editor, which has its own with
 * the SQL of its tab. It is the same chat: going from one to the other keeps it.
 */
import React from 'react';
import { loadAssistantPanel, useAssistant } from '@/features/assistant';
import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from '@/features/sql-editor/state';
import { toast } from '@/platform/toastStore';
import { useUiStore } from '@/platform/uiStore';
import { getSessionPassword } from '@/shared/lib/sessionPasswords';
import { writeClipboard } from '@/shared/utils/clipboard';

const AssistantPanel = React.lazy(loadAssistantPanel);

export const AssistantDrawer: React.FC = () => {
  const connections = useSyncStore((s) => s.connections);
  const allowed = useAssistant((s) => s.status.connectionIds);
  const choices = connections.filter((c) => allowed.includes(c.id));
  return (
    <AssistantPanel
      connection={choices.length === 1 ? choices[0]! : null}
      choices={choices}
      connectionName={(id) => connections.find((c) => c.id === id)?.name ?? 'this connection'}
      passwordFor={(id) => getSessionPassword(id) || useSqlEditorStore.getState().sessionPasswords[id] || undefined}
      onNewTab={(sql, connectionId) => {
        useSqlEditorStore.getState().openSqlInNewTab(sql, { connectionId });
        useUiStore.getState().setActiveView('sqlEditor');
      }}
      onCopy={(text) => {
        void writeClipboard(text).then((ok) =>
          toast({ tone: ok ? 'success' : 'warning', title: ok ? 'Copied SQL' : 'Copy failed', durationMs: 2_000 })
        );
      }}
    />
  );
};
