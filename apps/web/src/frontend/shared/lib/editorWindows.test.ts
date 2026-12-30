/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StorageValue } from 'zustand/middleware';

const KEY = 'foxschema-sql-editor';
type Tab = { id: string; sql: string; windowId?: string };
type Editor = {
  tabs: Tab[];
  activeTabId?: string;
  safeMode?: boolean;
  bookmarks?: Array<{ id: string; title: string }>;
  recentQueries?: Array<{ id: string; sql: string; ok?: boolean }>;
};

/** Web Locks as browsers share them between windows; closing a window frees its own. */
const held = new Map<string, number>();
let opening = 0;
function lockManager(owner: number) {
  return {
    request: async (name: string, options: { signal?: AbortSignal } | (() => unknown), run?: () => Promise<unknown>) => {
      const work = (run ?? options) as () => Promise<unknown>;
      while (held.has(name)) {
        if (run && (options as { signal?: AbortSignal }).signal?.aborted) throw new Error('timed out');
        await new Promise((r) => setTimeout(r, 5));
      }
      held.set(name, owner);
      const result = await work();
      held.delete(name);
      return result;
    },
    query: async () => ({ held: [...held.keys()].map((name) => ({ name })) }),
  };
}

/** A window of its own: its own modules and session storage, one shared localStorage. */
async function openWindow(session?: string | null) {
  const owner = ++opening;
  sessionStorage.clear();
  if (session) sessionStorage.setItem('foxschema-editor-window', session);
  vi.stubGlobal('navigator', { locks: lockManager(owner) });
  vi.resetModules();
  const windows = await import('./editorWindows');
  const { workspaceEditorStorage, editorStorageKey } = await import('./editorWorkspaceStorage');
  const { flushDeferredStorage } = await import('./deferredLocalStorage');
  await windows.joinEditorWindows(editorStorageKey);
  const storage = workspaceEditorStorage<Editor>();
  const read = () => (storage.getItem(KEY) as StorageValue<Editor> | null)?.state;
  const state: Editor = read() ?? { tabs: [] };
  return {
    state,
    session: () => sessionStorage.getItem('foxschema-editor-window'),
    save: (next: Partial<Editor>) => {
      Object.assign(state, next);
      storage.setItem(KEY, { version: 9, state: { ...state } });
      flushDeferredStorage();
    },
    close: () => {
      for (const [name, by] of held) if (by === owner) held.delete(name);
    },
  };
}

const disk = () => (JSON.parse(localStorage.getItem(KEY)!) as { state: Editor }).state;
const sqlOf = (state: Editor) => state.tabs.map((tab) => tab.sql);
const seed = (state: Editor, version = 9) => localStorage.setItem(KEY, JSON.stringify({ version, state }));

const listeners: Array<[string, EventListener]> = [];
beforeEach(() => {
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: unknown) => {
    listeners.push([type, listener as EventListener]);
    add(type, listener as EventListener);
  });
  held.clear();
  localStorage.clear();
  seed({ tabs: [{ id: 'a', sql: 'SELECT 1' }] });
});
afterEach(() => {
  // The simulated windows share one real page, so their listeners must go with them.
  for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('two windows on one saved editor', () => {
  it('keeps what each one typed', async () => {
    const first = await openWindow();
    const second = await openWindow();
    expect(sqlOf(first.state)).toEqual(['SELECT 1']);
    // The first window has that query open, so the second starts with none.
    expect(second.state.tabs).toEqual([]);
    second.save({ tabs: [{ id: 'b', sql: 'SELECT 2' }] });
    first.save({ tabs: [{ id: 'a', sql: 'SELECT 1, typed last' }] });
    expect(sqlOf(disk()).sort()).toEqual(['SELECT 1, typed last', 'SELECT 2']);
  });

  it('gives a closed window’s queries to the next one opened', async () => {
    const first = await openWindow();
    const second = await openWindow();
    second.save({ tabs: [{ id: 'b', sql: 'SELECT 2' }] });
    second.close();
    const third = await openWindow();
    expect(sqlOf(third.state)).toEqual(['SELECT 2']);
    first.close();
    third.close();
    expect(sqlOf((await openWindow()).state).sort()).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('does not bring back a tab closed after taking it over', async () => {
    const window = await openWindow();
    window.save({ tabs: [{ id: 'c', sql: 'SELECT 3' }] });
    expect(sqlOf(disk())).toEqual(['SELECT 3']);
  });

  it('gives a reloaded window its own tabs, and the one it was on', async () => {
    const first = await openWindow();
    const second = await openWindow();
    second.save({ tabs: [{ id: 'b', sql: 'SELECT 2' }, { id: 'c', sql: 'SELECT 3' }], activeTabId: 'c' });
    const session = second.session();
    first.save({ activeTabId: 'a' });
    second.close();
    const again = await openWindow(session);
    expect(sqlOf(again.state)).toEqual(['SELECT 2', 'SELECT 3']);
    expect(again.state.activeTabId).toBe('c');
  });

  it('gives a duplicated browser tab a place of its own', async () => {
    const first = await openWindow();
    const copy = await openWindow(first.session());
    expect(copy.state.tabs).toEqual([]);
  });

  it('drops the empty query a window opened and closed without use leaves behind', async () => {
    const first = await openWindow();
    const second = await openWindow();
    second.save({ tabs: [{ id: 'b', sql: '' }] });
    second.close();
    first.save({});
    first.close();
    expect((await openWindow()).state.tabs.map((tab) => tab.id)).toEqual(['a']);
  });

  it('keeps an empty query across an ordinary restart', async () => {
    const only = await openWindow();
    only.save({ tabs: [{ id: 'a', sql: 'SELECT 1' }, { id: 'b', sql: '' }] });
    only.close();
    expect((await openWindow()).state.tabs.map((tab) => tab.id)).toEqual(['a', 'b']);
  });
});

describe('what windows share', () => {
  it('merges scripts saved, renamed and removed in different windows', async () => {
    seed({ tabs: [{ id: 'a', sql: 'x' }], bookmarks: [{ id: '1', title: 'one' }, { id: '2', title: 'two' }] });
    const first = await openWindow();
    const second = await openWindow();
    first.save({ bookmarks: [{ id: '1', title: 'renamed' }, { id: '2', title: 'two' }, { id: '3', title: 'three' }] });
    second.save({ bookmarks: [{ id: '1', title: 'one' }] });
    expect(disk().bookmarks).toEqual([{ id: '1', title: 'renamed' }, { id: '3', title: 'three' }]);
    // And typing in the first window again does not undo it.
    first.save({ tabs: [{ id: 'a', sql: 'y' }] });
    expect(disk().bookmarks!.map((b) => b.id).sort()).toEqual(['1', '3']);
  });

  it('does not bring back recent queries cleared in another window', async () => {
    seed({ tabs: [{ id: 'a', sql: 'x' }], recentQueries: [{ id: 'r', sql: 'old', ok: true }] });
    const first = await openWindow();
    const second = await openWindow();
    second.save({ recentQueries: [] });
    // Loading leaves the outcome out, as the editor store does.
    first.save({ recentQueries: [{ id: 'r', sql: 'old' }] });
    expect(disk().recentQueries).toEqual([]);
  });

  it('does not undo a setting changed in another window', async () => {
    seed({ tabs: [{ id: 'a', sql: 'x' }], safeMode: false });
    const first = await openWindow();
    const second = await openWindow();
    second.save({ safeMode: true });
    first.save({ tabs: [{ id: 'a', sql: 'y' }] });
    expect(disk().safeMode).toBe(true);
  });
});

it('saves again when another window’s write lost its tabs', async () => {
  const first = await openWindow();
  first.save({ tabs: [{ id: 'a', sql: 'just typed' }] });
  // A write made before that one was seen.
  seed({ tabs: [{ id: 'b', sql: 'other', windowId: 'other' }] });
  window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: localStorage.getItem(KEY) }));
  await vi.waitFor(() => expect(sqlOf(disk()).sort()).toEqual(['just typed', 'other']), { timeout: 2000 });
});

it('saves as before where the browser has no Web Locks', async () => {
  vi.stubGlobal('navigator', {});
  vi.resetModules();
  const { joinEditorWindows } = await import('./editorWindows');
  const { workspaceEditorStorage, editorStorageKey } = await import('./editorWorkspaceStorage');
  await joinEditorWindows(editorStorageKey);
  const saved = workspaceEditorStorage<Editor>().getItem(KEY) as StorageValue<Editor>;
  expect(saved.state.tabs).toEqual([{ id: 'a', sql: 'SELECT 1' }]);
});
