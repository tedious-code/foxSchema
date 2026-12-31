/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tests for Clerk OIDC configuration and safe SSO ↔ manual account linking.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

process.env.APP_DB_PATH = ':memory:';

import { getStore } from '../../database/store';
import { AuthModule, SignInLockedError } from './auth.service';
import { normalizeIssuerUrl } from './sign-in-settings.service';
import { resetSignInThrottle } from './sign-in-throttle';
import { authorizeUrl } from './sso.service';

const auth = new AuthModule();

beforeAll(async () => {
  await auth.getUserByToken('none');
});

afterEach(() => {
  resetSignInThrottle();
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
    expect(url).toContain('scope=profile+email');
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

  it('throttles linkIdentityWithPassword per client IP so an attacker IP does not lock out the legitimate user IP', async () => {
    const user = await auth.createUser('carol@example.com', 'StrongPass!9921', 'editor');

    for (let i = 0; i < 5; i += 1) {
      await expect(
        auth.linkIdentityWithPassword({
          userId: user.id,
          password: 'WrongPassword!123',
          provider: 'clerk',
          subject: 'user_clerk_carol',
          email: 'carol@example.com',
          address: '203.0.113.99',
        })
      ).rejects.toThrow(/Incorrect password/i);
    }

    // 6th attempt from attacker IP is locked with SignInLockedError
    await expect(
      auth.linkIdentityWithPassword({
        userId: user.id,
        password: 'StrongPass!9921',
        provider: 'clerk',
        subject: 'user_clerk_carol',
        email: 'carol@example.com',
        address: '203.0.113.99',
      })
    ).rejects.toBeInstanceOf(SignInLockedError);

    // Legitimate user from another IP can still link immediately
    const linked = await auth.linkIdentityWithPassword({
      userId: user.id,
      password: 'StrongPass!9921',
      provider: 'clerk',
      subject: 'user_clerk_carol',
      email: 'carol@example.com',
      address: '198.51.100.10',
    });
    expect(linked.user.id).toBe(user.id);
  });

  it('invalidates unused invite codes when an invited passwordless account links via SSO', async () => {
    const { invite } = await auth.inviteUser('invited@example.com', 'editor');
    expect(await auth.inspectCode(invite.code)).toMatchObject({ email: 'invited@example.com', purpose: 'invite' });

    const resolved = await auth.resolveSsoSignIn({
      provider: 'clerk',
      subject: 'user_clerk_invited',
      email: 'invited@example.com',
    });
    expect(resolved.kind).toBe('ok');
    // Invite code must be deleted so it cannot sit valid for days after SSO claimed the account
    expect(await auth.inspectCode(invite.code)).toBeNull();
  });

  it('supports opt-in SSO auto-provisioning with domain allowlist, non-admin role, and setup-required guard', async () => {
    // Disabled by default (invite-only)
    await expect(
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_new_1',
        email: 'newperson@acme.com',
      })
    ).rejects.toThrow('No account for newperson@acme.com. Ask an administrator to add you.');

    // Refuses missing stable subject identifier
    await expect(
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: '',
        email: 'newperson@acme.com',
        autoProvision: { enabled: true },
      })
    ).rejects.toThrow('SSO provider did not return a stable account identifier.');

    // Enforces allowedDomains when configured
    await expect(
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_outsider',
        email: 'outsider@gmail.com',
        autoProvision: { enabled: true, allowedDomains: ['acme.com', 'acme.io'] },
      })
    ).rejects.toThrow(
      'Sign-in with outsider@gmail.com is not allowed on this install. Use an approved email domain or ask an administrator to invite you.'
    );

    // Turned on with no domains named: nobody new gets in.
    await expect(
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_anyone',
        email: 'anyone@gmail.com',
        autoProvision: { enabled: true },
      })
    ).rejects.toThrow(/is not allowed on this install/);

    // Creates non-admin account, personal workspace, and user_identities row for approved domain
    const created = await auth.resolveSsoSignIn({
      provider: 'clerk',
      subject: 'user_acme_member',
      email: 'NewMember@Acme.com',
      autoProvision: { enabled: true, allowedDomains: ['acme.com'] },
    });
    expect(created.kind).toBe('ok');
    if (created.kind !== 'ok') return;
    expect(created.user.email).toBe('newmember@acme.com');
    expect(created.user.role).not.toBe('admin');
    expect(created.user.role).toBe('viewer');

    const store = await getStore();
    const dbRow = await store.get<{ app_role: string; password_set: number; email_verified_at: string | null }>(
      'SELECT app_role, password_set, email_verified_at FROM users WHERE id = ?',
      [created.user.id]
    );
    expect(dbRow).toMatchObject({ app_role: 'viewer', password_set: 0 });
    expect(dbRow?.email_verified_at).toBeTruthy();

    const ws = await store.get<{ id: string }>('SELECT id FROM workspaces WHERE personal_owner_id = ?', [
      created.user.id,
    ]);
    expect(ws?.id).toBeTruthy();

    const identity = await store.get<{ user_id: string }>('SELECT user_id FROM user_identities WHERE provider = ? AND subject = ?', [
      'clerk',
      'user_acme_member',
    ]);
    expect(identity?.user_id).toBe(created.user.id);

    // Refuses auto-provisioning when first-run admin setup is still required
    const savedIdentities = await store.all<{
      id: string;
      user_id: string;
      provider: string;
      subject: string;
      email: string;
      verified_at: string;
      created_at: string;
    }>('SELECT id, user_id, provider, subject, email, verified_at, created_at FROM user_identities');
    await store.run('DELETE FROM user_identities');
    await store.run('UPDATE users SET password_set = 0');
    try {
      expect((await auth.setupState()).setupRequired).toBe(true);
      await expect(
        auth.resolveSsoSignIn({
          provider: 'clerk',
          subject: 'user_before_setup',
          email: 'early@acme.com',
          autoProvision: { enabled: true },
        })
      ).rejects.toThrow('Complete first-run administrator setup with your setup code before signing in with SSO.');
    } finally {
      await store.run('UPDATE users SET password_set = 1 WHERE email = ?', ['alice@example.com']);
      for (const row of savedIdentities) {
        await store.run(
          'INSERT INTO user_identities (id, user_id, provider, subject, email, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [row.id, row.user_id, row.provider, row.subject, row.email, row.verified_at, row.created_at]
        );
      }
    }
  });

  it('supports openSignUp via SSO without an invite code when enabled, and blocks when disabled', async () => {
    // Blocked when openSignUp is disabled
    await expect(
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_open_off',
        email: 'blocked-open@example.org',
        openSignUp: { enabled: false, defaultRole: 'viewer' },
      })
    ).rejects.toThrow('No account for blocked-open@example.org. Ask an administrator to add you.');

    // Creates viewer account + personal workspace + identity link when openSignUp is enabled
    const created = await auth.resolveSsoSignIn({
      provider: 'clerk',
      subject: 'user_open_on',
      email: 'OpenUser@Example.org',
      openSignUp: { enabled: true, defaultRole: 'editor' },
    });
    expect(created.kind).toBe('ok');
    if (created.kind !== 'ok') return;
    expect(created.user.email).toBe('openuser@example.org');
    expect(created.user.role).toBe('editor');

    const store = await getStore();
    const ws = await store.get<{ id: string }>('SELECT id FROM workspaces WHERE personal_owner_id = ?', [
      created.user.id,
    ]);
    expect(ws?.id).toBeTruthy();
    const identity = await store.get<{ user_id: string }>(
      'SELECT user_id FROM user_identities WHERE provider = ? AND subject = ?',
      ['clerk', 'user_open_on']
    );
    expect(identity?.user_id).toBe(created.user.id);
  });

  it('creates the first admin account via SSO when allowFirstAdminSetup is true, and respects unconfirmed & existing-data guards', async () => {
    const store = await getStore();
    const savedUsers = await store.all<Record<string, string | number | null>>('SELECT * FROM users');
    const savedIdentities = await store.all<Record<string, string | number | null>>('SELECT * FROM user_identities');
    const savedWorkspaces = await store.all<Record<string, string | number | null>>('SELECT * FROM workspaces');
    const savedMembers = await store.all<Record<string, string | number | null>>('SELECT * FROM workspace_members');
    const savedSessions = await store.all<Record<string, string | number | null>>('SELECT * FROM sessions');
    try {
      for (const table of ['sessions', 'user_identities', 'workspace_members', 'workspaces', 'users']) {
        await store.run(`DELETE FROM ${table}`);
      }
      expect((await auth.setupState()).setupRequired).toBe(true);

      // Refused without allowFirstAdminSetup
      await expect(
        auth.resolveSsoSignIn({
          provider: 'google',
          subject: 'sub_first_admin',
          email: 'founder@example.com',
        })
      ).rejects.toThrow('Complete first-run administrator setup with your setup code before signing in with SSO.');

      // Succeeds with allowFirstAdminSetup: true on fresh install
      const first = await auth.resolveSsoSignIn({
        provider: 'google',
        subject: 'sub_first_admin',
        email: 'Founder@Example.com',
        allowFirstAdminSetup: true,
      });
      expect(first.kind).toBe('ok');
      if (first.kind !== 'ok') return;
      expect(first.user.email).toBe('founder@example.com');
      expect(first.user.role).toBe('admin');
      expect(first.token).toBeTruthy();

      // Setup is now complete (even though password_set is 0)
      expect((await auth.setupState()).setupRequired).toBe(false);

      const dbRow = await store.get<{ app_role: string; password_set: number; email_verified_at: string | null }>(
        'SELECT app_role, password_set, email_verified_at FROM users WHERE id = ?',
        [first.user.id]
      );
      expect(dbRow).toMatchObject({ app_role: 'admin', password_set: 0 });
      expect(dbRow?.email_verified_at).toBeTruthy();

      const { workspace } = await auth.inWorkspace(first.user, undefined);
      expect(workspace).toMatchObject({ personal: true, role: 'owner' });

      const identity = await store.get<{ user_id: string }>(
        'SELECT user_id FROM user_identities WHERE provider = ? AND subject = ?',
        ['google', 'sub_first_admin']
      );
      expect(identity?.user_id).toBe(first.user.id);
    } finally {
      for (const table of ['sessions', 'user_identities', 'workspace_members', 'workspaces', 'users']) {
        await store.run(`DELETE FROM ${table}`);
      }
      const restore = async (table: string, rows: Record<string, string | number | null>[]) => {
        for (const row of rows) {
          const cols = Object.keys(row);
          await store.run(
            `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
            cols.map((c) => row[c] ?? null)
          );
        }
      };
      await restore('users', savedUsers);
      await restore('workspaces', savedWorkspaces);
      await restore('workspace_members', savedMembers);
      await restore('user_identities', savedIdentities);
      await restore('sessions', savedSessions);
    }
  });

  it('refuses password-account login when SSO subject is missing instead of bypassing password confirmation', async () => {
    await expect(
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: '',
        email: 'alice@example.com',
      })
    ).rejects.toThrow('SSO provider did not return a stable account identifier.');
  });

  it('recovers idempotently from concurrent auto-provision, passwordless link, and linkIdentityWithPassword races', async () => {
    // Concurrent auto-provision for the same new user
    const [autoA, autoB] = await Promise.all([
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_race_auto_1',
        email: 'race-auto@acme.com',
        autoProvision: { enabled: true, allowedDomains: ['acme.com'] },
      }),
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_race_auto_1',
        email: 'race-auto@acme.com',
        autoProvision: { enabled: true, allowedDomains: ['acme.com'] },
      }),
    ]);
    expect(autoA.kind).toBe('ok');
    expect(autoB.kind).toBe('ok');
    if (autoA.kind === 'ok' && autoB.kind === 'ok') {
      expect(autoA.user.id).toBe(autoB.user.id);
    }

    // Concurrent passwordless link for an invited user
    const { user: invitedUser } = await auth.inviteUser('race-invited@acme.com', 'viewer');
    const [invA, invB] = await Promise.all([
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_race_invited_1',
        email: 'race-invited@acme.com',
      }),
      auth.resolveSsoSignIn({
        provider: 'clerk',
        subject: 'user_race_invited_1',
        email: 'race-invited@acme.com',
      }),
    ]);
    expect(invA.kind).toBe('ok');
    expect(invB.kind).toBe('ok');
    if (invA.kind === 'ok' && invB.kind === 'ok') {
      expect(invA.user.id).toBe(invitedUser.id);
      expect(invB.user.id).toBe(invitedUser.id);
    }

    // Concurrent linkIdentityWithPassword double-submit
    const pwdUser = await auth.createUser('race-link@acme.com', 'StrongPass!9921', 'editor');
    const [linkA, linkB] = await Promise.all([
      auth.linkIdentityWithPassword({
        userId: pwdUser.id,
        password: 'StrongPass!9921',
        provider: 'clerk',
        subject: 'user_race_link_1',
        email: 'race-link@acme.com',
      }),
      auth.linkIdentityWithPassword({
        userId: pwdUser.id,
        password: 'StrongPass!9921',
        provider: 'clerk',
        subject: 'user_race_link_1',
        email: 'race-link@acme.com',
      }),
    ]);
    expect(linkA.user.id).toBe(pwdUser.id);
    expect(linkB.user.id).toBe(pwdUser.id);
  });
});
