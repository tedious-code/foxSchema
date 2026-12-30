/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SETUP_CODE_COMMAND } from '@foxschema/shared';

const apiConfirmServer = vi.fn();
const apiAnnounceSetupCode = vi.fn();
vi.mock('@/shared/api/authApi', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiConfirmServer: (...a: unknown[]) => apiConfirmServer(...a),
  apiAnnounceSetupCode: (...a: unknown[]) => apiAnnounceSetupCode(...a),
}));

import { useAuthStore } from '@/platform/authStore';
import type { AuthUser } from '@/shared/api/authApi';
import { ConfirmServer } from './ConfirmServer';

const ADMIN: AuthUser = { id: 'u1', email: 'owner@example.com', onboardingCompleted: true, role: 'admin', permissions: [] };

beforeEach(() => {
  apiConfirmServer.mockReset();
  apiAnnounceSetupCode.mockReset();
  useAuthStore.setState({ user: { ...ADMIN, role: 'demo', serverUnconfirmed: true }, serverUnconfirmed: true });
});

describe('Confirm this server', () => {
  it('shows what is wrong with a code, then unlocks the account with the right one', async () => {
    apiConfirmServer.mockRejectedValueOnce(new Error('That setup code is not right.')).mockResolvedValueOnce(ADMIN);
    render(<ConfirmServer />);
    const submit = screen.getByTestId('confirm-server-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByTestId('confirm-server-code'), { target: { value: 'I23O-5678' } });
    fireEvent.click(submit);
    expect((await screen.findByRole('alert')).textContent).toMatch(/not right/i);
    expect(useAuthStore.getState().user?.role).toBe('demo');

    fireEvent.change(screen.getByTestId('confirm-server-code'), { target: { value: ' 1A2B-3C4D ' } });
    fireEvent.click(submit);
    await waitFor(() => expect(useAuthStore.getState().user?.role).toBe('admin'));
    expect(apiConfirmServer).toHaveBeenLastCalledWith('1A2B-3C4D');
    expect(useAuthStore.getState().serverUnconfirmed).toBe(false);
  });

  it('gives the commands that find the code, and copies them', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<ConfirmServer />);
    expect(screen.getByTestId('setup-code-docker-command').textContent).toMatch(/^docker logs/);
    expect(screen.getByTestId('setup-code-command').textContent).toBe(SETUP_CODE_COMMAND);
    fireEvent.click(screen.getByTestId('setup-code-command-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SETUP_CODE_COMMAND));
  });

  it('prints the code in the server log again when asked', async () => {
    apiAnnounceSetupCode.mockResolvedValue({ ok: true });
    render(<ConfirmServer />);
    fireEvent.click(screen.getByTestId('auth-setup-code-announce'));
    expect((await screen.findByTestId('auth-setup-code-note')).textContent).toMatch(/server log/i);
  });
});
