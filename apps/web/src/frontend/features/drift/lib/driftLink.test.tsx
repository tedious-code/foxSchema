/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Following the link in an alert email: through a sign-in, into the right
 * workspace, and never round in circles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useToastStore } from '@/platform/toastStore';
import { useUiStore } from '@/platform/uiStore';
import { activeEditorWorkspaceId, claimEditorWorkspace } from '@/shared/lib/editorWorkspaceStorage';
import { useDriftLink, useLinkedAlert } from './driftLink';

const select = vi.hoisted(() => vi.fn());
vi.mock('@/features/workspaces', () => ({ apiSelectWorkspace: select }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  select.mockReset().mockResolvedValue(undefined);
  claimEditorWorkspace('ws-1');
  useLinkedAlert.setState({ alertId: null });
  useUiStore.setState({ activeView: 'home' });
  useToastStore.setState({ toasts: [] });
});
afterEach(() => {
  cleanup();
  window.location.hash = '';
});
const opened = () => [useUiStore.getState().activeView, useLinkedAlert.getState().alertId];

describe('an alert link', () => {
  it('waits for the sign-in, off the address bar, then opens the alert', () => {
    window.location.hash = '#drift=ws-1.al%201';
    const { rerender } = renderHook(({ ready }) => useDriftLink(ready, vi.fn()), { initialProps: { ready: false } });
    expect(window.location.hash).toBe('');
    expect(opened()).toEqual(['home', null]);
    rerender({ ready: true });
    expect(opened()).toEqual(['drift', 'al 1']);
  });

  it('switches to the alert’s workspace first, then opens it after the reload', async () => {
    window.location.hash = '#drift=ws-2.al1';
    const reload = vi.fn();
    const page = renderHook(() => useDriftLink(true, reload));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(select).toHaveBeenCalledWith('ws-2');
    expect(opened()).toEqual(['home', null]);
    page.unmount();
    renderHook(() => useDriftLink(true, reload));
    expect(opened()).toEqual(['drift', 'al1']);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stays put, and says why, when the account is not in that workspace', async () => {
    select.mockRejectedValue(new Error('not found'));
    window.location.hash = '#drift=ws-2.al1';
    const reload = vi.fn();
    renderHook(() => useDriftLink(true, reload));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(reload).not.toHaveBeenCalled();
    expect(activeEditorWorkspaceId()).toBe('ws-1');
    expect(sessionStorage.length).toBe(0);
  });

  it('gives up after one switch that did not stick, instead of reloading for ever', async () => {
    sessionStorage.setItem('fox.drift.link', JSON.stringify({ workspaceId: 'ws-2', alertId: 'al1', switched: true }));
    const reload = vi.fn();
    renderHook(() => useDriftLink(true, reload));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(select).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('leaves other fragments alone', () => {
    window.location.hash = '#reset=abc';
    renderHook(() => useDriftLink(true, vi.fn()));
    expect(window.location.hash).toBe('#reset=abc');
  });
});
