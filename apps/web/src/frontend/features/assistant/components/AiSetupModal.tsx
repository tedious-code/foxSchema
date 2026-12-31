/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Opened when a user clicks Ask AI before an AI provider is configured.
 * Admins get the full AI settings panel right inside the modal so they can add
 * an API key (or local Ollama URL) and turn Ask AI on without hunting through
 * menus; non-admins see a friendly message plus provider setup info.
 */
import React, { useEffect, useId } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useAuthStore } from '@/platform/authStore';
import { useAssistant } from '../state/assistantStore';
import { AiKeyGuide } from './AiKeyGuide';
import { AssistantSettingsPanel } from './AssistantSettingsPanel';

export const AiSetupModal: React.FC = () => {
  const open = useAssistant((s) => s.setupModalOpen);
  const tab = useAssistant((s) => s.setupModalTab);
  const close = useAssistant((s) => s.closeSetupModal);
  const canManage = useAuthStore((s) => s.can('admin.users'));
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  if (!open) return null;

  return (
    <div
      data-testid="ai-setup-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="ai-setup-modal"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-violet-400" />
            <h2 id={titleId} className="text-sm font-bold text-slate-100">
              {tab === 'permissions' ? 'AI Connection Permissions' : 'Set up Ask AI'}
            </h2>
          </div>
          <button
            type="button"
            data-testid="ai-setup-modal-close"
            aria-label="Close"
            onClick={close}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {canManage ? (
            <AssistantSettingsPanel initialPart={tab} />
          ) : (
            <>
              <div
                data-testid="ai-setup-non-admin-notice"
                className="rounded-lg border border-slate-800 bg-slate-950/60 px-3.5 py-3 text-xs text-slate-300 space-y-1.5"
              >
                <p className="font-semibold text-slate-100">Ask AI is not configured yet</p>
                <p className="text-slate-400 leading-relaxed">
                  Ask your workspace administrator to open <b className="text-slate-200">Profile → App users &amp; roles → AI</b>{' '}
                  and add an API key or connect a local Ollama / LM Studio server.
                </p>
              </div>
              <AiKeyGuide />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
