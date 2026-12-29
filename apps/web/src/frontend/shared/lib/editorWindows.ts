/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Several windows (or browser tabs) with the SQL editor open.
 *
 * They all save to one localStorage value. Each used to write its own whole
 * copy, so the window typed in last erased the queries of the others. Now each
 * saved query tab names the window that has it open: a window shows and writes
 * only its own, and carries the rest along. Query tabs are never changed from
 * another window, because the SQL or the destination could change under the
 * reader just before they press Run.
 *
 * A window holds a Web Lock while it is open, which the browser frees when it
 * closes or crashes. The next window to open takes over the tabs of windows
 * that are gone, so none stays hidden.
 *
 * Bookmarks, recent queries, variables and settings belong to everyone. What
 * this window changed is merged into what is saved.
 *
 * Browsers offer Web Locks only on https and localhost. Elsewhere windows
 * cannot tell who is open, and the editor saves as it did before.
 */
import type { StorageValue } from 'zustand/middleware';

const LOCK_PREFIX = 'foxschema-editor-window:';
const CLAIM_LOCK = 'foxschema-editor-claim';
/** Survives a reload; a closed window forgets it. */
const WINDOW_KEY = 'foxschema-editor-window';
/** How long the page being reloaded may take to let go of its lock. */
const RELOAD_WAIT_MS = 300;

type Item = { id?: unknown } & Record<string, unknown>;
type Tab = Item & { windowId?: string; sql?: unknown };
type State = Record<string, unknown>;
type Saved = { version?: number; state: State };

/** This window, once it holds its lock. */
let me: string | null = null;
/** The other windows open when this one started. */
let othersOpen: ReadonlySet<string> = new Set();
/** The saved values whose tabs were handed out when this window started. */
const claimed = new Set<string>();
/** The shared part as this window last read or wrote it: what it did not change itself. */
const base = new Map<string, State>();

function parse(raw: string | null): Saved | null {
  if (raw === null) return null;
  try {
    const saved = JSON.parse(raw) as Saved | null;
    return saved && typeof saved === 'object' && saved.state && typeof saved.state === 'object' ? saved : null;
  } catch {
    return null;
  }
}

function load(key: string): Saved | null {
  try {
    return parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

const listOf = (value: unknown): Item[] =>
  Array.isArray(value) ? value.filter((item): item is Item => !!item && typeof item === 'object') : [];
const tabsOf = (state: State): Tab[] => listOf(state.tabs) as Tab[];
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const isBlank = (tab: Tab): boolean => !(typeof tab.sql === 'string' && tab.sql.trim());

function remembered(): { id?: string; activeTabId?: string } {
  try {
    return (JSON.parse(sessionStorage.getItem(WINDOW_KEY) ?? 'null') as { id?: string; activeTabId?: string }) ?? {};
  } catch {
    return {};
  }
}

function remember(activeTabId: unknown): void {
  try {
    sessionStorage.setItem(WINDOW_KEY, JSON.stringify({ id: me, activeTabId }));
  } catch {
    /* no session storage: a reload counts as a new window */
  }
}

/** Hold the lock called `name` until this page goes. False when another page has it. */
function hold(name: string, waitMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    navigator.locks
      .request(name, waitMs > 0 ? { signal: AbortSignal.timeout(waitMs) } : {}, () => {
        resolve(true);
        return new Promise<void>(() => {});
      })
      .catch(() => resolve(false));
  });
}

/**
 * The saved tabs, with every tab no open window has given to this one.
 *
 * A window that was opened and closed without use leaves an empty query
 * behind. Those are dropped, except from the window that saved last when this
 * one has nothing of its own: that is the usual restart, and gives everything back.
 */
export function takeOverTabs(tabs: Tab[], self: string, open: ReadonlySet<string>): Tab[] {
  const isOpen = (tab: Tab) => tab.windowId !== undefined && tab.windowId !== self && open.has(tab.windowId);
  const hasOwn = tabs.some((tab) => tab.windowId === self);
  const previous = hasOwn ? self : tabs.find((tab) => !isOpen(tab))?.windowId;
  return tabs
    .filter((tab) => isOpen(tab) || tab.windowId === previous || !isBlank(tab))
    .map((tab) => (isOpen(tab) ? tab : { ...tab, windowId: self }));
}

function claim(key: string): void {
  if (!me) return;
  const saved = load(key);
  if (saved) {
    const tabs = takeOverTabs(tabsOf(saved.state), me, othersOpen);
    try {
      localStorage.setItem(key, JSON.stringify({ ...saved, state: { ...saved.state, tabs } }));
    } catch {
      return; // A full disk: try again on the next read.
    }
  }
  claimed.add(key);
}

/**
 * Take this window's place among the open ones. Waited for before the first
 * screen, and before anything reads the saved editor.
 */
export async function joinEditorWindows(storageKey: () => string): Promise<void> {
  if (me || typeof navigator === 'undefined' || !navigator.locks) return;
  // A duplicated browser tab copies session storage: its id is taken, so it gets another.
  let id = remembered().id;
  if (!id || !(await hold(LOCK_PREFIX + id, RELOAD_WAIT_MS))) {
    id = crypto.randomUUID();
    if (!(await hold(LOCK_PREFIX + id, 0))) return;
    try {
      sessionStorage.removeItem(WINDOW_KEY);
    } catch {
      /* nothing remembered */
    }
  }
  const self = id;
  // One at a time: two windows opening together must not take the same tabs.
  await navigator.locks.request(CLAIM_LOCK, async () => {
    const { held = [] } = await navigator.locks.query();
    othersOpen = new Set(
      held.flatMap(({ name }) => (name?.startsWith(LOCK_PREFIX) ? [name.slice(LOCK_PREFIX.length)] : [])).filter((other) => other !== self)
    );
    me = self;
    remember(remembered().activeTabId);
    claim(storageKey());
  });
}

/** What this window may show of the saved editor. */
export function readForWindow<S>(key: string, read: () => StorageValue<S> | null): StorageValue<S> | null {
  if (!me) return read();
  if (!claimed.has(key)) claim(key);
  const saved = read() as unknown as Saved | null;
  if (!saved?.state) return saved as unknown as StorageValue<S> | null;
  // What is on disk, not `saved`: that can be a change still waiting to be written.
  base.set(key, load(key)?.state ?? {});
  const tabs = tabsOf(saved.state).filter((tab) => tab.windowId === undefined || tab.windowId === me);
  const { activeTabId = saved.state.activeTabId } = remembered();
  return { ...saved, state: { ...saved.state, tabs, activeTabId } } as unknown as StorageValue<S>;
}

/** Loading drops the outcome of a past run, which is not a change made here. */
const sameRun = (now: Item, before: Item) => Object.keys(now).every((field) => same(now[field], before[field]));

/** Items by id: this window's list, with what other windows added, changed or removed since `before`. */
function mergeList(mine: Item[], before: Item[], saved: Item[], unchanged: (now: Item, before: Item) => boolean): Item[] {
  const byId = (list: Item[]) => new Map(list.map((item) => [item.id, item]));
  const [ours, old, theirs] = [byId(mine), byId(before), byId(saved)];
  const kept = mine.flatMap((item) => {
    const previous = old.get(item.id);
    if (!previous || !unchanged(item, previous)) return [item];
    const current = theirs.get(item.id);
    return current ? [current] : [];
  });
  return [...kept, ...saved.filter((item) => !ours.has(item.id) && !old.has(item.id))];
}

/** What to save: this window's tabs and changes, on top of what is saved now. */
export function mergeForSave(mine: State, before: State, saved: State, self: string, sameShape = true): State {
  const own = tabsOf(mine).map((tab) => ({ ...tab, windowId: self }));
  const ids = new Set<unknown>(own.map((tab) => tab.id));
  const others = tabsOf(saved).filter((tab) => tab.windowId !== self && !ids.has(tab.id));
  const merged: State = { ...mine, tabs: [...own, ...others] };
  // Another version of Fox saved it: its tabs are kept, the rest cannot be compared.
  if (!sameShape) return merged;
  for (const field of Object.keys(mine)) {
    if (field === 'tabs' || field === 'activeTabId' || !(field in saved)) continue;
    const value = mine[field];
    if (field === 'bookmarks' || field === 'recentQueries' || field === 'variables') {
      merged[field] = mergeList(listOf(value), listOf(before[field]), listOf(saved[field]), field === 'recentQueries' ? sameRun : same);
    } else if (field in before && same(value, before[field])) {
      merged[field] = saved[field];
    }
  }
  return merged;
}

/** The value to write for this window's editor. Called at the moment of writing. */
export function combineForSave<S>(key: string, value: StorageValue<S>): StorageValue<S> {
  if (!me) return value;
  const mine = value.state as unknown as State;
  const saved = load(key);
  const state = mergeForSave(mine, base.get(key) ?? {}, saved?.state ?? {}, me, saved?.version === value.version);
  base.set(key, mine);
  remember(mine.activeTabId);
  return { ...value, state: state as unknown as S };
}

/**
 * Two windows can save within the same few milliseconds, each before it sees
 * the other's write. The one that lost hears of it here and saves again.
 */
export function onTabsLost(key: () => string | null, latest: () => unknown, saveAgain: () => void): void {
  window.addEventListener('storage', (event) => {
    if (!me || event.key !== key() || event.newValue === null) return;
    const mine = latest() as State | undefined;
    const saved = parse(event.newValue);
    if (!mine || !saved) return;
    const kept = new Map(tabsOf(saved.state).map((tab) => [tab.id, tab]));
    const lost = tabsOf(mine).some((tab) => !same(kept.get(tab.id), { ...tab, windowId: me }));
    // Not both at the same moment again.
    if (lost) setTimeout(saveAgain, Math.random() * 300);
  });
}
