/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SSO signs in whoever owns an email, so it must only accept emails the
 * provider verified: Google's `email_verified`, GitHub's verified primary
 * address, and for Microsoft a personal account, the configured tenant, or a
 * domain Microsoft marks verified. Anything else is how one provider account
 * becomes someone else's Fox account.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_CLOUD_SCOPE,
  MICROSOFT_CONSUMER_TENANT,
  authorizeUrl,
  exchangeSignInCode,
  fetchVerifiedEmail,
  idTokenClaims,
  microsoftEmailTrusted,
  newPkce,
} from './sso.service';
import type { SsoProviderConfig } from './sign-in-settings.service';
import { createHash } from 'node:crypto';
import { GCP_CLOUD_READONLY_SCOPE } from '../../internal/gcp-oauth';

const provider = (id: SsoProviderConfig['id'], tenant?: string): SsoProviderConfig => ({
  id,
  label: id,
  clientId: 'client',
  clientSecret: 'secret',
  tenant,
  source: 'env',
});

const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

/** Answer the token request, then each later request in order. */
function stubFetch(token: object, ...later: Array<{ ok?: boolean; json: unknown }>) {
  const calls: Array<{ url: string; body?: string; redirect?: RequestRedirect; signal?: AbortSignal | null }> = [];
  const replies = [{ ok: true, json: token }, ...later];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined, redirect: init?.redirect, signal: init?.signal });
      const next = replies.shift()!;
      return { ok: next.ok ?? true, status: next.ok === false ? 500 : 200, json: async () => next.json };
    })
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('PKCE', () => {
  it('sends the S256 challenge of the verifier, and the verifier with the token request', async () => {
    const { verifier, challenge } = newPkce();
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    const url = new URL(authorizeUrl(provider('google'), 'https://fox.test/cb', 'st', challenge));
    expect(url.searchParams.get('code_challenge')).toBe(challenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    const calls = stubFetch({ access_token: 't' }, { json: { email: 'a@b.com', email_verified: true } });
    await fetchVerifiedEmail(provider('google'), 'code', 'https://fox.test/cb', verifier);
    expect(new URLSearchParams(calls[0]!.body).get('code_verifier')).toBe(verifier);
  });
});

describe('Google', () => {
  it('accepts a verified email and refuses an unverified one', async () => {
    stubFetch({ access_token: 't' }, { json: { email: 'Ann@Example.com', email_verified: true } });
    await expect(fetchVerifiedEmail(provider('google'), 'c', 'r', 'v')).resolves.toBe('ann@example.com');

    stubFetch({ access_token: 't' }, { json: { email: 'ann@example.com', email_verified: false } });
    await expect(fetchVerifiedEmail(provider('google'), 'c', 'r', 'v')).rejects.toThrow(/did not confirm/);
  });
});

describe('Google Cloud at sign-in', () => {
  it('asks for read-only cloud access, offline, only when asked and only for Google', () => {
    const plain = new URL(authorizeUrl(provider('google'), 'https://fox.test/cb', 'st', 'ch'));
    expect(plain.searchParams.get('scope')).toBe('openid email profile');
    expect(plain.searchParams.get('access_type')).toBe('online');
    expect(plain.searchParams.has('include_granted_scopes')).toBe(false);

    const cloud = new URL(authorizeUrl(provider('google'), 'https://fox.test/cb', 'st', 'ch', { googleCloud: true }));
    expect(cloud.searchParams.get('scope')).toBe(`openid email profile ${GOOGLE_CLOUD_SCOPE}`);
    expect(cloud.searchParams.get('access_type')).toBe('offline');
    expect(cloud.searchParams.get('include_granted_scopes')).toBe('true');
    // Not forced on every sign-in: Google shows consent once, for the new scope.
    expect(cloud.searchParams.get('prompt')).toBe('select_account');

    const github = new URL(authorizeUrl(provider('github'), 'https://fox.test/cb', 'st', 'ch', { googleCloud: true }));
    expect(github.searchParams.get('scope')).toBe('read:user user:email');
  });

  it('asks for the same scope Connect Google Cloud does', () => {
    expect(GOOGLE_CLOUD_SCOPE).toBe(GCP_CLOUD_READONLY_SCOPE);
  });

  it('keeps the refresh token only when the cloud scope was granted', async () => {
    const profile = { json: { email: 'ann@example.com', email_verified: true } };
    stubFetch({ access_token: 't', refresh_token: '1//r', scope: `openid email ${GOOGLE_CLOUD_SCOPE}` }, profile);
    await expect(exchangeSignInCode(provider('google'), 'c', 'r', 'v')).resolves.toEqual({
      email: 'ann@example.com',
      googleCloud: { refreshToken: '1//r' },
    });

    // Unticked on Google's screen: a refresh token for sign-in scopes alone is no use here.
    stubFetch({ access_token: 't', refresh_token: '1//r', scope: 'openid email' }, profile);
    await expect(exchangeSignInCode(provider('google'), 'c', 'r', 'v')).resolves.toEqual({ email: 'ann@example.com' });

    // Granted before: Google sends no refresh token on later sign-ins.
    stubFetch({ access_token: 't', scope: `openid email ${GOOGLE_CLOUD_SCOPE}` }, profile);
    await expect(exchangeSignInCode(provider('google'), 'c', 'r', 'v')).resolves.toEqual({ email: 'ann@example.com' });
  });
});

describe('GitHub', () => {
  it('uses the verified primary address, never an unverified or public one', async () => {
    stubFetch({ access_token: 't' }, {
      json: [
        { email: 'spoof@victim.com', primary: false, verified: false },
        { email: 'Dev@Example.com', primary: true, verified: true },
      ],
    });
    await expect(fetchVerifiedEmail(provider('github'), 'c', 'r', 'v')).resolves.toBe('dev@example.com');

    stubFetch({ access_token: 't' }, { json: [{ email: 'victim@example.com', primary: true, verified: false }] });
    await expect(fetchVerifiedEmail(provider('github'), 'c', 'r', 'v')).rejects.toThrow(/no verified primary/);
  });
});

describe('Microsoft', () => {
  const OTHER_TENANT = '11111111-2222-3333-4444-555555555555';
  const MY_TENANT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  it('trusts a personal account, a verified domain, or the configured tenant — nothing else', () => {
    expect(microsoftEmailTrusted({ tid: MICROSOFT_CONSUMER_TENANT }, 'common')).toBe(true);
    expect(microsoftEmailTrusted({ tid: OTHER_TENANT, xms_edov: true }, 'common')).toBe(true);
    // Anyone who runs a tenant can type any email into it.
    expect(microsoftEmailTrusted({ tid: OTHER_TENANT }, 'common')).toBe(false);
    expect(microsoftEmailTrusted({ tid: OTHER_TENANT }, 'organizations')).toBe(false);
    expect(microsoftEmailTrusted({ tid: MY_TENANT }, MY_TENANT)).toBe(true);
    expect(microsoftEmailTrusted({ tid: OTHER_TENANT }, MY_TENANT)).toBe(false);
    expect(microsoftEmailTrusted({}, MY_TENANT)).toBe(false);
  });

  it('reads the email from the ID token and refuses an untrusted tenant', async () => {
    stubFetch({ access_token: 't', id_token: jwt({ tid: MICROSOFT_CONSUMER_TENANT, email: 'Me@Outlook.com' }) });
    await expect(fetchVerifiedEmail(provider('microsoft', 'common'), 'c', 'r', 'v')).resolves.toBe('me@outlook.com');

    stubFetch({ access_token: 't', id_token: jwt({ tid: OTHER_TENANT, email: 'ceo@victim.com' }) });
    await expect(fetchVerifiedEmail(provider('microsoft', 'common'), 'c', 'r', 'v')).rejects.toThrow(
      /sets this install's Microsoft tenant/
    );
  });

  it('reads no claims from a malformed token', () => {
    expect(idTokenClaims('not-a-jwt')).toEqual({});
    expect(idTokenClaims(undefined)).toEqual({});
  });
});

describe('Clerk OAuth Application compatibility & OIDC hardening', () => {
  const clerkProvider: SsoProviderConfig = {
    id: 'clerk',
    label: 'Clerk',
    clientId: 'clerk_oauth_client',
    clientSecret: 'clerk_oauth_secret',
    issuer: 'https://welcome-stork-5840.clerk.accounts.dev',
    source: 'app',
  };

  it('requests default Clerk OAuth scopes (profile email, without openid)', () => {
    const url = new URL(authorizeUrl(clerkProvider, 'https://fox.test/api/auth/sso/clerk/callback', 'st', 'ch'));
    expect(url.searchParams.get('scope')).toBe('profile email');
  });

  it('extracts subject from ui.sub first, falls back to ui.user_id, then id_token sub, and sets redirect/timeout guards', async () => {
    // 1. ui.sub preferred when both sub and user_id exist
    const calls = stubFetch(
      { access_token: 'tok' },
      { json: { email: 'User@Acme.com', email_verified: true, sub: 'user_sub_1', user_id: 'user_id_other' } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).resolves.toEqual({
      email: 'user@acme.com',
      subject: 'user_sub_1',
    });
    expect(calls[0]!.redirect).toBe('error');
    expect(calls[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(calls[1]!.redirect).toBe('error');
    expect(calls[1]!.signal).toBeInstanceOf(AbortSignal);

    // 2. Clerk OAuth default (no openid scope): userinfo returns user_id without sub or id_token
    stubFetch(
      { access_token: 'tok' },
      { json: { email: 'User@Acme.com', email_verified: true, user_id: 'user_2abcXYZ' } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).resolves.toEqual({
      email: 'user@acme.com',
      subject: 'user_2abcXYZ',
    });

    // 3. Fallback to id_token sub when userinfo omits both sub and user_id
    stubFetch(
      {
        access_token: 'tok',
        id_token: jwt({ iss: 'https://welcome-stork-5840.clerk.accounts.dev/', sub: 'user_from_id_token' }),
      },
      { json: { email: 'User@Acme.com', email_verified: true } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).resolves.toEqual({
      email: 'user@acme.com',
      subject: 'user_from_id_token',
    });
  });

  it('rejects ID token issuer mismatch and ID token / userinfo subject mismatch', async () => {
    stubFetch(
      {
        access_token: 'tok',
        id_token: jwt({ iss: 'https://evil-other.clerk.accounts.dev', sub: 'user_123' }),
      },
      { json: { email: 'user@acme.com', email_verified: true, user_id: 'user_123' } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).rejects.toThrow('OIDC ID token issuer mismatch.');

    stubFetch(
      {
        access_token: 'tok',
        id_token: jwt({ iss: 'https://welcome-stork-5840.clerk.accounts.dev', sub: 'user_999' }),
      },
      { json: { email: 'user@acme.com', email_verified: true, user_id: 'user_123' } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).rejects.toThrow(
      'OIDC subject mismatch between ID token and userinfo.'
    );
  });

  it('blocks outbound token exchange when Clerk issuer DNS resolves to a private/metadata IP', async () => {
    const calls = stubFetch(
      { access_token: 'tok' },
      { json: { email: 'user@acme.com', email_verified: true, user_id: 'user_123' } }
    );
    await expect(
      exchangeSignInCode(clerkProvider, 'c', 'r', 'v', {
        lookup: async () => [{ address: '169.254.169.254' }],
      })
    ).rejects.toThrow(/private or reserved IP/i);
    expect(calls).toHaveLength(0);
  });

  it('rejects loopback Clerk issuer under NODE_ENV=production during exchangeSignInCode', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAllowLocal = process.env.FOX_ALLOW_LOCAL_ISSUER;
    process.env.NODE_ENV = 'production';
    delete process.env.FOX_ALLOW_LOCAL_ISSUER;
    try {
      const calls = stubFetch(
        { access_token: 'tok' },
        { json: { email: 'user@acme.com', email_verified: true, user_id: 'user_123' } }
      );
      await expect(
        exchangeSignInCode(
          { ...clerkProvider, issuer: 'http://127.0.0.1:4000' },
          'c',
          'r',
          'v'
        )
      ).rejects.toThrow('Clerk issuer URL cannot use localhost or 127.0.0.1 in production.');
      await expect(
        exchangeSignInCode(
          { ...clerkProvider, issuer: 'https://localhost.:4000' },
          'c',
          'r',
          'v'
        )
      ).rejects.toThrow('Clerk issuer URL cannot use localhost or 127.0.0.1 in production.');
      expect(calls).toHaveLength(0);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevAllowLocal === undefined) delete process.env.FOX_ALLOW_LOCAL_ISSUER;
      else process.env.FOX_ALLOW_LOCAL_ISSUER = prevAllowLocal;
    }
  });

  it('verifies ID token audience (aud) when present on Clerk id_token', async () => {
    stubFetch(
      {
        access_token: 'tok',
        id_token: jwt({
          iss: 'https://welcome-stork-5840.clerk.accounts.dev',
          sub: 'user_123',
          aud: 'other_client_id',
        }),
      },
      { json: { email: 'user@acme.com', email_verified: true, user_id: 'user_123' } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).rejects.toThrow('OIDC ID token audience mismatch.');

    stubFetch(
      {
        access_token: 'tok',
        id_token: jwt({
          iss: 'https://welcome-stork-5840.clerk.accounts.dev',
          sub: 'user_123',
          aud: ['other_client_a', 'other_client_b'],
        }),
      },
      { json: { email: 'user@acme.com', email_verified: true, user_id: 'user_123' } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).rejects.toThrow('OIDC ID token audience mismatch.');

    stubFetch(
      {
        access_token: 'tok',
        id_token: jwt({
          iss: 'https://welcome-stork-5840.clerk.accounts.dev',
          sub: 'user_123',
          aud: ['other_client', clerkProvider.clientId],
        }),
      },
      { json: { email: 'user@acme.com', email_verified: true, user_id: 'user_123' } }
    );
    await expect(exchangeSignInCode(clerkProvider, 'c', 'r', 'v')).resolves.toEqual({
      email: 'user@acme.com',
      subject: 'user_123',
    });
  });
});
