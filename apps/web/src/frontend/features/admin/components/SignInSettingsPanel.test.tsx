/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → Sign-in. Secrets are write-only: an empty secret on save keeps the
 * stored one, and what the server environment sets cannot be edited here.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiSignInSettings = vi.fn();
const apiSaveSsoProvider = vi.fn();
const apiSaveMailSettings = vi.fn();
const apiSaveDemoMode = vi.fn();
const apiSetGoogleCloudAtSignIn = vi.fn();
const apiSaveSsoAutoProvision = vi.fn();
const apiSetClerkSignInPage = vi.fn();
const apiSetSelfRegistration = vi.fn();

vi.mock('@/shared/api/authApi', () => ({
  apiSignInSettings: (...a: unknown[]) => apiSignInSettings(...a),
  apiSaveSsoProvider: (...a: unknown[]) => apiSaveSsoProvider(...a),
  apiSaveMailSettings: (...a: unknown[]) => apiSaveMailSettings(...a),
  apiRemoveSsoProvider: vi.fn(),
  apiRemoveMailSettings: vi.fn(),
  apiSavePublicUrl: vi.fn(),
  apiSendTestEmail: vi.fn(),
  apiSaveDemoMode: (...a: unknown[]) => apiSaveDemoMode(...a),
  apiSetGoogleCloudAtSignIn: (...a: unknown[]) => apiSetGoogleCloudAtSignIn(...a),
  apiSaveSsoAutoProvision: (...a: unknown[]) => apiSaveSsoAutoProvision(...a),
  apiSetClerkSignInPage: (...a: unknown[]) => apiSetClerkSignInPage(...a),
  apiSetSelfRegistration: (...a: unknown[]) => apiSetSelfRegistration(...a),
}));

import { SignInSettingsPanel } from './SignInSettingsPanel';

const provider = (id: string, label: string, extra: object = {}) => ({
  id,
  label,
  configured: false,
  source: null,
  clientId: '',
  hasSecret: false,
  redirectUri: `https://fox.example.com/api/auth/sso/${id}/callback`,
  ...extra,
});

beforeEach(() => {
  apiSignInSettings.mockReset();
  apiSaveSsoProvider.mockReset().mockResolvedValue(undefined);
  apiSaveMailSettings.mockReset().mockResolvedValue(undefined);
  apiSignInSettings.mockResolvedValue({
    publicUrl: 'https://fox.example.com',
    publicUrlSource: 'app',
    providers: [
      provider('google', 'Google', { configured: true, source: 'env', clientId: 'env-id', hasSecret: true }),
      provider('microsoft', 'Microsoft', { tenant: '' }),
      provider('github', 'GitHub', { configured: true, source: 'app', clientId: 'gh', hasSecret: true }),
      provider('clerk', 'Clerk', { issuer: '' }),
    ],
    mail: { configured: false, source: null, host: '', port: 587, security: 'starttls', username: '', hasPassword: false, from: '' },
    demo: { on: false, hint: '' },
    googleCloud: { enabled: false, source: null, dedicatedClient: false },
    autoProvision: { enabled: false, allowedDomains: [], source: null },
    enterpriseSso: true,
    clerkSignInPage: { enabled: false, source: null, builtIn: true, works: true },
    selfRegistration: { enabled: true, source: null, defaultRole: 'viewer', roleSource: null },
  });
  apiSaveDemoMode.mockReset().mockResolvedValue(undefined);
  apiSetGoogleCloudAtSignIn.mockReset().mockResolvedValue(undefined);
  apiSaveSsoAutoProvision.mockReset().mockResolvedValue(undefined);
  apiSetClerkSignInPage.mockReset().mockResolvedValue(undefined);
  apiSetSelfRegistration.mockReset().mockResolvedValue(undefined);
});

describe('sign-in settings', () => {
  it('shows each provider with its redirect URL, and locks what the server environment sets', async () => {
    render(<SignInSettingsPanel />);
    const google = await screen.findByTestId('sign-in-provider-google');
    expect(google.textContent).toMatch(/server env/i);
    expect((screen.getByLabelText('Client ID', { selector: '#sso-google-client' }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('sign-in-provider-github').textContent).toContain(
      'https://fox.example.com/api/auth/sso/github/callback'
    );
  });

  it('keeps a stored secret when saved with the secret field empty', async () => {
    render(<SignInSettingsPanel />);
    const github = await screen.findByTestId('sign-in-provider-github');
    fireEvent.change(screen.getByLabelText('Client ID', { selector: '#sso-github-client' }), { target: { value: 'gh-2' } });
    fireEvent.click(github.querySelector('button.accent-grad')!);
    await waitFor(() => expect(apiSaveSsoProvider).toHaveBeenCalledWith('github', { clientId: 'gh-2' }));
  });

  it('fills a relay preset and saves email settings', async () => {
    render(<SignInSettingsPanel />);
    await screen.findByTestId('sign-in-mail');
    fireEvent.click(screen.getByRole('button', { name: 'Hostinger' }));
    expect((screen.getByLabelText(/smtp host/i) as HTMLInputElement).value).toBe('smtp.hostinger.com');
    expect((screen.getByLabelText(/^port$/i) as HTMLInputElement).value).toBe('465');
    fireEvent.change(screen.getByLabelText(/^username$/i), { target: { value: 'me@example.com' } });
    fireEvent.change(screen.getByLabelText(/send as/i), { target: { value: 'Fox <me@example.com>' } });
    fireEvent.click(screen.getByTestId('sign-in-mail').querySelector('button.accent-grad')!);
    await waitFor(() =>
      expect(apiSaveMailSettings).toHaveBeenCalledWith({
        host: 'smtp.hostinger.com',
        port: 465,
        security: 'tls',
        username: 'me@example.com',
        from: 'Fox <me@example.com>',
      })
    );
  });

});

describe('SignInSettingsPanel · demo mode', () => {
  it('turns on connecting Google Cloud at Google sign-in from the Google card, saying what it does', async () => {
    render(<SignInSettingsPanel />);
    const google = await screen.findByTestId('sign-in-provider-google');
    const section = screen.getByTestId('sign-in-google-cloud');
    expect(google.contains(section)).toBe(true);
    expect(screen.queryByTestId('sign-in-provider-github')!.contains(section)).toBe(false);
    expect(section.textContent).toMatch(/personal workspace/);
    expect(section.textContent).toMatch(/never replaced/);
    // This install has its own Google app here, so no note about needing one.
    expect(section.textContent).not.toMatch(/Needs this install/);
    expect(screen.queryByTestId('sign-in-google-cloud-dedicated')).toBeNull();
    const toggle = screen.getByTestId('sign-in-google-cloud-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(apiSetGoogleCloudAtSignIn).toHaveBeenCalledWith(true));
  });

  it('shows the Google Cloud setting read-only when the server sets it', async () => {
    apiSignInSettings.mockResolvedValue({
      ...(await apiSignInSettings()),
      providers: [provider('google', 'Google')],
      googleCloud: { enabled: true, source: 'env', dedicatedClient: true },
    });
    render(<SignInSettingsPanel />);
    const section = await screen.findByTestId('sign-in-google-cloud');
    expect(screen.queryByTestId('sign-in-google-cloud-toggle')).toBeNull();
    expect(section.textContent).toMatch(/on \(SSO_GOOGLE_CONNECT_GCP\)/);
    // No Google app of its own yet.
    expect(section.textContent).toMatch(/Needs this install’s own Google app/);
    // A dedicated Google Cloud client on the server: the switch does nothing, and the card says why.
    expect(screen.getByTestId('sign-in-google-cloud-dedicated').textContent).toMatch(/GCP_OAUTH_CLIENT_ID/);
  });

  it('turns demo mode on, and saves the sign-in hint on its own', async () => {
    render(<SignInSettingsPanel />);
    const toggle = (await screen.findByTestId('sign-in-demo-toggle')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(apiSaveDemoMode).toHaveBeenCalledWith({ on: true }));

    const save = screen.getByTestId('sign-in-demo-save') as HTMLButtonElement;
    // Nothing to save until the hint differs from the stored one.
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('sign-in-demo-hint'), { target: { value: 'Demo login: demo@x.com / try-fox' } });
    fireEvent.click(save);
    await waitFor(() => expect(apiSaveDemoMode).toHaveBeenCalledWith({ hint: 'Demo login: demo@x.com / try-fox' }));
  });
});

describe('SignInSettingsPanel · Clerk OIDC & SSO auto-provisioning', () => {
  it('guides Clerk OAuth setup and warns inline when pk_/sk_ API keys are pasted instead of OAuth credentials', async () => {
    render(<SignInSettingsPanel />);
    const clerk = await screen.findByTestId('sign-in-provider-clerk');
    expect(clerk.textContent).toMatch(/Redirect URIs/);
    expect(clerk.textContent).toMatch(/Add URI/);
    expect(clerk.textContent).toMatch(/Discovery URL/);
    expect(screen.queryByTestId('sign-in-clerk-api-key-hint')).toBeNull();

    const clientInput = screen.getByTestId('sign-in-provider-client-id-clerk');
    const secretInput = screen.getByTestId('sign-in-provider-secret-clerk');
    const issuerInput = screen.getByTestId('sign-in-clerk-issuer');

    fireEvent.change(clientInput, { target: { value: 'pk_test_mistaken_publishable_key' } });
    const hint = screen.getByTestId('sign-in-clerk-api-key-hint');
    expect(hint.getAttribute('role')).toBe('status');
    expect(hint.textContent).toMatch(/Configure → OAuth applications/);

    // Replacing Client ID with an OAuth client ID clears the hint; pasting sk_live_ into secret triggers it again.
    fireEvent.change(clientInput, { target: { value: 'clerk_oauth_client_123' } });
    expect(screen.queryByTestId('sign-in-clerk-api-key-hint')).toBeNull();

    fireEvent.change(secretInput, { target: { value: 'sk_live_mistaken_secret_key' } });
    expect(screen.getByTestId('sign-in-clerk-api-key-hint')).toBeTruthy();

    fireEvent.change(secretInput, { target: { value: 'clerk_oauth_secret_456' } });
    expect(screen.queryByTestId('sign-in-clerk-api-key-hint')).toBeNull();

    fireEvent.change(issuerInput, {
      target: { value: 'https://acme.clerk.accounts.dev/.well-known/openid-configuration' },
    });
    fireEvent.click(screen.getByTestId('sign-in-provider-save-clerk'));
    await waitFor(() =>
      expect(apiSaveSsoProvider).toHaveBeenCalledWith('clerk', {
        clientId: 'clerk_oauth_client_123',
        clientSecret: 'clerk_oauth_secret_456',
        issuer: 'https://acme.clerk.accounts.dev/.well-known/openid-configuration',
      })
    );
  });

  it('turns on Google, GitHub, Microsoft and email with one switch and no keys', async () => {
    render(<SignInSettingsPanel />);
    fireEvent.click(await screen.findByTestId('sign-in-clerk-page-toggle'));
    await waitFor(() => expect(apiSetClerkSignInPage).toHaveBeenCalledWith(true));
  });

  it('folds away general settings, and sign-in apps of your own as Enterprise SSO', async () => {
    render(<SignInSettingsPanel />);
    const advanced = (await screen.findByTestId('sign-in-advanced')) as HTMLDetailsElement;
    const enterprise = screen.getByTestId('sign-in-enterprise') as HTMLDetailsElement;
    expect([advanced.open, enterprise.open]).toEqual([false, false]);
    for (const id of ['sign-in-mail', 'sign-in-public-url', 'sign-in-demo']) {
      expect(advanced.contains(screen.getByTestId(id))).toBe(true);
    }
    for (const id of ['sign-in-provider-google', 'sign-in-provider-clerk']) {
      expect(enterprise.contains(screen.getByTestId(id))).toBe(true);
    }
  });

  it('never mentions Enterprise in other editions, and keeps what is already set up', async () => {
    const state = await apiSignInSettings();
    apiSignInSettings.mockResolvedValue({ ...state, enterpriseSso: false });
    const first = render(<SignInSettingsPanel />);
    const own = await screen.findByTestId('sign-in-enterprise');
    expect(own.textContent).toContain('Sign-in already set up');
    expect(document.body.textContent).not.toMatch(/enterprise/i);
    // Google and GitHub are in use here; Microsoft and Clerk are not.
    expect(screen.getByTestId('sign-in-provider-google')).toBeTruthy();
    expect(screen.getByTestId('sign-in-provider-github')).toBeTruthy();
    for (const id of ['sign-in-provider-microsoft', 'sign-in-provider-clerk']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    first.unmount();

    apiSignInSettings.mockResolvedValue({ ...state, enterpriseSso: false, providers: [provider('google', 'Google')] });
    render(<SignInSettingsPanel />);
    await screen.findByTestId('sign-in-easy');
    expect(screen.queryByTestId('sign-in-enterprise')).toBeNull();
    expect(document.body.textContent).not.toMatch(/enterprise/i);
  });

  it('says why the switch is off limits at an address the built-in sign-in cannot return to', async () => {
    apiSignInSettings.mockResolvedValue({
      ...(await apiSignInSettings()),
      clerkSignInPage: { enabled: false, source: null, builtIn: true, works: false },
    });
    render(<SignInSettingsPanel />);
    expect(((await screen.findByTestId('sign-in-clerk-page-toggle')) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId('sign-in-easy').textContent).toMatch(/Not available at this address\. Add your own Clerk app/);
  });

  it('does not point at Enterprise from there in other editions', async () => {
    apiSignInSettings.mockResolvedValue({
      ...(await apiSignInSettings()),
      enterpriseSso: false,
      clerkSignInPage: { enabled: false, source: null, builtIn: true, works: false },
    });
    render(<SignInSettingsPanel />);
    const easy = await screen.findByTestId('sign-in-easy');
    expect(easy.textContent).toMatch(/Not available at this address\.$/);
  });

  it('toggles opt-in SSO auto-provisioning and saves parsed allowed email domains', async () => {
    render(<SignInSettingsPanel />);
    const section = await screen.findByTestId('sign-in-auto-provision');
    expect(section.textContent).toMatch(/Viewer/);

    const toggle = screen.getByTestId('sign-in-auto-provision-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    // Nobody named yet, so there is nothing to turn on.
    expect(toggle.disabled).toBe(true);

    const saveBtn = screen.getByTestId('sign-in-auto-provision-save') as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    const domainsInput = screen.getByTestId('sign-in-auto-provision-domains');
    fireEvent.change(domainsInput, { target: { value: ' acme.com , acme.io ,  ' } });
    expect(saveBtn.disabled).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() =>
      expect(apiSaveSsoAutoProvision).toHaveBeenCalledWith({
        allowedDomains: ['acme.com', 'acme.io'],
      })
    );
    expect(screen.queryByTestId('sign-in-auto-provision-any-warning')).toBeNull();

    fireEvent.change(domainsInput, { target: { value: 'acme.com' } });
    expect(toggle.disabled).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(apiSaveSsoAutoProvision).toHaveBeenCalledWith({ enabled: true, allowedDomains: ['acme.com'] })
    );
  });

  it('warns that * lets anyone in', async () => {
    render(<SignInSettingsPanel />);
    fireEvent.change(await screen.findByTestId('sign-in-auto-provision-domains'), { target: { value: '*' } });
    expect(screen.getByTestId('sign-in-auto-provision-any-warning').textContent).toMatch(/Anyone who can sign in/);
  });

  it('shows SSO auto-provisioning read-only when configured via server environment variables', async () => {
    apiSignInSettings.mockResolvedValue({
      ...(await apiSignInSettings()),
      autoProvision: { enabled: true, allowedDomains: ['acme.com', 'acme.io'], source: 'env' },
    });
    render(<SignInSettingsPanel />);
    const section = await screen.findByTestId('sign-in-auto-provision');
    expect(screen.queryByTestId('sign-in-auto-provision-toggle')).toBeNull();
    expect(screen.queryByTestId('sign-in-auto-provision-domains')).toBeNull();
    expect(section.textContent).toMatch(/acme\.com, acme\.io/);
    expect(section.textContent).toMatch(/SSO_AUTO_PROVISION \/ SSO_ALLOWED_DOMAINS/);
  });

  it('syncs normalized Clerk issuer after save and preserves typed secret when save fails', async () => {
    const initial = await apiSignInSettings();
    const afterSave = {
      ...initial,
      providers: initial.providers.map((p: { id: string }) =>
        p.id === 'clerk'
          ? {
              ...p,
              configured: true,
              source: 'app',
              clientId: 'clerk_oauth_client_123',
              hasSecret: true,
              issuer: 'https://acme.clerk.accounts.dev',
            }
          : p
      ),
    };
    apiSignInSettings.mockResolvedValueOnce(initial).mockResolvedValueOnce(afterSave);

    render(<SignInSettingsPanel />);
    await screen.findByTestId('sign-in-provider-clerk');

    const clientInput = screen.getByTestId('sign-in-provider-client-id-clerk') as HTMLInputElement;
    const secretInput = screen.getByTestId('sign-in-provider-secret-clerk') as HTMLInputElement;
    const issuerInput = screen.getByTestId('sign-in-clerk-issuer') as HTMLInputElement;

    // 1. Failed save must preserve the typed secret so the admin does not have to re-paste it.
    apiSaveSsoProvider.mockRejectedValueOnce(new Error('Issuer URL must start with https://.'));
    fireEvent.change(clientInput, { target: { value: 'clerk_oauth_client_123' } });
    fireEvent.change(secretInput, { target: { value: 'clerk_oauth_secret_456' } });
    fireEvent.change(issuerInput, { target: { value: 'http://bad.example.com' } });
    fireEvent.click(screen.getByTestId('sign-in-provider-save-clerk'));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Issuer URL must start with https://.'));
    expect(secretInput.value).toBe('clerk_oauth_secret_456');

    // 2. Successful save clears secret and syncs the server-normalized issuer URL back into the input.
    apiSaveSsoProvider.mockResolvedValueOnce(undefined);
    fireEvent.change(issuerInput, {
      target: { value: 'https://acme.clerk.accounts.dev/.well-known/openid-configuration' },
    });
    fireEvent.click(screen.getByTestId('sign-in-provider-save-clerk'));

    await waitFor(() => expect(issuerInput.value).toBe('https://acme.clerk.accounts.dev'));
    expect(secretInput.value).toBe('');
  });

  it('toggles email & password self-registration, changes default role with admin warning, and respects env locks', async () => {
    const first = render(<SignInSettingsPanel />);
    const toggle = (await screen.findByTestId('admin-signin-self-registration')) as HTMLInputElement;
    const roleSelect = screen.getByTestId('admin-signin-self-registration-role') as HTMLSelectElement;
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    expect(roleSelect.value).toBe('viewer');
    expect(screen.queryByTestId('admin-signin-self-registration-role-warning')).toBeNull();
    expect(screen.getByTestId('sign-in-self-registration').textContent).toMatch(/On by default/i);
    expect(screen.getByTestId('sign-in-self-registration').textContent).toMatch(/Viewer/);

    fireEvent.click(toggle);
    await waitFor(() => expect(apiSetSelfRegistration).toHaveBeenCalledWith({ enabled: false }));

    fireEvent.change(roleSelect, { target: { value: 'admin' } });
    await waitFor(() => expect(apiSetSelfRegistration).toHaveBeenCalledWith({ defaultRole: 'admin' }));
    first.unmount();

    apiSignInSettings.mockResolvedValue({
      ...(await apiSignInSettings()),
      selfRegistration: { enabled: true, source: 'env', defaultRole: 'admin', roleSource: 'env' },
    });
    render(<SignInSettingsPanel />);
    const lockedToggle = (await screen.findByTestId('admin-signin-self-registration')) as HTMLInputElement;
    const lockedRole = screen.getByTestId('admin-signin-self-registration-role') as HTMLSelectElement;
    expect(lockedToggle.checked).toBe(true);
    expect(lockedToggle.disabled).toBe(true);
    expect(lockedRole.value).toBe('admin');
    expect(lockedRole.disabled).toBe(true);
    expect(screen.getByTestId('admin-signin-self-registration-role-warning').textContent).toMatch(/Security warning/i);
    expect(screen.getByTestId('sign-in-self-registration').textContent).toMatch(/FOX_SELF_REGISTRATION/);
    expect(screen.getByTestId('sign-in-self-registration').textContent).toMatch(/FOX_SELF_REGISTRATION_ROLE/);
  });

  it('normalizes case, leading @, and duplicates in allowed domains so Save domains is not stuck enabled', async () => {
    const initial = await apiSignInSettings();
    apiSignInSettings.mockResolvedValue({
      ...initial,
      autoProvision: { enabled: true, allowedDomains: ['acme.com'], source: 'app' },
    });
    render(<SignInSettingsPanel />);
    const domainsInput = (await screen.findByTestId('sign-in-auto-provision-domains')) as HTMLInputElement;
    const saveBtn = screen.getByTestId('sign-in-auto-provision-save') as HTMLButtonElement;

    expect(saveBtn.disabled).toBe(true);
    // Case/leading-@/duplicate-only edit matches stored 'acme.com' -> stays clean
    fireEvent.change(domainsInput, { target: { value: ' @ACME.COM , acme.com ' } });
    expect(saveBtn.disabled).toBe(true);
  });
});
