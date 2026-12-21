/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tests for Clerk OIDC configuration and safe SSO ↔ manual account linking.
 */
import { beforeAll, describe, expect, it } from 'vitest';

process.env.APP_DB_PATH = ':memory:';

import { AuthModule } from './auth.service';
import { normalizeIssuerUrl } from './sign-in-settings.service';
import { authorizeUrl } from './sso.service';

const auth = new AuthModule();

beforeAll(async () => {
  await auth.getUserByToken('none');
});

describe('Clerk OIDC issuer and authorize URL', () => {
  it('validates https Clerk issuer URLs and allows loopback http for dev', () => {
    expect(normalizeIssuerUrl('https://cool-fox-42.clerk.accounts.dev/')).toBe(
      'https://cool-fox-42.clerk.accounts.dev'
    );
    expect(normalizeIssuerUrl('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(() => normalizeIssuerUrl('http://evil.example.com')).toThrow(/https/i);
    expect(() => normalizeIssuerUrl('https://user:pass@cool-fox.clerk.accounts.dev')).toThrow(/password/i);
  });

  it('builds Clerk OAuth2 authorize URL from the issuer', () => {
    const url = authorizeUrl(
      {
        id: 'clerk',
        label: 'Clerk',
        clientId: 'clerk_client_123',
        clientSecret: 'secret',
        issuer: 'https://cool-fox-42.clerk.accounts.dev',
        source: 'app',
      },
      'https://fox.example.com/api/auth/sso/clerk/callback',
      'state-1',
      'challenge-1'
    );
    expect(url.startsWith('https://cool-fox-42.clerk.accounts.dev/oauth/authorize?')).toBe(true);
    expect(url).toContain('client_id=clerk_client_123');
    expect(url).toContain('code_challenge=challenge-1');
    expect(url).toContain('scope=openid+email+profile');
  });
});

describe('safe SSO ↔ manual account linking', () => {
  it('requires password confirmation when Clerk matches an existing password account', async () => {
    const user = await auth.createUser('alice@example.com', 'StrongPass!9921', 'admin');

    // First Clerk login with same email: MUST return link_required, never auto-link.
    const first = await auth.resolveSsoSignIn({
      provider: 'clerk',
      subject: 'user_clerk_alice',
      email: 'alice@example.com',
    });
    expect(first.kind).toBe('link_required');
    if (first.kind !== 'link_required') return;
    expect(first.userId).toBe(user.id);

    // Wrong password must fail.
    await expect(
      auth.linkIdentityWithPassword({
        userId: first.userId,
        password: 'WrongPassword!123',
        provider: 'clerk',
        subject: 'user_clerk_alice',
        email: 'alice@example.com',
      })
    ).rejects.toThrow(/Incorrect password/i);

    // Correct password links (provider, subject) and returns a session.
    const linked = await auth.linkIdentityWithPassword({
      userId: first.userId,
      password: 'StrongPass!9921',
      provider: 'clerk',
      subject: 'user_clerk_alice',
      email: 'alice@example.com',
    });
    expect(linked.user.id).toBe(user.id);
    expect(linked.token).toBeTruthy();

    // Subsequent Clerk logins match by (provider, subject) even if email changed in Clerk.
    const second = await auth.resolveSsoSignIn({
      provider: 'clerk',
      subject: 'user_clerk_alice',
      email: 'alice+renamed@example.com',
    });
    expect(second.kind).toBe('ok');
    if (second.kind === 'ok') {
      expect(second.user.id).toBe(user.id);
    }
  });
});
