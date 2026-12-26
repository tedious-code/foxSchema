/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
// @vitest-environment jsdom
import { flushDeferredStorage } from './deferredLocalStorage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SQL_EDITOR_PERSIST_KEY,
  activeEditorWorkspaceId,
  claimEditorWorkspace,
  editorStorageKey,
  followServerWorkspace,
  prepareWorkspaceSwitch,
  userStorageKey,
  workspaceEditorStorage,
} from './editorWorkspaceStorage';

const snapshot = (sql: string) => JSON.stringify({ version: 8, state: { tabs: [{ sql }] } });

beforeEach(() => {
  localStorage.clear();
});

describe('editor workspace storage', () => {
  it('reads the original blob until a workspace has claimed it', () => {
    expect(editorStorageKey()).toBe(SQL_EDITOR_PERSIST_KEY);
  });

  it('gives the existing scripts to the workspace that is open first', () => {
    localStorage.setItem(SQL_EDITOR_PERSIST_KEY, snapshot('SELECT 1'));
    claimEditorWorkspace('ws-a');
    expect(activeEditorWorkspaceId()).toBe('ws-a');
    expect(localStorage.getItem(`${SQL_EDITOR_PERSIST_KEY}:ws-a`)).toBe(snapshot('SELECT 1'));
    expect(editorStorageKey()).toBe(`${SQL_EDITOR_PERSIST_KEY}:ws-a`);
  });

  it('does not copy those scripts into the next workspace', () => {
    localStorage.setItem(SQL_EDITOR_PERSIST_KEY, snapshot('SELECT 1'));
    claimEditorWorkspace('ws-a');
    claimEditorWorkspace('ws-b');
    expect(activeEditorWorkspaceId()).toBe('ws-a');
    expect(localStorage.getItem(`${SQL_EDITOR_PERSIST_KEY}:ws-b`)).toBeNull();
  });

  it('points the next load at the workspace being opened, and restores the pointer if that fails', () => {
    localStorage.setItem(SQL_EDITOR_PERSIST_KEY, snapshot('SELECT 1'));
    claimEditorWorkspace('ws-a');
    const undo = prepareWorkspaceSwitch('ws-a', 'ws-b');
    expect(editorStorageKey()).toBe(`${SQL_EDITOR_PERSIST_KEY}:ws-b`);
    expect(localStorage.getItem(`${SQL_EDITOR_PERSIST_KEY}:ws-a`)).toBe(snapshot('SELECT 1'));
    undo();
    expect(activeEditorWorkspaceId()).toBe('ws-a');
  });
});

describe('following the workspace the server opened', () => {
  it('claims on the first run, and is a no-op while they agree', () => {
    localStorage.setItem(SQL_EDITOR_PERSIST_KEY, snapshot('select 1'));
    expect(followServerWorkspace('ws-a')).toBe('claimed');
    expect(editorStorageKey()).toBe(`${SQL_EDITOR_PERSIST_KEY}:ws-a`);
    expect(followServerWorkspace('ws-a')).toBe('same');
  });

  it('moves to the server’s workspace when it is not the one this browser last used', () => {
    // Switched in another browser, taken out of ws-a, or another account
    // signed in here: the editor must not keep showing — and saving into — ws-a.
    claimEditorWorkspace('ws-a');
    localStorage.setItem(`${SQL_EDITOR_PERSIST_KEY}:ws-a`, snapshot('a secret query'));
    expect(followServerWorkspace('ws-b')).toBe('moved');
    expect(activeEditorWorkspaceId()).toBe('ws-b');
    expect(editorStorageKey()).toBe(`${SQL_EDITOR_PERSIST_KEY}:ws-b`);
    // ws-a keeps its scripts; nothing was copied across.
    expect(localStorage.getItem(`${SQL_EDITOR_PERSIST_KEY}:ws-a`)).toBe(snapshot('a secret query'));
    expect(localStorage.getItem(`${SQL_EDITOR_PERSIST_KEY}:ws-b`)).toBeNull();
  });

  it('does not ask for a reload when the new pointer cannot be saved', () => {
    // Otherwise a browser that refuses the write reloads forever.
    claimEditorWorkspace('ws-a');
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(followServerWorkspace('ws-b')).toBe('same');
    setItem.mockRestore();
  });

  it('ignores an empty id rather than unscoping the editor', () => {
    claimEditorWorkspace('ws-a');
    expect(followServerWorkspace('  ')).toBe('same');
    expect(activeEditorWorkspaceId()).toBe('ws-a');
  });
});

describe('two people on one browser', () => {
  const admin = 'user-admin';
  const viewer = 'user-viewer';
  const adminKey = `${SQL_EDITOR_PERSIST_KEY}:ws-a:${admin}`;
  const viewerKey = `${SQL_EDITOR_PERSIST_KEY}:ws-a:${viewer}`;

  it('does not show one person’s scripts to the next one in the same workspace', () => {
    followServerWorkspace('ws-a', admin);
    localStorage.setItem(editorStorageKey(), snapshot('admin secret'));
    expect(followServerWorkspace('ws-a', viewer)).toBe('moved');
    expect(editorStorageKey()).toBe(viewerKey);
    expect(localStorage.getItem(viewerKey)).toBeNull();
    // And they are still there when the first one comes back.
    expect(followServerWorkspace('ws-a', admin)).toBe('moved');
    expect(localStorage.getItem(editorStorageKey())).toBe(snapshot('admin secret'));
  });

  it('gives scripts saved before the split, in every workspace, to the first account only', () => {
    localStorage.setItem('foxschema-active-workspace', 'ws-a');
    localStorage.setItem(`${SQL_EDITOR_PERSIST_KEY}:ws-a`, snapshot('in a'));
    localStorage.setItem(`${SQL_EDITOR_PERSIST_KEY}:ws-b`, snapshot('in b'));
    localStorage.setItem('foxschema-saved-compare-pairs', '[1]');
    // Nothing on screen changes for them, so no reload.
    expect(followServerWorkspace('ws-a', admin)).toBe('claimed');
    expect(localStorage.getItem(adminKey)).toBe(snapshot('in a'));
    expect(userStorageKey('foxschema-saved-compare-pairs')).toBe(`foxschema-saved-compare-pairs:${admin}`);
    expect(localStorage.getItem(`foxschema-saved-compare-pairs:${admin}`)).toBe('[1]');

    expect(followServerWorkspace('ws-b', viewer)).toBe('moved');
    expect(localStorage.getItem(editorStorageKey())).toBeNull();
    expect(localStorage.getItem(`${SQL_EDITOR_PERSIST_KEY}:ws-b`)).toBeNull();
    expect(localStorage.getItem(userStorageKey('foxschema-saved-compare-pairs'))).toBeNull();
    expect(followServerWorkspace('ws-b', admin)).toBe('moved');
    expect(localStorage.getItem(editorStorageKey())).toBe(snapshot('in b'));
  });

  it('a tab still open for the first person keeps saving to their own copy', () => {
    followServerWorkspace('ws-a', admin);
    const storage = workspaceEditorStorage<{ sql: string }>();
    storage.getItem(SQL_EDITOR_PERSIST_KEY);
    // The second person signs in in another tab: only the stored pointer moves.
    localStorage.setItem('foxschema-active-user', viewer);
    storage.setItem(SQL_EDITOR_PERSIST_KEY, { version: 9, state: { sql: 'admin typing' } });
    flushDeferredStorage();
    expect(localStorage.getItem(viewerKey)).toBeNull();
    expect(localStorage.getItem(adminKey)).toContain('admin typing');
  });
});
