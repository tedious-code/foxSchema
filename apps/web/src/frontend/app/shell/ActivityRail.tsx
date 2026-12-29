/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Left activity rail. Its main buttons come from the view registry
 * (`app/features/featureRegistry.ts`), whose labels and RBAC come from
 * COMMUNITY_NAV in `@foxschema/shared`, so the shell and the permission
 * catalog stay aligned. The workspace button under the mark is the one
 * workspace this account is acting in. Credentials, Applies, and the account
 * menu live here so the Compare toolbar keeps horizontal room.
 */
import React, { lazy, useState } from 'react';
import { History, KeyRound, Settings } from 'lucide-react';
import { useAuthStore } from '@/platform/authStore';
import { useUiStore } from '@/platform/uiStore';
import { prefetchView, railItems } from '@/app/features/featureRegistry';
import { MountWhenOpened } from '@/shared/components/MountWhenOpened';
import { FoxLogo } from '@/shared/components/FoxLogo';
import { ProfileMenu } from './ProfileMenu';
import { WorkspaceRailButton } from '@/features/workspaces';
import { loadCredentialManager } from '@/features/connections';
import { loadMigrationHistory } from '@/features/migrations';

// Opened from the rail on a click: loaded on the first open.
const CredentialManager = lazy(loadCredentialManager);
const MigrationHistory = lazy(loadMigrationHistory);

/** One rail button. Closer together in a short window, where all of them have to fit. */
const RAIL_BUTTON =
  'flex w-[60px] shrink-0 flex-col items-center gap-1 rounded-lg px-1 py-1.5 text-[10px] font-semibold tracking-tight transition cursor-pointer [@media(max-height:740px)]:gap-0 [@media(max-height:740px)]:py-0.5';

export function ActivityRail(): React.ReactElement | null {
  const activeView = useUiStore((s) => s.activeView);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const can = useAuthStore((s) => s.can);
  const [showCredentials, setShowCredentials] = useState(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).has('gcp_oauth')
  );
  const [showApplies, setShowApplies] = useState(false);

  // Subscribed so the rail re-renders when permissions change: `can` itself is
  // a stable function. railItems is a few lookups; no memo needed.
  useAuthStore((s) => s.user?.permissions);
  const visible = railItems(can);

  return (
    <>
      <nav
        data-testid="workspace-switcher"
        aria-label="Main"
        className="flex w-[68px] shrink-0 flex-col items-center gap-1 border-r border-slate-800 bg-slate-900/90 py-2.5 [@media(max-height:740px)]:py-1"
      >
        <button
          type="button"
          data-testid="home-open-btn"
          title="Home"
          aria-label="Home"
          aria-current={activeView === 'home' ? 'page' : undefined}
          onClick={() => setActiveView('home')}
          className={`mb-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition cursor-pointer ${
            activeView === 'home'
              ? 'bg-slate-800 ring-1 ring-cyan-500/40 shadow-sm'
              : 'hover:bg-slate-800/60'
          }`}
        >
          <FoxLogo size={28} />
        </button>
        <WorkspaceRailButton />
        {/* Scrolls when even that is too tall, so Settings below always stays on screen. */}
        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none]">
        {visible.map((item) => {
          const on = activeView === item.view;
          return (
            <button
              key={item.view}
              type="button"
              data-testid={item.testId}
              title={item.label}
              aria-current={on ? 'page' : undefined}
              onClick={() => setActiveView(item.view)}
              onPointerEnter={() => prefetchView(item.view)}
              onFocus={() => prefetchView(item.view)}
              className={`relative ${RAIL_BUTTON} ${
                on
                  ? 'bg-slate-800/90 text-slate-100 shadow-sm'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100'
              }`}
            >
              {on && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full accent-grad"
                />
              )}
              <item.icon className="h-4 w-4 shrink-0" />
              <span className="max-w-full truncate">{item.label}</span>
            </button>
          );
        })}
        </div>

        <div className="flex w-full shrink-0 flex-col items-center gap-1 border-t border-slate-800/80 pt-2">
          <button
            type="button"
            data-testid="credentials-btn"
            title="Saved connections & credentials"
            aria-label="Saved connections"
            onClick={() => setShowCredentials(true)}
            className={`${RAIL_BUTTON} text-cyan-400 hover:bg-slate-800/60 hover:text-cyan-300`}
          >
            <KeyRound className="h-4 w-4 shrink-0" />
            <span>Connect</span>
          </button>
          <button
            type="button"
            data-testid="history-btn"
            title="Migration apply history"
            aria-label="History"
            onClick={() => setShowApplies(true)}
            className={`${RAIL_BUTTON} text-slate-400 hover:bg-slate-800/60 hover:text-slate-100`}
          >
            <History className="h-4 w-4 shrink-0" />
            <span>History</span>
          </button>
          <div className="mt-1 flex w-[60px] justify-center">
            <ProfileMenu />
          </div>
          <button
            type="button"
            data-testid="view-settings-btn"
            title="Preferences & appearance"
            aria-label="Settings"
            aria-current={activeView === 'settings' ? 'page' : undefined}
            onClick={() => setActiveView('settings')}
            onPointerEnter={() => prefetchView('settings')}
            onFocus={() => prefetchView('settings')}
            className={`relative ${RAIL_BUTTON} ${
              activeView === 'settings'
                ? 'bg-slate-800/90 text-slate-100 shadow-sm'
                : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100'
            }`}
          >
            {activeView === 'settings' && (
              <span
                aria-hidden="true"
                className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full accent-grad"
              />
            )}
            <Settings className="h-4 w-4 shrink-0" />
            <span>Settings</span>
          </button>
        </div>
      </nav>

      <MountWhenOpened open={showCredentials}>
        <CredentialManager open={showCredentials} onClose={() => setShowCredentials(false)} />
      </MountWhenOpened>
      <MountWhenOpened open={showApplies}>
        <MigrationHistory open={showApplies} onClose={() => setShowApplies(false)} />
      </MountWhenOpened>
    </>
  );
}
