/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The pages before the workspace: sign-up the first time, sign-in with no
 * open registration, forgot password, and a code from an invite or reset
 * email. The password rules shown are the server's own.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiSetupState = vi.fn();
const apiSetup = vi.fn();
const apiAnnounceSetupCode = vi.fn();
const apiMe = vi.fn();
const apiLogin = vi.fn();
const apiRegister = vi.fn();
const apiForgotPassword = vi.fn();
const apiInspectCode = vi.fn();
const apiRedeemCode = vi.fn();
const apiCancelSsoLink = vi.fn();
const apiPendingSsoLink = vi.fn();
const apiLinkSsoAccount = vi.fn();
const startSso = vi.fn();

vi.mock('@/shared/api/authApi', () => ({
  apiSetupState: (...a: unknown[]) => apiSetupState(...a),
  apiSetup: (...a: unknown[]) => apiSetup(...a),
  apiAnnounceSetupCode: (...a: unknown[]) => apiAnnounceSetupCode(...a),
  apiMe: (...a: unknown[]) => apiMe(...a),
  // The session the app starts from: whoever `apiMe` says, signed in normally.
  apiSession: async (...a: unknown[]) => {
    const user = await apiMe(...a);
    return user ? { user, launch: false, registration: null, emailVerification: null } : null;
  },
  apiLaunch: vi.fn(async () => undefined),
  apiLogin: (...a: unknown[]) => apiLogin(...a),
  apiRegister: (...a: unknown[]) => apiRegister(...a),
  apiForgotPassword: (...a: unknown[]) => apiForgotPassword(...a),
  apiInspectCode: (...a: unknown[]) => apiInspectCode(...a),
  apiRedeemCode: (...a: unknown[]) => apiRedeemCode(...a),
  apiLogout: vi.fn(async () => undefined),
  apiPutPreferences: vi.fn(async () => ({})),
}));
vi.mock('./SsoButtons', () => ({ SsoButtons: () => <div data-testid="mock-sso-buttons" /> }));
vi.mock('../api/authApi', () => ({
  apiCancelSsoLink: (...a: unknown[]) => apiCancelSsoLink(...a),
  apiPendingSsoLink: () => apiPendingSsoLink(),
  apiLinkSsoAccount: (...a: unknown[]) => apiLinkSsoAccount(...a),
  startSso: (...a: unknown[]) => startSso(...a),
}));

import { useAuthStore } from '@/platform/authStore';
import { AuthPage } from './AuthPage';
import { SignedInLinkNotice } from './SignedInLinkNotice';
import { useLinkCodePurpose } from '../lib/linkCode';

const ADMIN = { id: 'u1', email: 'owner@example.com', onboardingCompleted: true, role: 'admin', permissions: [] };
const GOOD = 'blue-lantern-42';

beforeEach(() => {
  for (const m of [
    apiSetupState,
    apiSetup,
    apiAnnounceSetupCode,
    apiMe,
    apiLogin,
    apiRegister,
    apiForgotPassword,
    apiInspectCode,
    apiRedeemCode,
    apiCancelSsoLink,
    apiPendingSsoLink,
    apiLinkSsoAccount,
    startSso,
  ]) {
    m.mockReset();
  }
  apiCancelSsoLink.mockResolvedValue(undefined);
  apiPendingSsoLink.mockResolvedValue({ email: 'ana@example.com', provider: 'Clerk' });
  useAuthStore.setState({ status: 'loading', user: null, error: null, busy: false, setupState: null, selfRegistration: false, serverUnconfirmed: false });
  window.history.replaceState(null, '', '/');
});

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('first-time sign-up', () => {
  it('is shown when no account can sign in yet', async () => {
    apiSetupState.mockResolvedValue({ setupRequired: true, setupEmail: null, setupCodeRequired: false });
    // Asked alongside the setup state (one round trip, not two); setup still wins.
    apiMe.mockResolvedValue(null);
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().status).toBe('setup');
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('checks the server rules as you type and refuses mismatches before sending', async () => {
    apiSetup.mockResolvedValue(ADMIN);
    useAuthStore.setState({
      status: 'setup',
      setupState: { setupRequired: true, setupEmail: null, setupCodeRequired: false },
    });
    render(<AuthPage />);
    expect(screen.queryByTestId('auth-setup-confirm-later')).toBeNull();
    expect(screen.getByRole('heading', { name: /create your account/i })).toBeTruthy();
    expect(screen.queryByLabelText(/setup code/i)).toBeNull();
    expect(screen.getByTestId('mock-sso-buttons')).toBeTruthy();

    type(/^email$/i, 'owner@example.com');
    type(/^password$/i, 'password123');
    expect(screen.getByText(/first ones attackers try/i)).toBeTruthy();

    type(/^password$/i, GOOD);
    type(/confirm password/i, 'blue-lantern-43');
    fireEvent.submit(screen.getByTestId('auth-setup-form'));
    expect(screen.getAllByText(/do not match/i).length).toBeGreaterThan(0);
    expect(apiSetup).not.toHaveBeenCalled();

    type(/confirm password/i, GOOD);
    fireEvent.submit(screen.getByTestId('auth-setup-form'));
    await waitFor(() => expect(apiSetup).toHaveBeenCalledWith('owner@example.com', GOOD, undefined, false));
    await waitFor(() => expect(useAuthStore.getState().status).toBe('ready'));
  });

  it('from another machine, creates the account without a code and says what comes next', async () => {
    apiSetup.mockResolvedValue({ ...ADMIN, role: 'demo', serverUnconfirmed: true });
    useAuthStore.setState({
      status: 'setup',
      setupState: { setupRequired: true, setupEmail: null, setupCodeRequired: false, confirmLater: true },
    });
    render(<AuthPage />);
    expect(screen.queryByTestId('auth-setup-code')).toBeNull();
    expect(screen.getByTestId('auth-setup-confirm-later').textContent).toMatch(/confirm in Preferences/i);
    type(/^email$/i, 'owner@example.com');
    type(/^password$/i, GOOD);
    type(/confirm password/i, GOOD);
    fireEvent.submit(screen.getByTestId('auth-setup-form'));
    await waitFor(() => expect(useAuthStore.getState().status).toBe('ready'));
    expect(apiSetup).toHaveBeenCalledWith('owner@example.com', GOOD, undefined, false);
    // No mail went out, so nothing asks for a code from one.
    expect(useAuthStore.getState().emailVerification).toBeNull();
  });

  it('lets the owner take over a server someone else set up, with the setup code', async () => {
    apiSetup.mockResolvedValue(ADMIN);
    useAuthStore.setState({ status: 'anon', serverUnconfirmed: true });
    render(<AuthPage />);
    fireEvent.click(screen.getByTestId('auth-takeover-link'));
    expect(screen.getByRole('heading', { name: /take over this install/i })).toBeTruthy();
    expect(screen.queryByTestId('mock-sso-buttons')).toBeNull();
    type(/^email$/i, 'owner@example.com');
    type(/^password$/i, GOOD);
    type(/confirm password/i, GOOD);
    fireEvent.change(screen.getByTestId('auth-setup-code'), { target: { value: ' 1A2B-3C4D ' } });
    fireEvent.submit(screen.getByTestId('auth-setup-form'));
    await waitFor(() => expect(apiSetup).toHaveBeenCalledWith('owner@example.com', GOOD, '1A2B-3C4D', false));
    await waitFor(() => expect(useAuthStore.getState().serverUnconfirmed).toBe(false));
  });

  it('offers no takeover on a confirmed server', () => {
    useAuthStore.setState({ status: 'anon', serverUnconfirmed: false });
    render(<AuthPage />);
    expect(screen.queryByTestId('auth-takeover-link')).toBeNull();
  });

  it('uses the bound email and asks for the setup code when not on the server machine', async () => {
    apiSetup.mockResolvedValue(ADMIN);
    useAuthStore.setState({
      status: 'setup',
      setupState: { setupRequired: true, setupEmail: 'bound@example.com', setupCodeRequired: true },
    });
    render(<AuthPage />);
    expect(screen.queryByTestId('mock-sso-buttons')).toBeNull();
    const email = screen.getByLabelText(/^email$/i) as HTMLInputElement;
    expect(email.value).toBe('bound@example.com');
    expect(email.readOnly).toBe(true);

    type(/^password$/i, GOOD);
    type(/confirm password/i, GOOD);
    type(/setup code/i, 'ABCD-EFGH');
    fireEvent.submit(screen.getByTestId('auth-setup-form'));
    await waitFor(() => expect(apiSetup).toHaveBeenCalledWith('bound@example.com', GOOD, 'ABCD-EFGH', false));
  });

  it('asks before subscribing the new account to Fox news, unticked by default', async () => {
    apiSetup.mockResolvedValue(ADMIN);
    useAuthStore.setState({
      status: 'setup',
      setupState: { setupRequired: true, setupEmail: null, setupCodeRequired: false },
    });
    render(<AuthPage />);
    const optIn = screen.getByTestId('auth-news-opt-in') as HTMLInputElement;
    expect(optIn.checked).toBe(false);
    type(/^email$/i, 'owner@example.com');
    type(/^password$/i, GOOD);
    type(/confirm password/i, GOOD);
    fireEvent.click(optIn);
    fireEvent.submit(screen.getByTestId('auth-setup-form'));
    await waitFor(() => expect(apiSetup).toHaveBeenCalledWith('owner@example.com', GOOD, undefined, true));
  });

  it('auto-generates a compliant password into both fields and announces a fresh setup code', async () => {
    apiAnnounceSetupCode.mockResolvedValue({ ok: true });
    useAuthStore.setState({
      status: 'setup',
      setupState: { setupRequired: true, setupEmail: null, setupCodeRequired: true },
    });
    render(<AuthPage />);

    fireEvent.click(screen.getByTestId('auth-password-generate'));
    await waitFor(() => expect(screen.getByTestId('auth-password-generated-notice')).toBeTruthy());
    const pw = (screen.getByLabelText(/^password$/i) as HTMLInputElement).value;
    const confirm = (screen.getByLabelText(/confirm password/i) as HTMLInputElement).value;
    expect(pw.length).toBeGreaterThanOrEqual(12);
    expect(confirm).toBe(pw);

    fireEvent.click(screen.getByTestId('auth-setup-code-announce'));
    await waitFor(() => expect(apiAnnounceSetupCode).toHaveBeenCalledWith(false));
    expect(screen.getByTestId('auth-setup-code-note')).toBeTruthy();
  });
});

describe('sign in', () => {
  it('offers sign-in, forgot password and codes, with no way to register', () => {
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    expect(screen.getByTestId('auth-login-form')).toBeTruthy();
    expect(screen.queryByText(/sign up|register|create account/i)).toBeNull();
    expect(screen.getByText(/ask your administrator/i)).toBeTruthy();
    expect(screen.getByTestId('auth-forgot-link')).toBeTruthy();
    expect(screen.getByTestId('auth-have-code')).toBeTruthy();
  });

  it('warns when Caps Lock is on', () => {
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    expect(screen.queryByTestId('caps-lock-hint')).toBeNull();
    // jsdom has no Caps Lock state to set, so report it from the event.
    const spy = vi.spyOn(KeyboardEvent.prototype, 'getModifierState').mockImplementation((k) => k === 'CapsLock');
    fireEvent.keyUp(screen.getByLabelText(/^password$/i), { key: 'A' });
    expect(screen.getByTestId('caps-lock-hint')).toBeTruthy();
    spy.mockRestore();
  });

  it('offers sign-up when self-registration is enabled and validates before submitting', async () => {
    apiRegister.mockResolvedValue({ ...ADMIN, email: 'newuser@example.com', role: 'viewer' });
    useAuthStore.setState({ status: 'anon', setupState: null, selfRegistration: true });
    render(<AuthPage />);

    expect(screen.queryByText(/ask your administrator/i)).toBeNull();
    fireEvent.click(screen.getByTestId('auth-signup-link'));
    expect(screen.getByTestId('auth-signup-form')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /create your account/i })).toBeTruthy();

    type(/^email$/i, 'newuser@example.com');
    type(/^password$/i, GOOD);
    type(/confirm password/i, 'different-pass-42');
    fireEvent.submit(screen.getByTestId('auth-signup-form'));
    expect(screen.getAllByText(/do not match/i).length).toBeGreaterThan(0);
    expect(apiRegister).not.toHaveBeenCalled();

    type(/confirm password/i, GOOD);
    fireEvent.click(screen.getByTestId('auth-news-opt-in'));
    fireEvent.submit(screen.getByTestId('auth-signup-form'));
    await waitFor(() => expect(apiRegister).toHaveBeenCalledWith('newuser@example.com', GOOD, true));
    await waitFor(() => expect(useAuthStore.getState().status).toBe('ready'));
  });

  it('switches back from sign-up to sign-in', () => {
    useAuthStore.setState({ status: 'anon', setupState: null, selfRegistration: true });
    render(<AuthPage />);
    fireEvent.click(screen.getByTestId('auth-signup-link'));
    expect(screen.getByTestId('auth-signup-form')).toBeTruthy();
    fireEvent.click(screen.getByTestId('auth-signin-link'));
    expect(screen.getByTestId('auth-login-form')).toBeTruthy();
  });
});

describe('forgot password', () => {
  it('sends the code and says where it went, without saying whether the account exists', async () => {
    apiForgotPassword.mockResolvedValue({ delivery: 'email' });
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    type(/^email$/i, 'ana@example.com');
    fireEvent.click(screen.getByTestId('auth-forgot-link'));
    expect((screen.getByLabelText(/^email$/i) as HTMLInputElement).value).toBe('ana@example.com');
    fireEvent.submit(screen.getByTestId('auth-forgot-form'));
    await waitFor(() => expect(screen.getByTestId('auth-forgot-sent')).toBeTruthy());
    expect(apiForgotPassword).toHaveBeenCalledWith('ana@example.com');
    expect(screen.getByText(/if/i, { selector: 'p' }).textContent).toMatch(/If ana@example.com has an account/);
  });

  it('points at the server log when the install does not send email', async () => {
    apiForgotPassword.mockResolvedValue({ delivery: 'log' });
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    fireEvent.click(screen.getByTestId('auth-forgot-link'));
    type(/^email$/i, 'ana@example.com');
    fireEvent.submit(screen.getByTestId('auth-forgot-form'));
    await waitFor(() => expect(screen.getByText(/foxschema reset-password/)).toBeTruthy());
  });
});

describe('codes', () => {
  it('opens an emailed invite link, removes the code from the address bar, and signs the person up', async () => {
    window.history.replaceState(null, '', '/#invite=ABCD-EFGH-JKMN');
    apiInspectCode.mockResolvedValue({ email: 'new@example.com', purpose: 'invite' });
    apiRedeemCode.mockResolvedValue({ ...ADMIN, email: 'new@example.com', role: 'viewer' });
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);

    await waitFor(() => expect(screen.getByTestId('auth-redeem-form')).toBeTruthy());
    expect(apiInspectCode).toHaveBeenCalledWith('ABCD-EFGH-JKMN');
    expect(window.location.hash).toBe('');
    expect((screen.getByLabelText(/^email$/i) as HTMLInputElement).value).toBe('new@example.com');

    type(/^password$/i, GOOD);
    type(/confirm password/i, GOOD);
    expect((screen.getByTestId('auth-news-opt-in') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId('auth-news-opt-in'));
    fireEvent.submit(screen.getByTestId('auth-redeem-form'));
    await waitFor(() => expect(apiRedeemCode).toHaveBeenCalledWith('ABCD-EFGH-JKMN', GOOD, true));
    await waitFor(() => expect(useAuthStore.getState().status).toBe('ready'));
  });

  it('opens an emailed link under StrictMode, which renders every component twice in development', async () => {
    // The code is read from the address bar and then removed. Read inside a
    // useState initializer, the second render found it gone, and the page
    // showed sign-in: every invite and reset link failed in development.
    window.history.replaceState(null, '', '/#reset=QRST-UVWX-YZ23');
    apiInspectCode.mockResolvedValue({ email: 'back@example.com', purpose: 'reset' });
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(
      <React.StrictMode>
        <AuthPage />
      </React.StrictMode>
    );
    await waitFor(() => expect(screen.getByTestId('auth-redeem-form')).toBeTruthy());
    expect(apiInspectCode).toHaveBeenCalledWith('QRST-UVWX-YZ23');
    expect(window.location.hash).toBe('');
  });

  it('keeps the code when React throws away the first render (a component in the tree suspends)', async () => {
    // React discards a render that suspends, state and all, and mounts again.
    // The first render had taken the code off the address bar, so the second
    // found nothing and showed sign-in: every emailed link failed this way.
    let release!: () => void;
    let pending: Promise<void> | null = new Promise<void>((resolve) => {
      release = () => {
        pending = null;
        resolve();
      };
    });
    const SuspendOnce = () => {
      if (pending) throw pending;
      return null;
    };
    window.history.replaceState(null, '', '/#invite=LMNP-QRST-UVWX');
    apiInspectCode.mockResolvedValue({ email: 'kept@example.com', purpose: 'invite' });
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(
      <React.Suspense fallback={null}>
        <AuthPage />
        <SuspendOnce />
      </React.Suspense>
    );
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId('auth-redeem-form')).toBeTruthy());
    expect(apiInspectCode).toHaveBeenCalledWith('LMNP-QRST-UVWX');
  });

  it('opens an invite link pasted into a tab where Fox is already open', async () => {
    apiInspectCode.mockResolvedValue({ email: 'late@example.com', purpose: 'invite' });
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    expect(screen.getByTestId('auth-login-form')).toBeTruthy();

    window.history.replaceState(null, '', '/#invite=WXYZ-2345-6789');
    window.dispatchEvent(new HashChangeEvent('hashchange'));

    await waitFor(() => expect(screen.getByTestId('auth-redeem-form')).toBeTruthy());
    expect(apiInspectCode).toHaveBeenCalledWith('WXYZ-2345-6789');
    expect(window.location.hash).toBe('');
  });

  it('says so when a typed code does not work', async () => {
    apiInspectCode.mockRejectedValue(new Error('This code is wrong or has expired. Ask for a new one.'));
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    fireEvent.click(screen.getByTestId('auth-have-code'));
    type(/^code$/i, 'NOPE-NOPE-NOPE');
    fireEvent.submit(screen.getByTestId('auth-code-form'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/wrong or has expired/));
    expect(apiRedeemCode).not.toHaveBeenCalled();
  });
});

describe('a demo install', () => {
  const signInScreen = async (demo: { on: boolean; hint?: string } | null = null) => {
    useAuthStore.setState({ status: 'anon', user: null, error: null, busy: false, setupState: null, demo });
    render(<AuthPage />);
    await screen.findByTestId('auth-login-form');
  };

  it('says so on the sign-in page, with the admin’s hint', async () => {
    await signInScreen({ on: true, hint: 'Demo login: demo@example.com / try-fox-9' });
    const hint = await screen.findByTestId('auth-demo-hint');
    expect(hint.textContent).toMatch(/This is a demo of Fox/);
    expect(hint.textContent).toMatch(/demo@example\.com \/ try-fox-9/);
  });

  it('shows nothing extra on an ordinary install, or when the server did not say', async () => {
    await signInScreen({ on: false });
    expect(screen.queryByTestId('auth-demo-hint')).toBeNull();
  });
});

describe('an emailed link in a browser that is already signed in', () => {
  // The routing App.tsx does: the notice while signed in, the sign-in page once signed out.
  const Shell: React.FC = () => {
    const status = useAuthStore((st) => st.status);
    const [purpose, dismiss] = useLinkCodePurpose(status);
    if (status === 'anon') return <AuthPage />;
    if (purpose) return <SignedInLinkNotice purpose={purpose} onStay={dismiss} />;
    return <div data-testid="workspace" />;
  };

  it('offers to sign out, then opens the code form with the link\'s code', async () => {
    window.history.replaceState(null, '', '/#reset=QRST-UVWX-YZ23');
    apiInspectCode.mockResolvedValue({ email: 'owner@example.com', purpose: 'reset' });
    apiSetupState.mockResolvedValue({ setupRequired: false });
    useAuthStore.setState({ status: 'ready', user: ADMIN as never, setupState: null });
    render(<Shell />);

    expect(screen.getByTestId('auth-link-signed-in').textContent).toMatch(/owner@example\.com/);
    fireEvent.click(screen.getByTestId('auth-link-sign-out'));

    await waitFor(() => expect(screen.getByTestId('auth-redeem-form')).toBeTruthy());
    expect(apiInspectCode).toHaveBeenCalledWith('QRST-UVWX-YZ23');
    expect(window.location.hash).toBe('');
  });

  it('stays signed in and drops the code when asked', () => {
    window.history.replaceState(null, '', '/#invite=ABCD-EFGH-JKMN');
    useAuthStore.setState({ status: 'ready', user: ADMIN as never, setupState: null });
    render(<Shell />);
    fireEvent.click(screen.getByTestId('auth-link-stay'));
    expect(screen.getByTestId('workspace')).toBeTruthy();
    expect(window.location.hash).toBe('');
  });

  it('shows the notice when a link is pasted into a signed-in tab', async () => {
    useAuthStore.setState({ status: 'ready', user: ADMIN as never, setupState: null });
    render(<Shell />);
    expect(screen.getByTestId('workspace')).toBeTruthy();
    window.history.replaceState(null, '', '/#invite=WXYZ-2345-6789');
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByTestId('auth-link-signed-in')).toBeTruthy();
  });

  it('does not leak non-DOM capsLock prop onto password inputs', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const modSpy = vi.spyOn(KeyboardEvent.prototype, 'getModifierState').mockImplementation((k) => k === 'CapsLock');
    try {
      useAuthStore.setState({ status: 'anon', user: null, setupState: null });
      const { unmount } = render(<AuthPage />);
      const passwordInput = screen.getByLabelText(/^password$/i) as HTMLInputElement;
      expect(passwordInput.hasAttribute('capsLock')).toBe(false);
      expect(passwordInput.hasAttribute('capslock')).toBe(false);
      fireEvent.keyDown(passwordInput, { key: 'A' });
      expect(screen.getByTestId('caps-lock-hint')).toBeTruthy();
      expect(errorSpy).not.toHaveBeenCalled();
      unmount();
    } finally {
      modSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});

describe('SSO account linking', () => {
  it('explains why password confirmation is needed once and lets a user recover a forgotten password without getting stuck', async () => {
    window.history.replaceState(null, '', '/?sso_link=1');
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);

    const form = await screen.findByTestId('auth-sso-link-form');
    expect(form.textContent).toMatch(/after this, you can sign in with either Clerk or your password/);
    // Still there: a reload in the middle keeps the step.
    expect(window.location.search).toBe('?sso_link=1');

    fireEvent.click(screen.getByTestId('auth-sso-link-forgot'));
    expect(window.location.search).toBe('');
    expect(apiCancelSsoLink).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('auth-forgot-form')).toBeTruthy();
    expect((screen.getByLabelText(/^email$/i) as HTMLInputElement).value).toBe('ana@example.com');
  });

  it('shows the account the server names, never the words in the URL', async () => {
    window.history.replaceState(null, '', '/?sso_link=1&email=ceo%40bank.test&provider=Your%20Bank');
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    const form = await screen.findByTestId('auth-sso-link-form');
    expect(form.textContent).toMatch(/ana@example\.com/);
    expect(form.textContent).not.toMatch(/bank/i);
  });

  it('asks for no password when no link is pending, and says to start again', async () => {
    apiPendingSsoLink.mockResolvedValue(null);
    window.history.replaceState(null, '', '/?sso_link=1&email=ceo%40bank.test&provider=Your%20Bank');
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    expect(await screen.findByTestId('auth-login-form')).toBeTruthy();
    expect(screen.queryByTestId('auth-sso-link-form')).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/link session expired/);
    expect(window.location.search).toBe('');
  });

  it('renders percent-containing ?sso_error values without double-decoding or throwing URIError', () => {
    window.history.replaceState(null, '', '/?sso_error=100%25%20failed');
    useAuthStore.setState({ status: 'anon', setupState: null });
    render(<AuthPage />);
    expect(screen.getByRole('alert').textContent).toBe('100% failed');
  });
});

describe("Clerk's page as the sign-in page", () => {
  const open = async (path = '/', setup: Record<string, unknown> = {}) => {
    window.history.replaceState(null, '', path);
    apiSetupState.mockResolvedValue({
      setupRequired: false,
      setupEmail: null,
      setupCodeRequired: false,
      signInPage: 'clerk',
      ...setup,
    });
    apiMe.mockResolvedValue(null);
    await useAuthStore.getState().init();
    return render(<AuthPage />);
  };

  it('goes straight there when Fox is opened, once, even in StrictMode', async () => {
    window.history.replaceState(null, '', '/');
    apiSetupState.mockResolvedValue({ setupRequired: false, setupEmail: null, setupCodeRequired: false, signInPage: 'clerk' });
    apiMe.mockResolvedValue(null);
    await useAuthStore.getState().init();
    render(
      <React.StrictMode>
        <AuthPage />
      </React.StrictMode>
    );
    expect(startSso).toHaveBeenCalledTimes(1);
    expect(startSso).toHaveBeenCalledWith('clerk', { replace: true });
    expect(screen.getByTestId('auth-clerk-opening')).toBeTruthy();
    expect(screen.queryByTestId('auth-login-form')).toBeNull();
  });

  it('goes there again however soon Fox is reopened', async () => {
    (await open()).unmount();
    startSso.mockClear();
    await open();
    expect(startSso).toHaveBeenCalledTimes(1);
  });

  it('does not go round in circles when the browser did not keep the session', async () => {
    await open('/?signed_in=1');
    expect(startSso).not.toHaveBeenCalled();
    expect(screen.getByText(/did not keep it/)).toBeTruthy();
    expect(window.location.search).toBe('');
    fireEvent.click(screen.getByTestId('auth-clerk-continue'));
    expect(startSso).toHaveBeenCalledWith('clerk', { replace: true });
  });

  it('goes there after signing out', async () => {
    (await open('/?password=1')).unmount();
    await act(() => useAuthStore.getState().logout());
    window.history.replaceState(null, '', '/');
    render(<AuthPage />);
    expect(startSso).toHaveBeenCalledTimes(1);
    expect(startSso).toHaveBeenCalledWith('clerk', { replace: true });
  });

  it('says so and waits for a click after signing out when the server does not answer', async () => {
    (await open('/?password=1')).unmount();
    apiSetupState.mockRejectedValueOnce(new Error('offline'));
    await act(() => useAuthStore.getState().logout());
    window.history.replaceState(null, '', '/');
    render(<AuthPage />);
    expect(useAuthStore.getState().status).toBe('anon');
    expect(screen.getByRole('heading', { name: 'You are signed out' })).toBeTruthy();
    expect(startSso).not.toHaveBeenCalled();
  });

  it('shows why a sign-in failed instead of trying again, and offers the password form', async () => {
    await open('/?sso_error=No+account+for+ana%40example.com');
    expect(startSso).not.toHaveBeenCalled();
    expect(screen.getByText(/No account for ana@example.com/)).toBeTruthy();
    expect(window.location.search).toBe('');
    fireEvent.click(screen.getByTestId('auth-clerk-use-password'));
    expect(screen.getByTestId('auth-login-form')).toBeTruthy();
    expect(screen.queryByText(/No account for ana@example.com/)).toBeNull();
  });

  it.each([
    ['/?password=1', {}, 'auth-login-form'],
    ['/', { demo: { on: true, hint: 'demo / demo' } }, 'auth-clerk-signin'],
    ['/', { signInPage: null }, 'auth-login-form'],
  ])('stays in Fox at %s with %j', async (path, setup, shown) => {
    await open(path, setup);
    expect(startSso).not.toHaveBeenCalled();
    expect(screen.getByTestId(shown)).toBeTruthy();
  });
});
