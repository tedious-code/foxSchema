/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The SQL editor tab's server session (P0-9).
 *
 * Every statement a tab sends names the tab's session id, so the server runs
 * them all on one dedicated connection per destination: a typed BEGIN, the
 * UPDATE in the next run and the ROLLBACK after it share a transaction.
 *
 * The id belongs to this page load, never to storage: sessionStorage is
 * copied into the new window by the browser's Duplicate tab and by
 * `window.open`, so an id kept there was shared by two windows — and both ran
 * on one server connection, inside one transaction. Each page mints its own
 * id on a tab's first run.
 *
 * What the tab last heard about each destination's transaction is kept in
 * sessionStorage, keyed by tab id, so after a reload (the page releases its
 * sessions as it goes) the tab still tells the server it expects one, and the
 * server — which has no session for the new id — says the transaction is gone
 * instead of quietly starting a new one. A duplicated window inherits that
 * expectation the same way, and hears the same answer: the transaction it
 * shows belongs to the other window.
 */
import { getApiBase } from '@/shared/api/apiBase';
import { api } from '@/shared/api/client';
import type { EditorSessionInfo, EditorSessionRequest } from '@/shared/api/sqlApi';

/** The server's pattern for a session id (`SESSION_ID` in editor-session.service.ts). */
export const EDITOR_SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

const KEY_PREFIX = 'fox.sqlEditor.session.';

/** What a tab knows about its session on one destination. */
export interface DestinationSession {
  /** The server said a transaction is open there. */
  inTransaction: boolean;
  /** PostgreSQL family: the transaction failed; only ROLLBACK is accepted. */
  aborted?: boolean;
  /**
   * What to send as `expectTransaction`, when it is not simply
   * `inTransaction`: false once after a lost connection (the tab knows), true
   * after the page released a session with a transaction open (the server
   * should say it is gone).
   */
  expect?: boolean;
}

/** Destination (saved connection id) → its session state. */
export type TabSessionState = Record<string, DestinationSession>;

/** What sessionStorage keeps for a tab: its expectations, never its id. */
interface StoredTabSession {
  destinations?: TabSessionState;
}

/** Tab id → the session id this page load minted for it. */
const pageIds = new Map<string, string>();

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    // Storage disabled (privacy mode): the id then lasts until the page goes.
    return null;
  }
}

/** Tab states when sessionStorage is unavailable. */
const memoryIds = new Map<string, StoredTabSession>();

function read(tabId: string): StoredTabSession | null {
  const store = storage();
  if (!store) return memoryIds.get(tabId) ?? null;
  try {
    const raw = store.getItem(KEY_PREFIX + tabId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredTabSession;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function write(tabId: string, value: StoredTabSession): void {
  const store = storage();
  if (!store) {
    memoryIds.set(tabId, value);
    return;
  }
  try {
    store.setItem(KEY_PREFIX + tabId, JSON.stringify(value));
  } catch {
    memoryIds.set(tabId, value);
  }
}

/** A new session id. `crypto.randomUUID` needs a secure context; plain http on a LAN address has only getRandomValues. */
export function newEditorSessionId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The tab's session id on this page, made on first use. */
export function tabSessionId(tabId: string): string {
  const mine = pageIds.get(tabId);
  if (mine) return mine;
  const id = newEditorSessionId();
  pageIds.set(tabId, id);
  return id;
}

/**
 * The tab's session id if it ran on one on this page, without making one.
 * Never an id from storage: that one is another page's — a previous load,
 * already released, or the window this one was duplicated from, whose
 * transaction must not be released or joined from here.
 */
export function existingTabSessionId(tabId: string): string | null {
  return pageIds.get(tabId) ?? null;
}

/** Remember the tab's destination states (sessionStorage); nothing to remember clears them. */
export function saveTabSessionState(tabId: string, destinations: TabSessionState): void {
  if (Object.keys(destinations).length) {
    write(tabId, { destinations });
    return;
  }
  memoryIds.delete(tabId);
  try {
    storage()?.removeItem(KEY_PREFIX + tabId);
  } catch {
    // Nothing stored.
  }
}

/** Forget the tab's session (closed or reset). */
export function forgetTabSession(tabId: string): void {
  pageIds.delete(tabId);
  memoryIds.delete(tabId);
  try {
    storage()?.removeItem(KEY_PREFIX + tabId);
  } catch {
    // Nothing to forget.
  }
}

/** Every tab's saved destination states, for the store's first render after a reload. */
export function loadTabSessionStates(): Record<string, TabSessionState> {
  const out: Record<string, TabSessionState> = {};
  const store = storage();
  if (!store) return out;
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(KEY_PREFIX)) continue;
      const tabId = key.slice(KEY_PREFIX.length);
      const destinations = read(tabId)?.destinations;
      if (destinations && Object.keys(destinations).length) out[tabId] = destinations;
    }
  } catch {
    // Unreadable storage: start with nothing known.
  }
  return out;
}

/** The `session` to send for one destination of a tab. */
export function sessionRequest(id: string, state: DestinationSession | undefined): EditorSessionRequest {
  const expect = state?.expect ?? (state?.inTransaction ? true : undefined);
  return expect === undefined ? { id } : { id, expectTransaction: expect };
}

/** The destination state after a response that carried session info. */
export function stateFromResponse(info: EditorSessionInfo): DestinationSession | undefined {
  if (info.lost) return { inTransaction: false, expect: false };
  if (!info.inTransaction) return undefined;
  return info.aborted ? { inTransaction: true, aborted: true } : { inTransaction: true };
}

/** Session ids this page sent a request with: the ones to release when it goes. */
const usedIds = new Set<string>();

export function markSessionUsed(id: string): void {
  usedIds.add(id);
}

/** End a tab's sessions on every destination; the server rolls back what is open. */
export async function releaseEditorSession(id: string): Promise<{ released: number; rolledBack: number }> {
  usedIds.delete(id);
  return api.post<{ released: number; rolledBack: number }>('/sql/session/release', { session: { id } });
}

/**
 * Release every session this page used, as it goes away.
 *
 * `navigator.sendBeacon` with a JSON Blob: the server's JSON parser reads it,
 * and a beacon carries the session cookie and the page's Origin like any
 * same-origin POST, which is all the origin policy checks (no CSRF token, and
 * the workspace header a beacon cannot set is not needed to release). Where
 * the browser refuses the beacon (no API, a full queue, or an engine that
 * still rejects a non-form Blob type) a `keepalive` fetch does the same.
 */
export function releaseUsedSessionsOnUnload(): string[] {
  const ids = [...usedIds];
  usedIds.clear();
  const url = `${getApiBase()}/sql/session/release`;
  for (const id of ids) {
    const body = JSON.stringify({ session: { id } });
    let sent = false;
    try {
      sent =
        typeof navigator !== 'undefined' &&
        typeof navigator.sendBeacon === 'function' &&
        navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
    } catch {
      sent = false;
    }
    if (sent) continue;
    try {
      void fetch(url, {
        method: 'POST',
        keepalive: true,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body,
      }).catch(() => undefined);
    } catch {
      // The page is going; the server's idle sweep closes the session.
    }
  }
  return ids;
}
