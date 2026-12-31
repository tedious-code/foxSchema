/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Sign-in settings: SSO providers and email, from the environment or the
 * admin screen. Secrets are stored encrypted and never read back out; the
 * environment wins and cannot be changed from the screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

import {
  defaultClerkAddressError,
  assertPublicOidcHost,
  isPrivateOrReservedIp,
  normalizeAllowedDomains,
  normalizeIssuerUrl,
  normalizePublicUrl,
  SignInSettings,
} from './sign-in-settings.service';
import { getStore } from '../../database/store';

const ENV_KEYS = [
  'SSO_GOOGLE_CLIENT_ID',
  'SSO_GOOGLE_CLIENT_SECRET',
  'SSO_CLERK_CLIENT_ID',
  'SSO_CLERK_CLIENT_SECRET',
  'SSO_CLERK_ISSUER',
  'SSO_AUTO_PROVISION',
  'SSO_ALLOWED_DOMAINS',
  'FOX_SELF_REGISTRATION',
  'FOX_SELF_REGISTRATION_ROLE',
  'FOX_ALLOW_LOCAL_ISSUER',
  'NODE_ENV',
  'SMTP_HOST',
  'SMTP_FROM',
  'SMTP_PORT',
  'SMTP_SECURITY',
  'APP_PUBLIC_URL',
  'SSO_REDIRECT_BASE',
  'SSO_GOOGLE_CONNECT_GCP',
  'GCP_OAUTH_CLIENT_ID',
  'GCP_OAUTH_CLIENT_SECRET',
];
const saved: Record<string, string | undefined> = {};
const settings = new SignInSettings();

beforeEach(async () => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  const store = await getStore();
  await store.run(`DELETE FROM app_settings WHERE "key" LIKE 'auth.%'`);
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('SSO providers', () => {
  it('stores a provider from the screen, encrypted, and never shows its secret again', async () => {
    expect((await settings.providers()).map((p) => p.id)).toEqual(['clerk']); // Fox's own
    await settings.saveProvider('github', { clientId: 'gh-id', clientSecret: 'gh-very-secret' });

    const github = await settings.provider('github');
    expect(github).toMatchObject({ clientId: 'gh-id', clientSecret: 'gh-very-secret', source: 'app' });

    const raw = await (await getStore()).get<{ value: string }>(
      `SELECT "value" FROM app_settings WHERE "key" = 'auth.sso.github'`
    );
    expect(raw?.value).not.toContain('gh-very-secret');
    expect(JSON.stringify(await settings.summary())).not.toContain('gh-very-secret');

    // Saving without a secret keeps the one stored.
    await settings.saveProvider('github', { clientId: 'gh-id-2' });
    expect(await settings.provider('github')).toMatchObject({ clientId: 'gh-id-2', clientSecret: 'gh-very-secret' });

    await settings.removeProvider('github');
    expect(await settings.provider('github')).toBeNull();
  });

  it('prefers the environment, and refuses to edit what it sets', async () => {
    process.env.SSO_GOOGLE_CLIENT_ID = 'env-id';
    process.env.SSO_GOOGLE_CLIENT_SECRET = 'env-secret';
    expect(await settings.provider('google')).toMatchObject({ clientId: 'env-id', source: 'env' });
    await expect(settings.saveProvider('google', { clientId: 'x', clientSecret: 'y' })).rejects.toThrow(
      /environment variables/
    );
  });

  it('needs a secret the first time', async () => {
    await expect(settings.saveProvider('google', { clientId: 'id' })).rejects.toThrow(/secret is required/);
  });
});

describe('email', () => {
  it('stores the relay with its password encrypted', async () => {
    expect(await settings.mail()).toBeNull();
    await settings.saveMail({
      host: 'smtp.example.com',
      port: 587,
      security: 'starttls',
      username: 'fox',
      password: 'smtp-secret',
      from: 'Fox <fox@example.com>',
    });
    expect((await settings.mail())?.smtp).toMatchObject({ host: 'smtp.example.com', password: 'smtp-secret' });
    const summary = await settings.summary();
    expect(summary.mail).toMatchObject({ configured: true, hasPassword: true, source: 'app' });
    expect(JSON.stringify(summary)).not.toContain('smtp-secret');
  });

  it('refuses a bad sender or port', async () => {
    await expect(settings.saveMail({ host: 'h', port: 587, from: 'not an address' })).rejects.toThrow(/Sender/);
    await expect(settings.saveMail({ host: 'h', port: 0, from: 'a@b.com' })).rejects.toThrow(/Port/);
  });

  it('takes TLS for port 465 when no security is given (Hostinger, and STARTTLS there never answers)', async () => {
    await settings.saveMail({ host: 'smtp.hostinger.com', port: 465, from: 'no-reply@example.com' });
    expect((await settings.mail())?.smtp).toMatchObject({ port: 465, security: 'tls' });
    await settings.saveMail({ host: 'smtp.example.com', port: 587, from: 'no-reply@example.com' });
    expect((await settings.mail())?.smtp).toMatchObject({ port: 587, security: 'starttls' });

    process.env.SMTP_HOST = 'smtp.hostinger.com';
    process.env.SMTP_FROM = 'no-reply@example.com';
    process.env.SMTP_PORT = '465';
    expect((await settings.mail())?.smtp).toMatchObject({ port: 465, security: 'tls', host: 'smtp.hostinger.com' });
  });

  it('refuses STARTTLS on port 465, which waits for a greeting that never comes', async () => {
    await expect(
      settings.saveMail({ host: 'smtp.hostinger.com', port: 465, security: 'starttls', from: 'a@b.com' })
    ).rejects.toThrow(/465/);
  });
});

describe('public URL', () => {
  it('keeps the origin and path, and refuses anything that is not a plain http(s) URL', () => {
    expect(normalizePublicUrl('https://fox.example.com/')).toBe('https://fox.example.com');
    expect(normalizePublicUrl('https://example.com/fox/')).toBe('https://example.com/fox');
    expect(normalizePublicUrl('')).toBe('');
    expect(() => normalizePublicUrl('javascript:alert(1)')).toThrow(/https/);
    expect(() => normalizePublicUrl('https://user:pw@fox.example.com')).toThrow(/user name/);
    expect(() => normalizePublicUrl('fox.example.com')).toThrow(/full URL/);
  });

  it('comes from the environment first', async () => {
    await settings.savePublicUrl('https://screen.example.com');
    expect(await settings.publicUrl()).toEqual({ url: 'https://screen.example.com', source: 'app' });
    process.env.APP_PUBLIC_URL = 'https://env.example.com/';
    expect(await settings.publicUrl()).toEqual({ url: 'https://env.example.com', source: 'env' });
  });
});

describe('Google Cloud at Google sign-in', () => {
  it('is off until an admin turns it on, and shows in the summary', async () => {
    expect(await settings.googleCloudAtSignIn()).toEqual({ enabled: false, source: null, dedicatedClient: false });
    await settings.setGoogleCloudAtSignIn(true);
    expect(await settings.googleCloudAtSignIn()).toEqual({ enabled: true, source: 'app', dedicatedClient: false });
    expect((await settings.summary()).googleCloud).toEqual({ enabled: true, source: 'app', dedicatedClient: false });
    await settings.setGoogleCloudAtSignIn(false);
    expect(await settings.googleCloudAtSignIn()).toEqual({ enabled: false, source: 'app', dedicatedClient: false });
  });

  it('says when Google Cloud has a client of its own (GCP_OAUTH_CLIENT_ID and _SECRET)', async () => {
    process.env.GCP_OAUTH_CLIENT_ID = 'gcp.apps.googleusercontent.com';
    expect((await settings.googleCloudAtSignIn()).dedicatedClient).toBe(false);
    process.env.GCP_OAUTH_CLIENT_SECRET = 'gcp-secret';
    expect((await settings.googleCloudAtSignIn()).dedicatedClient).toBe(true);
  });

  it('follows SSO_GOOGLE_CONNECT_GCP when set, and then cannot be changed here', async () => {
    process.env.SSO_GOOGLE_CONNECT_GCP = 'on';
    expect(await settings.googleCloudAtSignIn()).toMatchObject({ enabled: true, source: 'env' });
    await expect(settings.setGoogleCloudAtSignIn(false)).rejects.toThrow(/SSO_GOOGLE_CONNECT_GCP/);
    process.env.SSO_GOOGLE_CONNECT_GCP = 'off';
    expect(await settings.googleCloudAtSignIn()).toMatchObject({ enabled: false, source: 'env' });
  });
});

describe('Clerk OAuth compatibility & SSRF hardening', () => {
  it('auto-normalizes Clerk Discovery and OAuth endpoint URLs to the base issuer URL', () => {
    const base = 'https://clerk.foxschema.com';
    expect(normalizeIssuerUrl(`${base}/.well-known/openid-configuration`)).toBe(base);
    expect(normalizeIssuerUrl(`${base}/.well-known/openid-configuration/`)).toBe(base);
    expect(normalizeIssuerUrl(`${base}/oauth/authorize`)).toBe(base);
    expect(normalizeIssuerUrl(`${base}/oauth/token`)).toBe(base);
    expect(normalizeIssuerUrl(`${base}/oauth/userinfo`)).toBe(base);
    expect(normalizeIssuerUrl(`${base}/oauth/token_info`)).toBe(base);
    expect(normalizeIssuerUrl('https://clerk.acme.com/custom/.well-known/openid-configuration')).toBe(
      'https://clerk.acme.com/custom'
    );
  });

  it('rejects query strings, fragments, internal hostnames, and private/reserved IPs', () => {
    expect(() => normalizeIssuerUrl('https://clerk.acme.com?foo=bar')).toThrow(/query string or fragment/i);
    expect(() => normalizeIssuerUrl('https://clerk.acme.com#frag')).toThrow(/query string or fragment/i);
    expect(() => normalizeIssuerUrl('https://idp.corp.local')).toThrow(/public hostname/i);
    expect(() => normalizeIssuerUrl('https://sso.svc.internal')).toThrow(/public hostname/i);
    expect(() => normalizeIssuerUrl('https://metadata.google.internal')).toThrow(/public hostname/i);

    const blockedIps = [
      '0.0.0.1',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.2',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.0.0.1',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '240.0.0.1',
      '[::]',
      '[::1]',
      '[::ffff:127.0.0.1]',
      '[::ffff:169.254.169.254]',
      '[fd12:3456::1]',
      '[fe80::1]',
      '[fec0::1]',
      '[ff02::1]',
      '[64:ff9b::10.0.0.1]',
      '[2002:a00:1::]',
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be private/reserved`).toBe(true);
      expect(() => normalizeIssuerUrl(`https://${ip}`), `expected https://${ip} to throw`).toThrow();
    }
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('allows localhost and 127.0.0.1 only outside production or when FOX_ALLOW_LOCAL_ISSUER=1', () => {
    process.env.NODE_ENV = 'development';
    expect(normalizeIssuerUrl('http://localhost:3000/oauth/authorize')).toBe('http://localhost:3000');
    expect(normalizeIssuerUrl('http://127.0.0.1:4000/')).toBe('http://127.0.0.1:4000');

    process.env.NODE_ENV = 'production';
    delete process.env.FOX_ALLOW_LOCAL_ISSUER;
    expect(() => normalizeIssuerUrl('http://localhost:3000')).toThrow(/not allowed in production/i);
    expect(() => normalizeIssuerUrl('https://localhost:3000')).toThrow(/not allowed in production/i);
    expect(() => normalizeIssuerUrl('https://127.0.0.1:3000')).toThrow(/not allowed in production/i);

    process.env.FOX_ALLOW_LOCAL_ISSUER = '1';
    expect(normalizeIssuerUrl('http://localhost:3000')).toBe('http://localhost:3000');
    expect(normalizeIssuerUrl('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
  });

  it('blocks DNS rebinding to private/metadata IPs via assertPublicOidcHost', async () => {
    await expect(
      assertPublicOidcHost('clerk.foxschema.com', async () => [{ address: '93.184.216.34' }])
    ).resolves.toBeUndefined();

    await expect(
      assertPublicOidcHost('rebind.attacker.test', async () => [
        { address: '93.184.216.34' },
        { address: '169.254.169.254' },
      ])
    ).rejects.toThrow(/private or reserved IP/i);

    await expect(assertPublicOidcHost('empty.attacker.test', async () => [])).rejects.toThrow(/Could not resolve/i);
    await expect(assertPublicOidcHost('metadata.google.internal', async () => [{ address: '93.184.216.34' }])).rejects.toThrow(
      /not a public hostname/i
    );
  });

  it('rejects Clerk pk_ and sk_ API keys in saveProvider with guidance to use OAuth credentials', async () => {
    for (const badId of ['pk_test_abc123', 'pk_live_abc123', 'sk_test_abc123', 'sk_live_abc123']) {
      await expect(
        settings.saveProvider('clerk', {
          clientId: badId,
          clientSecret: 'oauth_secret_valid',
          issuer: 'https://clerk.foxschema.com',
        })
      ).rejects.toThrow(/Clerk Dashboard → Configure → OAuth applications \(not pk_\/sk_ API keys\)/);
    }
    for (const badSecret of ['pk_test_abc123', 'pk_live_abc123', 'sk_test_abc123', 'sk_live_abc123']) {
      await expect(
        settings.saveProvider('clerk', {
          clientId: 'oauth_client_valid',
          clientSecret: badSecret,
          issuer: 'https://clerk.foxschema.com',
        })
      ).rejects.toThrow(/Clerk Dashboard → Configure → OAuth applications \(not pk_\/sk_ API keys\)/);
    }

    await settings.saveProvider('clerk', {
      clientId: 'oauth_client_valid',
      clientSecret: 'oauth_secret_valid',
      issuer: 'https://clerk.foxschema.com/.well-known/openid-configuration',
    });
    expect(await settings.provider('clerk')).toMatchObject({
      clientId: 'oauth_client_valid',
      issuer: 'https://clerk.foxschema.com',
    });
  });

  it('rejects trailing-dot FQDN internal/loopback hosts in normalizeIssuerUrl and assertPublicOidcHost', async () => {
    expect(() => normalizeIssuerUrl('https://metadata.google.internal.')).toThrow(/public hostname/i);
    await expect(
      assertPublicOidcHost('metadata.google.internal.', async () => [{ address: '93.184.216.34' }])
    ).rejects.toThrow(/not a public hostname/i);
    await expect(assertPublicOidcHost('localhost.', async () => [{ address: '93.184.216.34' }])).rejects.toThrow(
      /not a public hostname/i
    );

    process.env.NODE_ENV = 'production';
    delete process.env.FOX_ALLOW_LOCAL_ISSUER;
    expect(() => normalizeIssuerUrl('https://localhost.')).toThrow(/not allowed in production/i);
    expect(() => normalizeIssuerUrl('https://localhost.:3000')).toThrow(/not allowed in production/i);
  });

  it('fails closed in provider("clerk") when a stored loopback issuer is loaded under NODE_ENV=production', async () => {
    process.env.NODE_ENV = 'development';
    await settings.saveProvider('clerk', {
      clientId: 'local_clerk_client',
      clientSecret: 'local_clerk_secret',
      issuer: 'http://127.0.0.1:4000',
    });
    expect(await settings.provider('clerk')).toMatchObject({
      clientId: 'local_clerk_client',
      issuer: 'http://127.0.0.1:4000',
    });

    process.env.NODE_ENV = 'production';
    delete process.env.FOX_ALLOW_LOCAL_ISSUER;
    expect(await settings.provider('clerk')).toBeNull();
  });

  it('requires re-entering clientSecret when changing the Clerk issuer URL', async () => {
    await settings.saveProvider('clerk', {
      clientId: 'clerk_client_1',
      clientSecret: 'clerk_secret_1',
      issuer: 'https://app-a.clerk.accounts.dev',
    });

    // Updating clientId with the same normalized issuer keeps the stored secret.
    await settings.saveProvider('clerk', {
      clientId: 'clerk_client_2',
      issuer: 'https://app-a.clerk.accounts.dev/.well-known/openid-configuration',
    });
    expect(await settings.provider('clerk')).toMatchObject({
      clientId: 'clerk_client_2',
      clientSecret: 'clerk_secret_1',
      issuer: 'https://app-a.clerk.accounts.dev',
    });

    // Changing the issuer without a new secret must be rejected to protect the stored write-only secret.
    await expect(
      settings.saveProvider('clerk', {
        clientId: 'clerk_client_2',
        issuer: 'https://attacker.example.com',
      })
    ).rejects.toThrow('Enter the client secret when changing the Clerk issuer URL.');

    // Providing a new secret allows the issuer change.
    await settings.saveProvider('clerk', {
      clientId: 'clerk_client_2',
      clientSecret: 'clerk_secret_2',
      issuer: 'https://app-b.clerk.accounts.dev',
    });
    expect(await settings.provider('clerk')).toMatchObject({
      clientId: 'clerk_client_2',
      clientSecret: 'clerk_secret_2',
      issuer: 'https://app-b.clerk.accounts.dev',
    });
  });
});

describe("Clerk's page as the sign-in page", () => {
  const WEB = 'https://web.foxschema.com';
  const OTHER = 'https://fox.acme.com';

  it("uses Fox's own Clerk app without any keys, only at the addresses registered with it", async () => {
    await expect(settings.setClerkSignInPage(true, OTHER)).rejects.toThrow(/not at https:\/\/fox\.acme\.com/);
    await settings.setClerkSignInPage(true, WEB);
    expect(await settings.provider('clerk')).toMatchObject({ builtIn: true, clientSecret: '' });
    expect(await settings.signInPage(WEB)).toBe('clerk');
    // Reached at another address, Clerk would refuse to send people back: keep Fox's own page.
    expect(await settings.signInPage(OTHER)).toBeNull();
    // The Clerk card is for an app of one's own, and there is none.
    expect((await settings.summary()).providers.find((p) => p.id === 'clerk')?.configured).toBe(false);
    // Off is Fox's own page, which offers it beside the password form.
    await settings.setClerkSignInPage(false, WEB);
    expect(await settings.signInPage(WEB)).toBeNull();
    expect(await settings.provider('clerk')).toMatchObject({ builtIn: true });
  });

  it('offers it on the public demo, but not on a look-alike address', async () => {
    await settings.setClerkSignInPage(true, WEB);
    expect(await settings.signInPage('https://demo.foxschema.com')).toBe('clerk');
    expect(await settings.signInPage('http://demo.foxschema.com')).toBeNull();
    expect(await settings.signInPage('https://demo.foxschema.com.example.com')).toBeNull();
  });

  it('prefers an own Clerk app at any address, and turning that off does not move people to the built-in one', async () => {
    await settings.saveProvider('clerk', { clientId: 'c', clientSecret: 's', issuer: 'https://a.clerk.accounts.dev' });
    expect(await settings.signInPage(OTHER)).toBeNull();
    await settings.setClerkSignInPage(true, OTHER);
    expect(await settings.signInPage(OTHER)).toBe('clerk');
    expect(await settings.provider('clerk')).toMatchObject({ clientId: 'c' });
    await settings.removeProvider('clerk');
    expect(await settings.signInPage(WEB)).toBeNull();
  });

  it('does not fall back to the built-in app when an own one is only half set', async () => {
    vi.stubEnv('SSO_CLERK_CLIENT_ID', 'only-the-id');
    vi.stubEnv('SSO_CLERK_SIGN_IN_PAGE', 'on');
    try {
      expect(await settings.provider('clerk')).toBeNull();
      expect(await settings.signInPage(WEB)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('opt-in SSO auto-provisioning settings', () => {
  it('defaults to disabled (Safe-App invite-only) and normalizes allowedDomains', async () => {
    expect(await settings.autoProvision()).toEqual({ enabled: false, allowedDomains: [], source: null });
    expect((await settings.summary()).autoProvision).toEqual({ enabled: false, allowedDomains: [], source: null });

    expect(normalizeAllowedDomains(' @Acme.COM , acme.io, acme.com, sub.acme.co.uk ')).toEqual([
      'acme.com',
      'acme.io',
      'sub.acme.co.uk',
    ]);
    expect(() => normalizeAllowedDomains(['localhost'])).toThrow(/Invalid email domain/i);
    expect(() => normalizeAllowedDomains(['*.acme.com'])).toThrow(/Invalid email domain/i);
    expect(() => normalizeAllowedDomains(['https://acme.com'])).toThrow(/Invalid email domain/i);

    const savedState = await settings.saveAutoProvision({
      enabled: true,
      allowedDomains: ['@Acme.com', 'acme.io', 'ACME.com'],
    });
    expect(savedState).toEqual({ enabled: true, allowedDomains: ['acme.com', 'acme.io'], source: 'app' });
    expect((await settings.summary()).autoProvision).toEqual({
      enabled: true,
      allowedDomains: ['acme.com', 'acme.io'],
      source: 'app',
    });
  });

  it('honors SSO_AUTO_PROVISION and SSO_ALLOWED_DOMAINS env vars as read-only', async () => {
    process.env.SSO_AUTO_PROVISION = 'true';
    process.env.SSO_ALLOWED_DOMAINS = 'corp.example.com, @eng.example.com';
    expect(await settings.autoProvision()).toEqual({
      enabled: true,
      allowedDomains: ['corp.example.com', 'eng.example.com'],
      source: 'env',
    });
    await expect(settings.saveAutoProvision({ enabled: false })).rejects.toThrow(
      'SSO auto-provisioning is configured by server environment variables.'
    );
  });

  it('stays off when the server env turns it on without naming domains; * means any verified email', async () => {
    delete process.env.SSO_ALLOWED_DOMAINS;
    process.env.SSO_AUTO_PROVISION = 'on';
    expect(await settings.autoProvision()).toEqual({ enabled: false, allowedDomains: [], source: 'env' });
    process.env.SSO_ALLOWED_DOMAINS = '*';
    expect(await settings.autoProvision()).toEqual({ enabled: true, allowedDomains: ['*'], source: 'env' });
  });
});

describe('self-registration settings', () => {
  it('defaults to disabled (invite-only) with viewer role and persists admin toggles & role', async () => {
    expect(await settings.selfRegistration()).toEqual({
      enabled: false,
      source: null,
      defaultRole: 'viewer',
      roleSource: null,
    });
    expect((await settings.summary()).selfRegistration).toEqual({
      enabled: false,
      source: null,
      defaultRole: 'viewer',
      roleSource: null,
    });

    await settings.setSelfRegistration(true);
    expect(await settings.selfRegistration()).toEqual({
      enabled: true,
      source: 'app',
      defaultRole: 'viewer',
      roleSource: null,
    });

    await settings.setSelfRegistration(undefined, 'admin');
    expect(await settings.selfRegistration()).toEqual({
      enabled: true,
      source: 'app',
      defaultRole: 'admin',
      roleSource: 'app',
    });

    await settings.setSelfRegistration(false, 'editor');
    expect(await settings.selfRegistration()).toEqual({
      enabled: false,
      source: 'app',
      defaultRole: 'editor',
      roleSource: 'app',
    });
  });

  it('honors FOX_SELF_REGISTRATION and FOX_SELF_REGISTRATION_ROLE env vars as read-only', async () => {
    for (const onVal of ['on', 'true', 'TRUE']) {
      process.env.FOX_SELF_REGISTRATION = onVal;
      expect(await settings.selfRegistration()).toMatchObject({ enabled: true, source: 'env' });
      await expect(settings.setSelfRegistration(false)).rejects.toThrow(/FOX_SELF_REGISTRATION/);
    }
    for (const offVal of ['off', 'false', 'FALSE']) {
      process.env.FOX_SELF_REGISTRATION = offVal;
      expect(await settings.selfRegistration()).toMatchObject({ enabled: false, source: 'env' });
      await expect(settings.setSelfRegistration(true)).rejects.toThrow(/FOX_SELF_REGISTRATION/);
    }

    process.env.FOX_SELF_REGISTRATION_ROLE = 'admin';
    expect(await settings.selfRegistration()).toMatchObject({ defaultRole: 'admin', roleSource: 'env' });
    await expect(settings.setSelfRegistration(undefined, 'viewer')).rejects.toThrow(/FOX_SELF_REGISTRATION_ROLE/);

    // Invalid env role fails safe to viewer.
    process.env.FOX_SELF_REGISTRATION_ROLE = 'superadmin';
    expect(await settings.selfRegistration()).toMatchObject({ defaultRole: 'viewer', roleSource: 'env' });
  });
});

describe('defaultClerkAddressError', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('mentions Enterprise only in the Enterprise edition', () => {
    vi.stubEnv('EDITION', '');
    expect(defaultClerkAddressError('https://fox.test')).toContain('not at https://fox.test');
    expect(defaultClerkAddressError('https://fox.test')).not.toMatch(/enterprise/i);
    vi.stubEnv('EDITION', 'enterprise');
    expect(defaultClerkAddressError('https://fox.test')).toMatch(/Enterprise SSO/);
  });
});
