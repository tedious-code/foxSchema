// @vitest-environment jsdom
/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A tab's session id belongs to one page load (review S6).
 *
 * The browser's Duplicate tab, and `window.open`, copy sessionStorage into the
 * new window. With the id kept there, both windows sent it, and the server
 * ran both on one connection inside one transaction: a ROLLBACK in either
 * undid the other's work. A new page load is a new module instance; the
 * stored expectation still travels, so after a reload the next run is told
 * the transaction is gone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type EditorSession = typeof import('./editorSession');

/** A fresh page: the module evaluated again, over whatever sessionStorage holds. */
async function newPage(): Promise<EditorSession> {
  vi.resetModules();
  return import('./editorSession');
}

beforeEach(() => {
  window.sessionStorage.clear();
});

describe('session ids per page load', () => {
  it('does not reuse an id another page left in sessionStorage (Duplicate tab)', async () => {
    const first = await newPage();
    const id = first.tabSessionId('t1');
    expect(first.tabSessionId('t1')).toBe(id);
    first.saveTabSessionState('t1', { pg: { inTransaction: true } });

    // The duplicate starts with a copy of the same sessionStorage.
    const copy = await newPage();
    expect(copy.existingTabSessionId('t1')).toBeNull();
    const mine = copy.tabSessionId('t1');
    expect(mine).not.toBe(id);
    expect(mine).toMatch(copy.EDITOR_SESSION_ID);
  });

  it('keeps the expectation across a reload, so the server says the transaction is gone', async () => {
    const before = await newPage();
    before.tabSessionId('t1');
    // What the pagehide handler stores for a released open transaction.
    before.saveTabSessionState('t1', { pg: { inTransaction: false, expect: true } });

    const after = await newPage();
    const state = after.loadTabSessionStates().t1?.pg;
    expect(state).toEqual({ inTransaction: false, expect: true });
    const id = after.tabSessionId('t1');
    expect(after.sessionRequest(id, state)).toEqual({ id, expectTransaction: true });
    // Minting the new id kept what the tab expects.
    expect(after.loadTabSessionStates().t1?.pg).toEqual({ inTransaction: false, expect: true });
  });

  it('forgets a closed tab’s id on this page', async () => {
    const page = await newPage();
    const id = page.tabSessionId('t1');
    page.forgetTabSession('t1');
    expect(page.existingTabSessionId('t1')).toBeNull();
    expect(page.tabSessionId('t1')).not.toBe(id);
  });
});
