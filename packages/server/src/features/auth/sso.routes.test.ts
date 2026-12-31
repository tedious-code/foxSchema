/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * HTTP route security tests for direct OAuth/OIDC SSO:
 * - Cross-provider `sso_state` replay rejection
 * - `sso_link` cookie purpose separation & per-IP 429 lockout (`Retry-After`)
 * - Admin `PUT /api/admin/sign-in/auto-provision` & direct OAuth auto-provisioning
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { encryptSecret } from '../../platform/crypto/crypto';
import { resetSignInThrottle } from '../../platform/identity/sign-in-throttle';
import { safeSsoError } from './sso.routes';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

const realFetch = globalThis.fetch;
let app: FastifyInstance;
let base = '';
let adminCookie = '';
let adminUserId = '';

async function call(
  method: string,
  path: string,
  body?: unknown,
  cookie = '',
  extraHeaders: Record<string, string> = {}
) {
  const res = await realFetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return {
    status: res.status,
    json,
    headers: res.headers,
    location: res.headers.get('location') ?? '',
    cookies: res.headers.getSetCookie().map((c) => c.split(';')[0]!),
  };
}

beforeAll(async () => {
  const { createFastifyApp } = await import('../../api/fastify-server');
  app = await createFastifyApp({});
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/api`;
  const setup = await call('POST', '/auth/setup', { email: 'admin@acme.com', password: 'blue-lantern-42' });
  adminCookie = setup.cookies.find((c) => c.startsWith('sid='))!;
  adminUserId = (setup.json?.user as { id: string }).id;

  // Configure GitHub and Clerk (using Discovery URL paste auto-normalization)
  expect(
    (
      await call(
        'PUT',
        '/admin/sign-in/providers/github',
        { clientId: 'gh_client', clientSecret: 'gh_secret' },
        adminCookie
      )
    ).status
  ).toBe(200);
  expect(
    (
      await call(
        'PUT',
        '/admin/sign-in/providers/clerk',
        {
          clientId: 'clerk_oauth_id',
          clientSecret: 'clerk_oauth_secret',
          issuer: 'https://clerk.foxschema.com/.well-known/openid-configuration',
        },
        adminCookie
      )
    ).status
  ).toBe(200);
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
  resetSignInThrottle();
});

afterAll(async () => {
  await app?.close();
});

describe('SSO routes security hardening', () => {
  it('binds provider.id into sso_state and rejects cross-provider callback replay', async () => {
    const startGh = await call('GET', '/auth/sso/github/start');
    expect(startGh.status).toBe(302);
    const ghAuthorize = new URL(startGh.location);
    const stateParam = ghAuthorize.searchParams.get('state')!;
    const stateCookie = startGh.cookies.find((c) => c.startsWith('sso_state_'))!;
    expect(stateCookie.startsWith(`sso_state_${stateParam.slice(0, 16)}=github.${stateParam}.`)).toBe(true);

    // Replaying GitHub's state cookie against Clerk's callback MUST be rejected before token exchange.
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const replay = await call(
      'GET',
      `/auth/sso/clerk/callback?code=stolen_code&state=${encodeURIComponent(stateParam)}`,
      undefined,
      stateCookie
    );
    expect(replay.status).toBe(302);
    expect(decodeURIComponent(replay.location)).toContain('Invalid or expired SSO state');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('requires purpose === sso_link on the sso_link cookie and returns 429 Retry-After on lockout', async () => {
    // Ciphertext encrypted under the install key WITHOUT purpose: 'sso_link' must be rejected
    const forgedPayload = encryptSecret(
      JSON.stringify({
        userId: adminUserId,
        email: 'admin@acme.com',
        provider: 'clerk',
        subject: 'user_forged',
        exp: Date.now() + 60_000,
      })
    );
    const forgedRes = await call(
      'POST',
      '/auth/sso/link',
      { password: 'blue-lantern-42' },
      `sso_link=${encodeURIComponent(forgedPayload)}`
    );
    expect(forgedRes.status).toBe(400);
    expect(forgedRes.json?.code).toBe('invalid_input');

    // Run real Clerk callback for existing password account -> sets valid sso_link cookie
    const startClerk = await call('GET', '/auth/sso/clerk/start');
    const clerkUrl = new URL(startClerk.location);
    expect(clerkUrl.searchParams.get('scope')).toBe('profile email');
    const stateParam = clerkUrl.searchParams.get('state')!;
    const stateCookie = startClerk.cookies.find((c) => c.startsWith('sso_state_'))!;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
        if (url === 'https://clerk.foxschema.com/oauth/token') {
          return json({ access_token: 'clerk_at' });
        }
        if (url === 'https://clerk.foxschema.com/oauth/userinfo') {
          return json({ email: 'admin@acme.com', email_verified: true, user_id: 'user_clerk_admin' });
        }
        return realFetch(input, init);
      })
    );

    const cb = await call(
      'GET',
      `/auth/sso/clerk/callback?code=ok_code&state=${encodeURIComponent(stateParam)}`,
      undefined,
      stateCookie
    );
    vi.unstubAllGlobals();
    expect(cb.location).toContain('sso_link=1');
    const linkCookie = cb.cookies.find((c) => c.startsWith('sso_link='))!;
    expect(linkCookie).toBeTruthy();

    // 5 failed password attempts trigger lockout on the 6th with 429 + Retry-After
    for (let i = 0; i < 5; i += 1) {
      const bad = await call('POST', '/auth/sso/link', { password: 'wrong-password-1' }, linkCookie);
      expect(bad.status).toBe(401);
    }
    const locked = await call('POST', '/auth/sso/link', { password: 'blue-lantern-42' }, linkCookie);
    expect(locked.status).toBe(429);
    expect(locked.json?.code).toBe('rate_limited');
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);

    // Clear throttle and verify valid link succeeds
    resetSignInThrottle();
    const ok = await call('POST', '/auth/sso/link', { password: 'blue-lantern-42' }, linkCookie);
    expect(ok.status).toBe(200);
    expect((ok.json?.user as { email: string }).email).toBe('admin@acme.com');
  });

  it('validates PUT /admin/sign-in/auto-provision and auto-provisions approved direct Clerk users as non-admin', async () => {
    // Empty body rejected with 400 invalid_input
    const empty = await call('PUT', '/admin/sign-in/auto-provision', {}, adminCookie);
    expect(empty.status).toBe(400);
    expect(empty.json?.code).toBe('invalid_input');

    // Enable auto-provision for acme.com only
    const saved = await call(
      'PUT',
      '/admin/sign-in/auto-provision',
      { enabled: true, allowedDomains: ['@Acme.com'] },
      adminCookie
    );
    expect(saved.status).toBe(200);
    expect(saved.json?.autoProvision).toEqual({
      enabled: true,
      allowedDomains: ['acme.com'],
      source: 'app',
    });

    const clerkLogin = async (email: string, userId: string) => {
      const startClerk = await call('GET', '/auth/sso/clerk/start');
      const clerkUrl = new URL(startClerk.location);
      const stateParam = clerkUrl.searchParams.get('state')!;
      const stateCookie = startClerk.cookies.find((c) => c.startsWith('sso_state_'))!;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const json = (b: unknown) =>
            new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
          if (url === 'https://clerk.foxschema.com/oauth/token') {
            return json({ access_token: 'clerk_at' });
          }
          if (url === 'https://clerk.foxschema.com/oauth/userinfo') {
            return json({ email, email_verified: true, user_id: userId });
          }
          return realFetch(input, init);
        })
      );
      const back = await call(
        'GET',
        `/auth/sso/clerk/callback?code=ok&state=${encodeURIComponent(stateParam)}`,
        undefined,
        stateCookie
      );
      vi.unstubAllGlobals();
      return back;
    };

    // Unapproved domain refused
    const denied = await clerkLogin('intruder@other.org', 'user_intruder');
    expect(decodeURIComponent(denied.location)).toContain('is not allowed on this install');
    expect(denied.cookies.find((c) => c.startsWith('sid=') && c !== 'sid=')).toBeUndefined();

    // Approved domain auto-provisions a non-admin account and signs in
    const allowed = await clerkLogin('teammate@acme.com', 'user_teammate_1');
    expect(allowed.location).toBe('/');
    const sid = allowed.cookies.find((c) => c.startsWith('sid=') && c !== 'sid=')!;
    expect(sid).toBeTruthy();

    const me = await call('GET', '/auth/me', undefined, sid);
    expect(me.status).toBe(200);
    const user = me.json?.user as { email: string; role: string };
    expect(user.email).toBe('teammate@acme.com');
    expect(user.role).toBe('viewer');
    expect(user.role).not.toBe('admin');

    // With Clerk's page as the sign-in page, the way back says a session was made.
    await call('PUT', '/admin/sign-in/clerk-page', { enabled: true }, adminCookie);
    expect((await clerkLogin('teammate@acme.com', 'user_teammate_1')).location).toBe('/?signed_in=1');
    await call('PUT', '/admin/sign-in/clerk-page', { enabled: false }, adminCookie);

    // Non-admin user cannot access /admin/sign-in/auto-provision (403)
    const forbidden = await call('PUT', '/admin/sign-in/auto-provision', { enabled: false }, sid);
    expect(forbidden.status).toBe(403);
  });

  describe('linked logins', () => {
    const ISSUER_A = 'https://clerk.foxschema.com';
    const ISSUER_B = 'https://other-heron-11.clerk.accounts.dev';
    const useIssuer = async (issuer: string) =>
      expect(
        (await call('PUT', '/admin/sign-in/providers/clerk', { clientId: 'clerk_oauth_id', clientSecret: 's', issuer }, adminCookie)).status
      ).toBe(200);
    const clerk = async (email: string, userId: string) => {
      const start = await call('GET', '/auth/sso/clerk/start');
      const state = new URL(start.location).searchParams.get('state')!;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
          if (String(input).endsWith('/oauth/token')) return json({ access_token: 'at' });
          if (String(input).endsWith('/oauth/userinfo')) return json({ email, email_verified: true, user_id: userId });
          return realFetch(input, init);
        })
      );
      const back = await call('GET', `/auth/sso/clerk/callback?code=ok&state=${encodeURIComponent(state)}`, undefined, start.cookies[0]);
      vi.unstubAllGlobals();
      return {
        ...back,
        sid: back.cookies.find((c) => c.startsWith('sid=') && c !== 'sid='),
        link: back.cookies.find((c) => c.startsWith('sso_link=') && c !== 'sso_link='),
      };
    };
    const newPasswordUser = async (email: string) => {
      const made = await call('POST', '/admin/users', { email, password: 'amber-forest-8', role: 'editor' }, adminCookie);
      expect(made.status).toBeLessThan(300);
      const users = (await call('GET', '/admin/users', undefined, adminCookie)).json as { users: Array<{ id: string; email: string; ssoProviders: string[] }> };
      return users.users.find((u) => u.email === email)!;
    };
    const linkedProviders = async (id: string) => {
      const users = (await call('GET', '/admin/users', undefined, adminCookie)).json as { users: Array<{ id: string; ssoProviders: string[] }> };
      return users.users.find((u) => u.id === id)!.ssoProviders;
    };
    const link = async (email: string, sub: string) => {
      const first = await clerk(email, sub);
      expect(first.link).toBeTruthy();
      expect((await call('POST', '/auth/sso/link', { password: 'amber-forest-8' }, first.link)).status).toBe(200);
    };

    it('the same user id from another Clerk instance does not open the account', async () => {
      await newPasswordUser('issuer@acme.com');
      await link('issuer@acme.com', 'user_same_id');
      expect((await clerk('issuer@acme.com', 'user_same_id')).sid).toBeTruthy();
      await useIssuer(ISSUER_B);
      try {
        const stranger = await clerk('stranger@other.org', 'user_same_id');
        expect(stranger.sid).toBeUndefined();
        expect(decodeURIComponent(stranger.location)).toMatch(/sso_error=/);
      } finally {
        await useIssuer(ISSUER_A);
      }
      expect((await clerk('issuer@acme.com', 'user_same_id')).sid).toBeTruthy();
    });

    it('shows linked logins to admins, and removing them ends sessions and asks for the password again', async () => {
      const user = await newPasswordUser('seen@acme.com');
      expect(user.ssoProviders).toEqual([]);
      await link('seen@acme.com', 'user_seen');
      const { sid } = await clerk('seen@acme.com', 'user_seen');
      expect(await linkedProviders(user.id)).toEqual(['clerk']);

      expect((await call('DELETE', `/admin/users/${user.id}/sso`, undefined, sid)).status).toBe(403);
      expect((await call('DELETE', `/admin/users/${user.id}/sso`, undefined, adminCookie)).status).toBe(200);
      expect(await linkedProviders(user.id)).toEqual([]);
      expect((await call('GET', '/auth/me', undefined, sid)).json?.user ?? null).toBeNull();
      const again = await clerk('seen@acme.com', 'user_seen');
      expect(again.sid).toBeUndefined();
      expect(again.link).toBeTruthy();
      expect((await call('DELETE', '/admin/users/nobody/sso', undefined, adminCookie)).status).toBe(404);
    });

    it('an admin password reset cuts off a linked login', async () => {
      const user = await newPasswordUser('reset@acme.com');
      await link('reset@acme.com', 'user_reset');
      expect((await call('PUT', `/admin/users/${user.id}/password`, { password: 'violet-harbor-31' }, adminCookie)).status).toBe(200);
      const after = await clerk('reset@acme.com', 'user_reset');
      expect(after.sid).toBeUndefined();
      expect(after.link).toBeTruthy();
    });

    it('a reset code cuts off a linked login too', async () => {
      const user = await newPasswordUser('code@acme.com');
      await link('code@acme.com', 'user_code');
      const issued = await call('POST', `/admin/users/${user.id}/code`, {}, adminCookie);
      const { AuthModule } = await import('../../platform/identity/auth.service');
      await new AuthModule().redeemCode(issued.json?.code, 'violet-harbor-31');
      expect(await linkedProviders(user.id)).toEqual([]);
    });

    it('tells the page whose link is pending from the cookie, and puts no email in the URL', async () => {
      await newPasswordUser('pending@acme.com');
      const first = await clerk('pending@acme.com', 'user_pending');
      expect(first.location).toBe('/?sso_link=1');
      const pending = await call('GET', '/auth/sso/link', undefined, first.link);
      expect(pending.json).toEqual({ pending: { email: 'pending@acme.com', provider: 'Clerk' } });
      expect(pending.headers.get('cache-control')).toBe('no-store');
      expect((await call('GET', '/auth/sso/link')).json).toEqual({ pending: null });
      expect((await call('GET', '/auth/sso/link', undefined, 'sso_link=forged')).json).toEqual({ pending: null });
    });
  });

  it("signs in through Fox's own Clerk app without a secret, and only from a registered address", async () => {
    const saved = await call('DELETE', '/admin/sign-in/providers/clerk', undefined, adminCookie);
    expect(saved.status).toBe(200);
    try {
      // This test server's address is not registered with Clerk, so the switch says so.
      expect((await call('GET', '/admin/sign-in', undefined, adminCookie)).json?.clerkSignInPage).toMatchObject({ builtIn: true, works: false });
      expect((await call('GET', '/admin/sign-in', undefined, adminCookie)).json?.enterpriseSso).toBe(false);
      vi.stubEnv('EDITION', 'enterprise');
      expect((await call('GET', '/admin/sign-in', undefined, adminCookie)).json?.enterpriseSso).toBe(true);
      const refused = await call('PUT', '/admin/sign-in/clerk-page', { enabled: true }, adminCookie);
      expect(refused.status).toBe(400);

      vi.stubEnv('APP_PUBLIC_URL', 'https://web.foxschema.com');
      expect((await call('PUT', '/admin/sign-in/clerk-page', { enabled: true }, adminCookie)).status).toBe(200);
      expect((await call('GET', '/auth/setup')).json?.signInPage).toBe('clerk');
      const start = await call('GET', '/auth/sso/clerk/start');
      const url = new URL(start.location);
      expect(url.searchParams.get('redirect_uri')).toBe('https://web.foxschema.com/api/auth/sso/clerk/callback');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');

      let sent = '';
      vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
        sent = init.body;
        return new Response('{}', { status: 400 });
      });
      const state = url.searchParams.get('state')!;
      await call('GET', `/auth/sso/clerk/callback?code=ok&state=${encodeURIComponent(state)}`, undefined, start.cookies[0]);
      const body = new URLSearchParams(sent);
      expect(body.get('code_verifier')).toBeTruthy();
      expect(body.has('client_secret')).toBe(false);

      // Reached at an unregistered address, it explains itself rather than sending people to a Clerk error.
      vi.stubEnv('APP_PUBLIC_URL', 'https://fox.acme.com');
      expect((await call('GET', '/auth/setup')).json?.signInPage).toBeNull();
      expect(decodeURIComponent((await call('GET', '/auth/sso/clerk/start')).location)).toContain('not at https://fox.acme.com');
    } finally {
      vi.unstubAllEnvs();
      await call('PUT', '/admin/sign-in/clerk-page', { enabled: false }, adminCookie);
      await call('PUT', '/admin/sign-in/providers/clerk', { clientId: 'clerk_oauth_id', clientSecret: 'clerk_oauth_secret', issuer: 'https://clerk.foxschema.com' }, adminCookie);
    }
  });

  it("always offers a way in with SSO beside the password form, which lets no stranger in", async () => {
    const offered = async () => (await call('GET', '/auth/sso/providers')).json?.providers;
    // An app of this install's own is offered as before, never beside Fox's.
    await call('DELETE', '/admin/sign-in/providers/clerk', undefined, adminCookie);
    expect(await offered()).toEqual([{ id: 'github', label: 'GitHub' }]);
    expect((await call('GET', '/auth/sso/clerk/start')).status).toBe(404);
    await call('DELETE', '/admin/sign-in/providers/github', undefined, adminCookie);
    try {
      const builtIn = { id: 'clerk', label: 'Google, GitHub or Microsoft' };
      expect(await offered()).toEqual([{ ...builtIn, unavailable: true }]);
      vi.stubEnv('APP_PUBLIC_URL', 'http://localhost:3210');
      expect(await offered()).toEqual([{ ...builtIn, unavailable: false }]);
      expect((await call('GET', '/auth/setup')).json?.signInPage).toBeNull();

      const signIn = async (email: string) => {
        const start = await call('GET', '/auth/sso/clerk/start');
        const state = new URL(start.location).searchParams.get('state')!;
        vi.stubGlobal('fetch', async (url: string | URL) =>
          Response.json(
            String(url).endsWith('/oauth/token')
              ? { access_token: 'at' }
              : { email, email_verified: true, user_id: `user_${email}` }
          )
        );
        return call('GET', `/auth/sso/clerk/callback?code=ok&state=${encodeURIComponent(state)}`, undefined, start.cookies[0]);
      };
      // Self-registration is ON by default: a new user can sign in via SSO without an invite code.
      const openRes = await signIn('welcome@other.org');
      const openSid = openRes.cookies.find((c) => c.startsWith('sid=') && c !== 'sid=');
      expect(openSid).toBeTruthy();
      const openMe = await call('GET', '/auth/me', undefined, openSid);
      expect((openMe.json?.user as { email: string; role: string })).toMatchObject({
        email: 'welcome@other.org',
        role: 'viewer',
      });

      // When an admin disables self-registration, invite-only mode blocks new users on built-in Clerk
      // unless Clerk sign-in page + auto-provision is explicitly enabled.
      vi.stubEnv('FOX_SELF_REGISTRATION', 'off');
      vi.stubEnv('SSO_AUTO_PROVISION', 'on');
      vi.stubEnv('SSO_ALLOWED_DOMAINS', '*');
      expect(decodeURIComponent((await signIn('stranger@other.org')).location)).toContain('No account for stranger@other.org');
      vi.stubEnv('SSO_CLERK_SIGN_IN_PAGE', 'on');
      expect((await signIn('chosen@other.org')).cookies.some((c) => c.startsWith('sid='))).toBe(true);
      vi.stubEnv('SSO_CLERK_SIGN_IN_PAGE', 'off');
      expect(await offered()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await call('PUT', '/admin/sign-in/providers/github', { clientId: 'gh_client', clientSecret: 'gh_secret' }, adminCookie);
      await call('PUT', '/admin/sign-in/providers/clerk', { clientId: 'clerk_oauth_id', clientSecret: 'clerk_oauth_secret', issuer: 'https://clerk.foxschema.com' }, adminCookie);
    }
  });

  it('a second tab starting a sign-in does not break the one under way in the first', async () => {
    const start = async (cookie = '') => {
      const res = await call('GET', '/auth/sso/clerk/start', undefined, cookie);
      return { state: new URL(res.location).searchParams.get('state')!, cookies: res.cookies };
    };
    const back = (state: string, cookie: string) =>
      call('GET', `/auth/sso/clerk/callback?code=ok&state=${encodeURIComponent(state)}`, undefined, cookie);
    // The provider refuses the code: reaching it at all proves the state was accepted.
    const exchange = vi.fn(async () => new Response('{"error":"invalid_grant"}', { status: 400 }));
    vi.stubGlobal('fetch', exchange);

    const first = await start();
    const second = await start(first.cookies[0]);
    // As a browser keeps them: a later cookie replaces an earlier one of the same name.
    const kept = new Map([first.cookies[0]!, second.cookies[0]!].map((c) => [c.split('=')[0], c]));
    const jar = [...kept.values()].join('; ');
    const done = await back(first.state, jar);
    expect(decodeURIComponent(done.location)).not.toContain('Invalid or expired SSO state');
    expect(exchange).toHaveBeenCalledTimes(1);
    // Used up: only the first tab's cookie is cleared, and its state is no use without it.
    expect(done.cookies).toEqual([`${first.cookies[0]!.split('=')[0]}=`]);
    expect(decodeURIComponent((await back(first.state, second.cookies[0]!)).location)).toContain('Invalid or expired');

    // Abandoned sign-ins do not pile up without end.
    const names = Array.from({ length: 10 }, (_, i) => `sso_state_${'x'.repeat(15)}${i}`);
    const crowded = await start(names.map((n) => `${n}=v`).join('; '));
    // The three oldest go, so that with the new one eight are left.
    expect(crowded.cookies.slice(0, -1)).toEqual(names.slice(0, 3).map((n) => `${n}=`));
  });

  it("says Clerk's page is the sign-in page only when an admin turned it on and Clerk is set up", async () => {
    const page = async () => (await call('GET', '/auth/setup')).json?.signInPage;
    const put = (b: unknown, cookie = adminCookie) => call('PUT', '/admin/sign-in/clerk-page', b, cookie);
    expect(await page()).toBeNull();
    expect((await put({ enabled: true }, '')).status).toBe(401);
    expect((await put({ enabled: 'yes' })).status).toBe(400);
    try {
      expect((await put({ enabled: true })).status).toBe(200);
      expect(await page()).toBe('clerk');
      expect((await call('GET', '/admin/sign-in', undefined, adminCookie)).json?.clerkSignInPage).toEqual({
        enabled: true,
        source: 'app',
        builtIn: false,
        works: true,
      });
      vi.stubEnv('SSO_CLERK_SIGN_IN_PAGE', 'off');
      expect(await page()).toBeNull();
      expect((await put({ enabled: true })).status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
      await put({ enabled: false });
    }
    expect(await page()).toBeNull();
  });

  it('refuses to turn auto-provisioning on without saying who may get in', async () => {
    const put = (b: unknown) => call('PUT', '/admin/sign-in/auto-provision', b, adminCookie);
    expect((await put({ enabled: false, allowedDomains: [] })).status).toBe(200);
    const open = await put({ enabled: true });
    expect(open.status).toBe(400);
    expect(open.json?.error).toMatch(/domain/i);
    expect((await put({ enabled: true, allowedDomains: ['*', 'acme.com'] })).status).toBe(400);
    expect((await put({ enabled: true, allowedDomains: ['*'] })).json?.autoProvision).toMatchObject({ enabled: true, allowedDomains: ['*'] });
    expect((await put({ allowedDomains: [] })).status).toBe(400);
    expect((await put({ enabled: false, allowedDomains: [] })).status).toBe(200);
  });

  it('scrubs raw SQL/driver errors in safeSsoError instead of leaking table or column names', () => {
    expect(safeSsoError(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.email'))).toBe(
      'SSO sign-in failed. Please try again.'
    );
    expect(safeSsoError(new Error('duplicate key value violates unique constraint "user_identities_pkey"'))).toBe(
      'SSO sign-in failed. Please try again.'
    );
    expect(safeSsoError(new Error('ER_DUP_ENTRY: Duplicate entry for key users.email'))).toBe(
      'SSO sign-in failed. Please try again.'
    );
    expect(safeSsoError(new Error('Incorrect password.'))).toBe('Incorrect password.');
  });

  it('allows first-run admin setup via SSO on a fresh local install and blocks it when a setup code is required', async () => {
    const { createFastifyApp } = await import('../../api/fastify-server');
    const { getStore } = await import('../../database/store');
    const { AuthModule } = await import('../../platform/identity/auth.service');
    const freshApp = await createFastifyApp({});
    await freshApp.listen({ port: 0, host: '127.0.0.1' });
    const freshBase = `http://127.0.0.1:${(freshApp.server.address() as { port: number }).port}/api`;
    const freshCall = async (
      method: string,
      path: string,
      cookie = '',
      extraHeaders: Record<string, string> = {}
    ) => {
      const res = await realFetch(`${freshBase}${path}`, {
        method,
        redirect: 'manual',
        headers: {
          ...(cookie ? { cookie } : {}),
          ...extraHeaders,
        },
      });
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      return {
        status: res.status,
        json,
        location: res.headers.get('location') ?? '',
        cookies: res.headers.getSetCookie().map((c) => c.split(';')[0]!),
      };
    };

    const store = await getStore();
    const savedUsers = await store.all<Record<string, string | number | null>>('SELECT * FROM users');
    const savedIdentities = await store.all<Record<string, string | number | null>>('SELECT * FROM user_identities');
    const savedWorkspaces = await store.all<Record<string, string | number | null>>('SELECT * FROM workspaces');
    const savedMembers = await store.all<Record<string, string | number | null>>('SELECT * FROM workspace_members');
    const savedSessions = await store.all<Record<string, string | number | null>>('SELECT * FROM sessions');

    const runClerkCallback = async (
      email: string,
      userId: string,
      extraHeaders: Record<string, string> = {}
    ) => {
      const start = await freshCall('GET', '/auth/sso/clerk/start', '', extraHeaders);
      const state = new URL(start.location).searchParams.get('state')!;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const json = (b: unknown) =>
            new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
          if (String(input).endsWith('/oauth/token')) return json({ access_token: 'at' });
          if (String(input).endsWith('/oauth/userinfo')) return json({ email, email_verified: true, user_id: userId });
          return realFetch(input, init);
        })
      );
      const back = await freshCall(
        'GET',
        `/auth/sso/clerk/callback?code=ok&state=${encodeURIComponent(state)}`,
        start.cookies[0],
        extraHeaders
      );
      vi.unstubAllGlobals();
      return back;
    };

    try {
      for (const table of ['sessions', 'user_identities', 'workspace_members', 'workspaces', 'users']) {
        await store.run(`DELETE FROM ${table}`);
      }

      // 1. Existing data + proxied request => setupCodeRequired is true => SSO first-run setup is blocked.
      await new AuthModule().ownerAccount();
      const blocked = await runClerkCallback('remote-first@acme.com', 'user_remote_first', {
        'x-forwarded-for': '203.0.113.7',
      });
      expect(blocked.status).toBe(302);
      expect(decodeURIComponent(blocked.location)).toContain(
        'Complete first-run administrator setup with your setup code before signing in with SSO.'
      );
      expect(blocked.cookies.find((c) => c.startsWith('sid=') && c !== 'sid=')).toBeUndefined();

      // 2. Direct local request => SSO creates first admin account and completes setup.
      for (const table of ['sessions', 'user_identities', 'workspace_members', 'workspaces', 'users']) {
        await store.run(`DELETE FROM ${table}`);
      }
      const created = await runClerkCallback('local-first@acme.com', 'user_local_first');
      expect(created.status).toBe(302);
      expect(created.location).toBe('/');
      const sid = created.cookies.find((c) => c.startsWith('sid=') && c !== 'sid=');
      expect(sid).toBeTruthy();

      const me = await freshCall('GET', '/auth/me', sid);
      expect(me.status).toBe(200);
      expect(me.json?.user).toMatchObject({ email: 'local-first@acme.com', role: 'admin' });
      expect(me.json?.workspace).toMatchObject({ personal: true, role: 'owner' });
      expect((await freshCall('GET', '/auth/setup')).json?.setupRequired).toBe(false);
    } finally {
      await freshApp.close();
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
});
