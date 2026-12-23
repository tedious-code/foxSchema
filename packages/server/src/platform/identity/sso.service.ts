/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SSO with Google, Microsoft and GitHub (OAuth 2 authorization code + PKCE).
 *
 * Providers are configured by environment variables or on the admin screen
 * (`sign-in-settings.service.ts`); a provider's button appears once it has a
 * client id and secret. SSO signs in an existing account by email, so the one
 * thing this file must get right is that the email is one the provider has
 * verified belongs to the person:
 *
 *   Google     `email_verified` must be true.
 *   GitHub     the primary, verified address from /user/emails — never the
 *              profile's public email, which is not checked.
 *   Microsoft  the `email` claim is whatever a tenant's admin typed, so with
 *              the multi-tenant `common` endpoint anyone who runs a tenant
 *              could claim any address ("nOAuth"). Accepted only from a
 *              personal Microsoft account, from the one tenant this install is
 *              configured for, or when Microsoft marks the domain verified
 *              (`xms_edov`).
 */
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { AppRequest } from '../http/types';
import { createPublicFetch, type PublicFetch, type PublicFetchLookup } from '../http/public-fetch';
import {
  allowLocalOidcIssuer,
  assertPublicOidcHost,
  isPrivateOrReservedIp,
  type SsoProviderConfig,
} from './sign-in-settings.service';

export type { SsoProviderConfig, SsoProviderId } from './sign-in-settings.service';

/**
 * Read-only Google Cloud access, asked for at Google sign-in when an admin
 * turns that on. The same scope Connect Google Cloud asks for
 * (`GCP_CLOUD_READONLY_SCOPE` in internal/gcp-oauth.ts; a test keeps them equal).
 */
export const GOOGLE_CLOUD_SCOPE = 'https://www.googleapis.com/auth/cloud-platform.read-only';

/** The tenant personal Microsoft accounts (outlook.com, hotmail.com…) sign in from. */
export const MICROSOFT_CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const MULTI_TENANT = new Set(['common', 'organizations', 'consumers']);

interface Endpoints {
  authorize: string;
  token: string;
  userinfo: string;
  scope: string;
}

function endpoints(p: SsoProviderConfig): Endpoints {
  switch (p.id) {
    case 'google':
      return {
        authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
        token: 'https://oauth2.googleapis.com/token',
        userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
        scope: 'openid email profile',
      };
    case 'microsoft': {
      const t = encodeURIComponent(p.tenant || 'common');
      return {
        authorize: `https://login.microsoftonline.com/${t}/oauth2/v2.0/authorize`,
        token: `https://login.microsoftonline.com/${t}/oauth2/v2.0/token`,
        userinfo: 'https://graph.microsoft.com/oidc/userinfo',
        scope: 'openid email profile',
      };
    }
    case 'github':
      return {
        authorize: 'https://github.com/login/oauth/authorize',
        token: 'https://github.com/login/oauth/access_token',
        userinfo: 'https://api.github.com/user',
        scope: 'read:user user:email',
      };
    case 'clerk': {
      const base = (p.issuer || '').replace(/\/+$/, '');
      if (!base) throw new Error('Clerk issuer URL is not configured.');
      return {
        authorize: `${base}/oauth/authorize`,
        token: `${base}/oauth/token`,
        userinfo: `${base}/oauth/userinfo`,
        // Clerk OAuth Applications enable `profile`, `email`, and `offline_access`
        // by default (`openid` is off unless manually enabled, causing `invalid_scope`).
        scope: 'profile email',
      };
    }
  }
}

/**
 * The address the provider sends the browser back to.
 *
 * Without a configured public URL it is the address the browser used, which
 * behind a proxy — the Vite dev server included — is `X-Forwarded-Host`, not
 * the proxy's own `Host`. Taking `Host` sent people back to the bare API
 * port, which serves no page, so sign-in ended on a blank screen. `req.host`
 * reads the forwarded value only from a trusted proxy (see `trustProxy`).
 */
export function redirectUri(req: AppRequest, providerId: string, publicUrl: string): string {
  const base = publicUrl || `${req.protocol}://${req.host}`;
  return `${base.replace(/\/$/, '')}/api/auth/sso/${providerId}/callback`;
}

/** The address people reach this install at, by the same rule; empty for a Host header that is no host. */
export function installOrigin(req: AppRequest, publicUrl: string): string {
  try {
    return new URL(redirectUri(req, 'clerk', publicUrl)).origin;
  } catch {
    return '';
  }
}

/** A PKCE verifier, and the challenge sent with the authorize request. */
export function newPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/**
 * `googleCloud`: Google only — also ask for read-only Google Cloud access,
 * offline, so the first grant returns a refresh token. Google sends one only
 * the first time the person grants the scope to this app; later sign-ins
 * skip the consent screen and send none.
 */
export function authorizeUrl(
  p: SsoProviderConfig,
  redirect: string,
  state: string,
  challenge: string,
  opts: { googleCloud?: boolean } = {}
): string {
  const e = endpoints(p);
  const googleCloud = p.id === 'google' && opts.googleCloud === true;
  const params = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: googleCloud ? `${e.scope} ${GOOGLE_CLOUD_SCOPE}` : e.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  if (p.id === 'google') {
    params.set('access_type', googleCloud ? 'offline' : 'online');
    if (googleCloud) params.set('include_granted_scopes', 'true');
    params.set('prompt', 'select_account');
  }
  if (p.id === 'microsoft') params.set('prompt', 'select_account');
  // Clerk stays signed in after Fox signs out, and would hand the same person
  // back without asking. This shows its sign-in page and ends that session.
  if (p.id === 'clerk') params.set('prompt', 'login');
  return `${e.authorize}?${params.toString()}`;
}

interface JsonRecord {
  [k: string]: unknown;
}

/**
 * The claims of an ID token received straight from the provider's token
 * endpoint over TLS. OIDC lets a client that got the token that way skip the
 * signature check (Core 1.0 §3.1.3.7), which is the only way this reads one.
 */
export function idTokenClaims(idToken: unknown): JsonRecord {
  if (typeof idToken !== 'string') return {};
  const payload = idToken.split('.')[1];
  if (!payload) return {};
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as JsonRecord;
  } catch {
    return {};
  }
}

/**
 * Whether a Microsoft sign-in's email can be trusted, from its ID token
 * claims and this install's tenant setting.
 */
export function microsoftEmailTrusted(claims: JsonRecord, configuredTenant: string | undefined): boolean {
  const tid = String(claims.tid ?? '').toLowerCase();
  if (!tid) return false;
  if (tid === MICROSOFT_CONSUMER_TENANT) return true;
  if (claims.xms_edov === true || claims.xms_edov === 1 || claims.xms_edov === '1') return true;
  const tenant = (configuredTenant || 'common').toLowerCase();
  if (MULTI_TENANT.has(tenant)) return false;
  // A single-tenant app: Microsoft only issues tokens for that tenant, whose
  // admin is the one who set this install up.
  return /^[0-9a-f-]{36}$/.test(tenant) ? tid === tenant : true;
}

const UNVERIFIED = 'The provider did not confirm that this email address is yours.';

export interface SignInResult {
  /** The verified email, lower case. */
  email: string;
  /** Immutable provider subject ID (Clerk `sub`, Google `sub`, GitHub `id`, etc.). */
  subject?: string;
  /**
   * Google only, and only when the person granted read-only Google Cloud
   * access and Google returned a refresh token for it (the first grant).
   */
  googleCloud?: { refreshToken: string };
}

/** Exchange the auth code for tokens, then return the verified email. */
export async function fetchVerifiedEmail(
  p: SsoProviderConfig,
  code: string,
  redirect: string,
  codeVerifier: string
): Promise<string> {
  return (await exchangeSignInCode(p, code, redirect, codeVerifier)).email;
}

const OUTBOUND_TIMEOUT_MS = 10_000;

/**
 * Who vouches for a subject, as `user_identities.provider` stores it. A Clerk
 * user id means something only within its own Clerk instance, so the issuer is
 * part of the key: pointing Fox at another instance must not let that one's
 * ids open accounts linked under the first.
 */
export function identityProviderKey(p: Pick<SsoProviderConfig, 'id' | 'issuer'>): string {
  return p.id === 'clerk' ? `clerk:${(p.issuer ?? '').trim().replace(/\/+$/, '').toLowerCase()}` : p.id;
}

/**
 * How to reach a Clerk issuer: an admin typed its address, so only a public
 * host, connected to at the address that was checked. A loopback issuer is
 * for local development and uses plain `fetch`.
 */
async function clerkFetch(tokenUrl: string, lookup?: PublicFetchLookup): Promise<PublicFetch | null> {
  const host = new URL(tokenUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (host === 'localhost' || host === '127.0.0.1') {
    if (allowLocalOidcIssuer()) return null;
    throw new Error('Clerk issuer URL cannot use localhost or 127.0.0.1 in production.');
  }
  const pub = await createPublicFetch({ isBlocked: isPrivateOrReservedIp, ...(lookup ? { lookup } : {}) });
  try {
    // A literal address never reaches the lookup, and without the pinned
    // connector the check has to come first.
    if (!pub.pinned || isIP(host) !== 0) await assertPublicOidcHost(host, lookup);
  } catch (error: unknown) {
    await pub.close();
    throw error;
  }
  return pub;
}

/** Exchange the auth code for tokens: the verified email, and a Google Cloud grant if one came with it. */
export async function exchangeSignInCode(
  p: SsoProviderConfig,
  code: string,
  redirect: string,
  codeVerifier: string,
  opts?: { lookup?: PublicFetchLookup }
): Promise<SignInResult> {
  const pub = p.id === 'clerk' ? await clerkFetch(endpoints(p).token, opts?.lookup) : null;
  try {
    return await exchangeWith(pub?.fetch ?? ((url, init) => fetch(url, init)), p, code, redirect, codeVerifier);
  } finally {
    await pub?.close();
  }
}

async function exchangeWith(
  request: PublicFetch['fetch'],
  p: SsoProviderConfig,
  code: string,
  redirect: string,
  codeVerifier: string
): Promise<SignInResult> {
  const e = endpoints(p);
  const tokenRes = await request(e.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: p.clientId,
      // A public client has none, and proves itself with the PKCE verifier.
      ...(p.clientSecret ? { client_secret: p.clientSecret } : {}),
      code,
      redirect_uri: redirect,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    }).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
  });
  if (!tokenRes.ok) throw new Error(`Token exchange failed (${tokenRes.status})`);
  const tok = (await tokenRes.json()) as JsonRecord;
  const accessToken = tok.access_token as string | undefined;
  if (!accessToken) throw new Error('No access token returned by the provider.');
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'User-Agent': 'FoxSchema' };

  let email = '';
  let subject = '';
  if (p.id === 'github') {
    const emRes = await request('https://api.github.com/user/emails', {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    });
    if (!emRes.ok) throw new Error(`Could not read your GitHub email addresses (${emRes.status})`);
    const emails = (await emRes.json()) as { email: string; primary: boolean; verified: boolean }[];
    email = emails.find((x) => x.primary && x.verified)?.email ?? '';
    if (!email) throw new Error('Your GitHub account has no verified primary email address.');
    try {
      const userRes = await request(e.userinfo, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
      });
      if (userRes?.ok) {
        const profile = (await userRes.json()) as JsonRecord;
        if (profile.id !== undefined && profile.id !== null) subject = String(profile.id);
      }
    } catch {
      // Optional immutable subject lookup; verified primary email still proceeds.
    }
  } else if (p.id === 'google' || p.id === 'clerk') {
    const uiRes = await request(e.userinfo, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    });
    if (!uiRes.ok) throw new Error(`Could not read profile (${uiRes.status})`);
    const ui = (await uiRes.json()) as JsonRecord;
    if (ui.email_verified !== true && ui.email_verified !== 'true') throw new Error(UNVERIFIED);
    email = String(ui.email ?? '');
    let userinfoSubject = '';
    if (typeof ui.sub === 'string' && ui.sub.trim()) {
      userinfoSubject = ui.sub.trim();
    } else if (p.id === 'clerk' && typeof ui.user_id === 'string' && ui.user_id.trim()) {
      userinfoSubject = ui.user_id.trim();
    }
    subject = userinfoSubject;
    if (p.id === 'clerk') {
      if (typeof tok.id_token === 'string' && tok.id_token) {
        const claims = idTokenClaims(tok.id_token);
        if (typeof claims.iss === 'string' && claims.iss.trim()) {
          const tokenIss = claims.iss.trim().replace(/\/+$/, '');
          const expectedIss = (p.issuer ?? '').trim().replace(/\/+$/, '');
          if (tokenIss !== expectedIss) {
            throw new Error('OIDC ID token issuer mismatch.');
          }
        }
        if (claims.aud !== undefined && claims.aud !== null) {
          const audMatches =
            claims.aud === p.clientId || (Array.isArray(claims.aud) && claims.aud.includes(p.clientId));
          if (!audMatches) {
            throw new Error('OIDC ID token audience mismatch.');
          }
        }
        const claimSub = typeof claims.sub === 'string' ? claims.sub.trim() : '';
        if (claimSub && userinfoSubject && claimSub !== userinfoSubject) {
          throw new Error('OIDC subject mismatch between ID token and userinfo.');
        }
        if (!subject && claimSub) {
          subject = claimSub;
        }
      }
      if (!subject) {
        throw new Error('Clerk did not return a user subject identifier.');
      }
    }
  } else {
    const claims = idTokenClaims(tok.id_token);
    if (!microsoftEmailTrusted(claims, p.tenant)) {
      throw new Error(
        `${UNVERIFIED} Microsoft work accounts sign in only when an administrator sets this install's Microsoft tenant.`
      );
    }
    email = String(claims.email ?? '');
    if (typeof claims.oid === 'string' && claims.oid.trim()) subject = claims.oid.trim();
    else if (typeof claims.sub === 'string' && claims.sub.trim()) subject = claims.sub.trim();
  }

  if (!email || !email.includes('@')) throw new Error('The provider did not return an email address.');

  // Google lets a person untick a scope on the consent screen: keep the
  // refresh token only when the cloud scope is among those granted.
  const granted = typeof tok.scope === 'string' ? tok.scope.split(/\s+/) : [];
  const refreshToken = typeof tok.refresh_token === 'string' ? tok.refresh_token : '';
  const googleCloud =
    p.id === 'google' && refreshToken && granted.includes(GOOGLE_CLOUD_SCOPE) ? { refreshToken } : undefined;
  return {
    email: email.trim().toLowerCase(),
    ...(subject ? { subject } : {}),
    ...(googleCloud ? { googleCloud } : {}),
  };
}
