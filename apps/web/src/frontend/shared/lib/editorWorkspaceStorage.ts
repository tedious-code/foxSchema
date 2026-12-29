/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The SQL editor's saved tabs, scripts, and variables belong to one person in
 * one workspace.
 *
 * They live in this browser, not on the server. One localStorage blob used to
 * follow the account across every workspace, so a switch reloaded the page and
 * brought the other workspace's queries back. Then it was keyed by workspace
 * only, so on a shared browser the next person to sign in read the previous
 * one's SQL. The blob is now keyed by workspace id and account id. Copies from
 * before each split say nothing about whose they are: they go to whichever
 * workspace, and then whichever account, is open the first time this runs.
 */
import type { PersistStorage, StorageValue } from 'zustand/middleware';
import { deferredLocalStorage, flushDeferredStorage } from '@/shared/lib/deferredLocalStorage';
import { combineForSave, onTabsLost, readForWindow } from '@/shared/lib/editorWindows';

/** Zustand persist name. A workspace suffix is added once one is active. */
export const SQL_EDITOR_PERSIST_KEY = 'foxschema-sql-editor';

const ACTIVE_WORKSPACE_KEY = 'foxschema-active-workspace';
const ACTIVE_USER_KEY = 'foxschema-active-user';

/** Kept per account, in every workspace. */
export const COMPARE_PAIRS_KEY = 'foxschema-saved-compare-pairs';

/**
 * The key this page's editor was read from. Another tab can sign someone else
 * in and move the stored pointers; what this page still holds is not theirs,
 * so it keeps saving where it came from.
 */
let pageKey: string | null = null;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode or a full disk: the editor keeps working for this page */
  }
}

function remove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* nothing stored */
  }
}

/** The workspace whose editor blob the next read and write should use. */
export function activeEditorWorkspaceId(): string {
  return read(ACTIVE_WORKSPACE_KEY)?.trim() ?? '';
}

/** The account whose saved work the next read and write should use. */
function activeUserId(): string {
  return read(ACTIVE_USER_KEY)?.trim() ?? '';
}

/** `base` for the signed-in account, or the original key before one is known. */
export function userStorageKey(base: string): string {
  const user = activeUserId();
  return user ? `${base}:${user}` : base;
}

/**
 * The editor store's persist storage.
 *
 * Zustand still calls this with the stable name. Reads use the active
 * workspace and account's key, and writes go back to the key that was read, so
 * the saved shape does not change. Each open window reads and writes only its
 * own query tabs (`editorWindows.ts`).
 */
export function workspaceEditorStorage<S>(): PersistStorage<S> {
  const inner = deferredLocalStorage<S>(undefined, combineForSave);
  /** What this page's editor holds, to save again if another window's write lost it. */
  let latest: StorageValue<S> | null = null;
  if (typeof window !== 'undefined') {
    onTabsLost(
      () => pageKey,
      () => latest?.state,
      () => pageKey && latest && inner.setItem(pageKey, latest)
    );
  }
  return {
    getItem: () => {
      const key = (pageKey = editorStorageKey());
      return (latest = readForWindow(key, () => inner.getItem(key) as StorageValue<S> | null));
    },
    setItem: (_name, value) => inner.setItem((pageKey ??= editorStorageKey()), (latest = value)),
    removeItem: () => inner.removeItem((pageKey ??= editorStorageKey())),
  };
}

/** Persist key for the workspace and account in force, or the original unscoped key. */
export function editorStorageKey(): string {
  const id = activeEditorWorkspaceId();
  return id ? userStorageKey(`${SQL_EDITOR_PERSIST_KEY}:${id}`) : SQL_EDITOR_PERSIST_KEY;
}

/** Move a saved value to its new key, unless something is already there. */
function moveSaved(from: string, to: string): void {
  const value = read(from);
  if (value === null || read(to) !== null) return;
  write(to, value);
  // Only once it is safely copied: a full disk must not lose the scripts.
  if (read(to) === value) remove(from);
}

/**
 * The first account to open this browser after the split owns what is saved
 * in it: all of it, in every workspace, so that nothing is left for the next
 * account to pick up.
 */
function claimForUser(userId: string): void {
  flushDeferredStorage();
  const prefix = `${SQL_EDITOR_PERSIST_KEY}:`;
  let keys: string[] = [];
  try {
    keys = Object.keys(localStorage);
  } catch {
    /* storage off: nothing saved */
  }
  for (const key of keys) {
    // `<base>:<workspace>` has no account yet; `<base>:<workspace>:<account>` does.
    if (key.startsWith(prefix) && !key.slice(prefix.length).includes(':')) moveSaved(key, `${key}:${userId}`);
  }
  moveSaved(COMPARE_PAIRS_KEY, `${COMPARE_PAIRS_KEY}:${userId}`);
  write(ACTIVE_USER_KEY, userId);
  pageKey = null;
}

/**
 * The open workspace owns the unscoped blob, once.
 *
 * Called when the rail learns which workspace the server has selected. Later
 * calls do nothing, so a second workspace never receives the first one's scripts.
 */
export function claimEditorWorkspace(workspaceId: string): void {
  const id = workspaceId.trim();
  if (!id || activeEditorWorkspaceId()) return;
  flushDeferredStorage();
  const scoped = userStorageKey(`${SQL_EDITOR_PERSIST_KEY}:${id}`);
  if (!read(scoped)) {
    const legacy = read(SQL_EDITOR_PERSIST_KEY);
    if (legacy) write(scoped, legacy);
  }
  // Whoever claims it takes it: it must not wait here for the next account.
  if (read(scoped)) remove(SQL_EDITOR_PERSIST_KEY);
  write(ACTIVE_WORKSPACE_KEY, id);
  pageKey = null;
}

/**
 * Keep the editor on the workspace the server opened, which is not always the
 * one this browser last used: a switch in another browser or tab, being taken
 * out of a workspace, or another account signing in here all move the server
 * without moving the pointer. The editor hydrated from the pointer, so on a
 * mismatch it was showing — and saving into — another workspace's scripts.
 *
 * `'claimed'`: first run, the original blob now belongs to `workspaceId` and
 * is what the editor already holds. `'moved'`: the pointer now names
 * `workspaceId`; the caller reloads, so the editor hydrates from it rather
 * than writing what it holds into the wrong workspace. `'same'`: nothing to do.
 *
 * The same goes for `userId`, the account that is signed in.
 */
export function followServerWorkspace(workspaceId: string, userId = ''): 'same' | 'claimed' | 'moved' {
  const user = followSignedInUser(userId);
  const workspace = followWorkspace(workspaceId.trim());
  if (user === 'moved' || workspace === 'moved') return 'moved';
  return user === 'claimed' || workspace === 'claimed' ? 'claimed' : 'same';
}

/**
 * Keep saved work with the account that is signed in. `'moved'`: another
 * account was here before, and this page may still hold its tabs, results and
 * typed passwords, so the caller reloads.
 */
export function followSignedInUser(userId: string): 'same' | 'claimed' | 'moved' {
  const id = userId.trim();
  const active = activeUserId();
  if (!id || active === id) return 'same';
  if (!active) {
    claimForUser(id);
    return 'claimed';
  }
  flushDeferredStorage();
  write(ACTIVE_USER_KEY, id);
  return activeUserId() === id ? 'moved' : 'same';
}

function followWorkspace(id: string): 'same' | 'claimed' | 'moved' {
  if (!id) return 'same';
  const active = activeEditorWorkspaceId();
  if (!active) {
    claimEditorWorkspace(id);
    return 'claimed';
  }
  if (active === id) return 'same';
  // Pending writes are keyed when made, so they still land in the workspace
  // they were typed in.
  flushDeferredStorage();
  write(ACTIVE_WORKSPACE_KEY, id);
  // A pointer that will not save would reload the page forever.
  return activeEditorWorkspaceId() === id ? 'moved' : 'same';
}

/**
 * Point the next page load at `nextId`, after the current blob is saved.
 *
 * Returns an undo for when the server refuses the switch, so a failed select
 * does not send the following keystroke into the other workspace's store.
 */
export function prepareWorkspaceSwitch(currentId: string, nextId: string): () => void {
  const next = nextId.trim();
  const current = currentId.trim();
  flushDeferredStorage();
  if (!activeEditorWorkspaceId() && current) claimEditorWorkspace(current);
  const previous = activeEditorWorkspaceId();
  write(ACTIVE_WORKSPACE_KEY, next);
  return () => {
    if (previous) write(ACTIVE_WORKSPACE_KEY, previous);
    else remove(ACTIVE_WORKSPACE_KEY);
  };
}
