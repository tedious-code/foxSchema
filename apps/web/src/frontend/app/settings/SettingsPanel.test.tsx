/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAppInfo } from '@/features/auth';
import { useAuthStore } from '@/platform/authStore';
import { SettingsPanel } from './SettingsPanel';

vi.mock('@/features/auth', () => ({
  loadConfirmServer: async () => ({ default: () => <div data-testid="confirm-server" /> }),
  fetchAppInfo: vi.fn(async () => ({
    db: { engine: 'sqlite', location: '/tmp/foxschema.db' },
    security: { keyScheme: 'os', emailBound: false, boundEmail: '' },
  })),
}));

vi.mock('@/app/shell/updateToast', () => ({
  runSelfUpdate: vi.fn(),
  toastUpdateCheckResult: vi.fn(),
}));

vi.mock('@/shared/api/updatesApi', () => ({
  checkForUpdates: vi.fn(async () => ({
    current: '0.2.0',
    latest: '0.2.0',
    updateAvailable: false,
  })),
}));

describe('SettingsPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ user: null, confirmServerAsked: 0 });
    vi.mocked(fetchAppInfo).mockResolvedValue({
      db: { engine: 'sqlite', location: '/tmp/foxschema.db' },
      security: { keyScheme: 'os', emailBound: false, boundEmail: '' },
    });
  });

  it('opens as a Preferences workspace with tabs', () => {
    render(<SettingsPanel embedded />);
    expect(screen.getByTestId('settings-workspace')).toBeTruthy();
    expect(screen.getByTestId('settings-view').textContent).toMatch(/Preferences/);
    expect(screen.getByTestId('settings-tab-appearance').getAttribute('aria-current')).toBe(
      'page'
    );
    fireEvent.click(screen.getByTestId('settings-tab-database'));
    expect(screen.getByTestId('settings-tab-database').getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByTestId('settings-tab-updates'));
    expect(screen.getByTestId('settings-tab-updates').getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByTestId('settings-tab-security'));
    expect(screen.getByTestId('settings-tab-security').getAttribute('aria-current')).toBe('page');
  });

  it('shows how to confirm the server, only while it is unconfirmed, and opens there from the banner', async () => {
    const user = { id: 'u1', email: 'a@example.com', onboardingCompleted: true, role: 'demo' as const, permissions: [] };
    useAuthStore.setState({ user: { ...user, serverUnconfirmed: true } });
    render(<SettingsPanel embedded />);
    expect(screen.queryByTestId('confirm-server')).toBeNull();
    act(() => useAuthStore.setState({ confirmServerAsked: 1 }));
    expect(await screen.findByTestId('confirm-server')).toBeTruthy();
    act(() => useAuthStore.setState({ user }));
    expect(screen.queryByTestId('confirm-server')).toBeNull();
  });

  it('renders clean non-admin copy when emailBound is true and boundEmail is omitted', async () => {
    vi.mocked(fetchAppInfo).mockResolvedValueOnce({
      db: { engine: 'sqlite' },
      security: { keyScheme: 'os', emailBound: true },
    });
    render(<SettingsPanel embedded />);
    fireEvent.click(screen.getByTestId('settings-tab-security'));
    await waitFor(() => {
      expect(screen.getByText(/bound to the install owner's email/i)).toBeTruthy();
    });
    expect(screen.queryByText(/bound to\s+and held/i)).toBeNull();
  });

  it('renders the bound email for admins when boundEmail is provided', async () => {
    vi.mocked(fetchAppInfo).mockResolvedValueOnce({
      db: { engine: 'sqlite', location: '/tmp/foxschema.db' },
      security: { keyScheme: 'os', emailBound: true, boundEmail: 'owner@example.com' },
    });
    render(<SettingsPanel embedded />);
    fireEvent.click(screen.getByTestId('settings-tab-security'));
    await waitFor(() => {
      expect(screen.getByText('owner@example.com')).toBeTruthy();
    });
  });
});
