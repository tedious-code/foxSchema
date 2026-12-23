import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import type { AppRequest } from '../../platform/http/types';
import { Router } from '../../platform/http/router';
import { AuthModule, SignInLockedError, type AuthUser } from '../../platform/identity/auth.service';
import { decryptSecret, encryptSecret, newToken } from '../../platform/crypto/crypto';
import { readCookie, secureCookie, setSessionCookie } from '../../platform/identity/auth.guard';
import { authorizeUrl, exchangeSignInCode, identityProviderKey, installOrigin, newPkce, redirectUri } from '../../platform/identity/sso.service';
import { DEFAULT_CLERK_ORIGINS, defaultClerkAddressError, SignInSettings } from '../../platform/identity/sign-in-settings.service';
import { SsoBroker } from '../../platform/identity/sso-broker';
import { sendError } from '../../platform/http/respond';
import { setCookie, clearCookie } from '../../platform/http/reply';
import { rateLimit } from '../../platform/guards/rate-limit';
import { redactCredentials } from '../../platform/http/redact';

const STATE_COOKIE = 'sso_state';
const LINK_COOKIE = 'sso_link';
const STATE_PATH = '/api/auth/sso';
const LINK_TTL_MS = 10 * 60 * 1000;
/** Long enough to sign up at the provider, confirm an email and come back. */
const STATE_TTL_MS = 60 * 60 * 1000;
/** Sign-ins one browser may have open at once; the oldest is dropped after that. */
const MAX_OPEN_SIGN_INS = 8;

/**
 * Each sign-in keeps its own cookie, named after its state. One shared cookie
 * meant that a second Fox tab broke the sign-in under way in the first.
 */
const stateCookieName = (state: string) => `${STATE_COOKIE}_${state.slice(0, 16)}`;

/** Sign-ins this browser has open, oldest first (the order browsers send cookies in). */
function openSignIns(req: AppRequest): string[] {
  return String(req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.split('=')[0]!.trim())
    .filter((name) => /^sso_state_[\w-]{16}$/.test(name));
}

/** Read and use up the cookie of the sign-in that `state` belongs to: its parts, or none. */
function takeState(req: AppRequest, res: FastifyReply, state: string, parts: number): string[] {
  const name = stateCookieName(state);
  if (!openSignIns(req).includes(name)) return [];
  const value = (readCookie(req, name) ?? '').split('.');
  clearCookie(res, name, { path: STATE_PATH });
  return value.length === parts ? value : [];
}

interface PendingLink {
  purpose: 'sso_link';
  userId: string;
  email: string;
  /** The identity's provider key, and the provider's name for the page. */
  provider: string;
  label: string;
  subject: string;
  exp: number;
  /** A Google Cloud grant that came with the sign-in: Google sends it only once, so it waits here. */
  googleCloudRefreshToken?: string;
}

/** The link waiting in this browser's cookie, or null when there is none, it expired, or it is not ours. */
function readPendingLink(req: AppRequest): PendingLink | null {
  const raw = readCookie(req, LINK_COOKIE);
  if (!raw) return null;
  try {
    const p = JSON.parse(decryptSecret(raw)) as PendingLink;
    const valid =
      p?.purpose === 'sso_link' && p.userId && p.provider && p.subject && typeof p.exp === 'number' && Date.now() <= p.exp;
    return valid ? p : null;
  } catch {
    return null;
  }
}

const INTERNAL_SQL_ERROR = /SQLITE_|UNIQUE constraint|FOREIGN KEY constraint|duplicate key|ER_DUP_ENTRY|syntax error/i;

export function safeSsoError(error: unknown): string {
  const raw = error instanceof Error ? error.message : 'SSO sign-in failed';
  if (INTERNAL_SQL_ERROR.test(raw)) return 'SSO sign-in failed. Please try again.';
  return redactCredentials(raw).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 240) || 'SSO sign-in failed';
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * What the Fox sign-in service says when it sends someone back without an
 * assertion. Only these reach the sign-in page: the `error` query is in the
 * URL, so anyone can craft a link that carries their own words.
 */
const BROKER_ERRORS = new Set([
  'Too many sign-in attempts. Try again in a few minutes.',
  'That sign-in method is not available on the Fox sign-in service.',
  'That sign-in method is no longer available.',
  'Sign-in was cancelled.',
  'The provider sent no sign-in code.',
  'The provider did not accept the sign-in. Try again.',
  'Google did not return an email address.',
  'Google has not verified this email address.',
  'Your GitHub account has no verified primary email address.',
]);

export function brokerErrorMessage(error: string): string {
  return BROKER_ERRORS.has(error) ? error : 'The Fox sign-in service could not sign you in. Start the sign-in again.';
}

/** The callback path segment for sign-ins through the Fox sign-in service. */
export const BROKER_CALLBACK = 'broker';

/**
 * Saves the Google Cloud access a Google sign-in brought, for `user`. Given by
 * the auth feature's composition (the store lives with the secrets feature).
 */
export type ConnectGoogleCloudAtSignIn = (
  user: AuthUser,
  grant: { refreshToken: string; email: string }
) => Promise<void>;

/** SSO (OAuth2/OIDC) routes — mounted at /api/auth/sso. */
export function createSsoRoutes(
  auth: AuthModule,
  settings = new SignInSettings(),
  broker = new SsoBroker(),
  connectGoogleCloud?: ConnectGoogleCloudAtSignIn
): Router {
  /**
   * Asked for only with this install's own Google app, only when an admin
   * turned it on, and never when Google Cloud has a client of its own: a
   * token granted to the sign-in client would not refresh with that one.
   */
  const googleCloudAtSignIn = async (providerId: string) => {
    if (providerId !== 'google' || !connectGoogleCloud) return false;
    const { enabled, dedicatedClient } = await settings.googleCloudAtSignIn();
    return enabled && !dedicatedClient;
  };

  /**
   * Keep the Google Cloud access a sign-in brought. The sign-in stands
   * whatever happens here: the person can still connect from Credentials →
   * Cloud providers.
   */
  const saveGoogleCloud = async (req: AppRequest, user: AuthUser, refreshToken: string, email: string) => {
    if (!connectGoogleCloud || !(await googleCloudAtSignIn('google'))) return;
    try {
      await connectGoogleCloud(user, { refreshToken, email });
    } catch (error: unknown) {
      req.log.warn({ reason: error instanceof Error ? error.message : 'unknown' }, 'Google Cloud was not connected at sign-in');
    }
  };

  const router = Router();
  const ssoLimiter = rateLimit({ name: 'sso', windowMs: 15 * 60 * 1000, max: 60 });
  const stateCookie = (req: AppRequest, res: FastifyReply, state: string, value: string) => {
    for (const old of openSignIns(req).slice(0, -(MAX_OPEN_SIGN_INS - 1))) clearCookie(res, old, { path: STATE_PATH });
    setCookie(res, stateCookieName(state), value, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie(res),
      maxAge: STATE_TTL_MS,
      path: STATE_PATH,
    });
  };

  /**
   * Providers the Fox sign-in service adds: only when an admin turned it on,
   * and only those this install has not configured itself (its own app wins).
   */
  const brokered = async () => {
    if (!(await settings.broker()).enabled) return [];
    const own = new Set((await settings.providers()).map((p) => p.id));
    return (await broker.providers()).filter((p) => !own.has(p.id));
  };

  // Which providers are configured (drives which buttons the login shows).
  router.get('/providers', async (_req: AppRequest, res: FastifyReply) => {
    res.header('cache-control', 'no-store');
    const providers = await settings.providers();
    res.send({
      providers: [
        ...providers.map((p) => ({ id: p.id, label: p.label })),
        ...(await brokered()).map((p) => ({ id: p.id, label: p.label })),
      ],
    });
  });

  // Begin the flow: remember state + PKCE verifier in a short-lived cookie,
  // then send the browser to the provider.
  router.get('/:provider/start', ssoLimiter, async (req: AppRequest, res: FastifyReply) => {
    const id = String(req.params.provider);
    const provider = await settings.provider(id);
    if (!provider && (await brokered()).some((p) => p.id === id)) {
      // Through the Fox sign-in service: its assertion must come back carrying
      // this nonce, which only this browser holds.
      const nonce = newToken();
      stateCookie(req, res, nonce, `${nonce}.broker`);
      const { url } = await settings.publicUrl();
      res.redirect(broker.startUrl(id, redirectUri(req, BROKER_CALLBACK, url), nonce));
      return;
    }
    if (!provider) {
      // Plain text here would be the one error in the API a client cannot
      // parse; the SSO flow is reached from a browser redirect, but the
      // response is still ours to keep consistent.
      sendError(res, 'not_found', 'Unknown or unconfigured SSO provider');
      return;
    }
    const { url } = await settings.publicUrl();
    const origin = installOrigin(req, url);
    if (provider.builtIn && !DEFAULT_CLERK_ORIGINS.includes(origin)) {
      res.redirect('/?sso_error=' + encodeURIComponent(defaultClerkAddressError(origin)));
      return;
    }
    const state = newToken();
    const pkce = newPkce();
    stateCookie(req, res, state, `${provider.id}.${state}.${pkce.verifier}`);
    const googleCloud = await googleCloudAtSignIn(provider.id);
    res.redirect(authorizeUrl(provider, redirectUri(req, provider.id, url), state, pkce.challenge, { googleCloud }));
  });

  // The Fox sign-in service redirects back here with ?assertion&state.
  router.get(`/${BROKER_CALLBACK}/callback`, ssoLimiter, async (req: AppRequest, res: FastifyReply) => {
    try {
      if (!(await settings.broker()).enabled) throw new Error('The Fox sign-in service is turned off on this install.');
      const error = typeof req.query.error === 'string' ? req.query.error : '';
      const assertion = typeof req.query.assertion === 'string' ? req.query.assertion : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const [nonce = '', kind = ''] = takeState(req, res, state, 2);
      if (error) throw new Error(brokerErrorMessage(error));
      if (!assertion || !state || !nonce || kind !== 'broker' || !sameText(state, nonce)) {
        throw new Error('Invalid or expired SSO state. Start the sign-in again.');
      }
      const { url } = await settings.publicUrl();
      const { email } = await broker.verify(assertion, {
        audience: redirectUri(req, BROKER_CALLBACK, url),
        nonce,
      });
      const { token } = await auth.loginWithEmail(email, { allowAdmins: (await settings.brokerAdmins()).allowed });
      setSessionCookie(res, token);
      res.redirect('/');
    } catch (error: unknown) {
      res.redirect('/?sso_error=' + encodeURIComponent(safeSsoError(error)));
    }
  });

  // Provider redirects back here with ?code&state.
  router.get('/:provider/callback', ssoLimiter, async (req: AppRequest, res: FastifyReply) => {
    try {
      const provider = await settings.provider(String(req.params.provider));
      if (!provider) throw new Error('Unknown SSO provider');

      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const [cookieProvider = '', expected = '', verifier = ''] = takeState(req, res, state, 3);
      if (
        !code ||
        !state ||
        !cookieProvider ||
        !expected ||
        !verifier ||
        !sameText(cookieProvider, provider.id) ||
        !sameText(state, expected)
      ) {
        throw new Error('Invalid or expired SSO state. Start the sign-in again.');
      }

      const { url } = await settings.publicUrl();
      const signIn = await exchangeSignInCode(provider, code, redirectUri(req, provider.id, url), verifier);
      const resolved = await auth.resolveSsoSignIn({
        provider: identityProviderKey(provider),
        subject: signIn.subject,
        email: signIn.email,
        autoProvision: await settings.autoProvision(),
      });
      if (resolved.kind === 'link_required') {
        const pending: PendingLink = {
          purpose: 'sso_link',
          userId: resolved.userId,
          email: resolved.email,
          provider: resolved.provider,
          label: provider.label,
          subject: resolved.subject,
          exp: Date.now() + LINK_TTL_MS,
          ...(signIn.googleCloud ? { googleCloudRefreshToken: signIn.googleCloud.refreshToken } : {}),
        };
        setCookie(res, LINK_COOKIE, encryptSecret(JSON.stringify(pending)), {
          httpOnly: true,
          sameSite: 'lax',
          secure: secureCookie(res),
          maxAge: LINK_TTL_MS,
          path: STATE_PATH,
        });
        // The page asks GET /link whose link this is. Nothing about it goes in
        // the URL, which lands in histories and logs and which anyone can craft.
        res.redirect('/?sso_link=1');
        return;
      }
      const { user, token } = resolved;
      if (signIn.googleCloud) await saveGoogleCloud(req, user, signIn.googleCloud.refreshToken, signIn.email);
      setSessionCookie(res, token);
      // When Fox opens Clerk's page by itself, the page must be able to tell a
      // session the browser did not keep from one never started, or it would
      // send the person round again without end.
      res.redirect((await settings.signInPage(installOrigin(req, url))) === provider.id ? '/?signed_in=1' : '/');
    } catch (error: unknown) {
      res.redirect('/?sso_error=' + encodeURIComponent(safeSsoError(error)));
    }
  });

  // Whose link is waiting for a password, from the cookie only this browser holds.
  router.get('/link', async (req: AppRequest, res: FastifyReply) => {
    res.header('cache-control', 'no-store');
    const pending = readPendingLink(req);
    res.send({ pending: pending ? { email: pending.email, provider: pending.label } : null });
  });

  // Confirm password to link a pending SSO/Clerk identity to an existing manual account.
  router.post('/link', ssoLimiter, async (req: AppRequest, res: FastifyReply) => {
    const pending = readPendingLink(req);
    if (!pending) {
      clearCookie(res, LINK_COOKIE, { path: STATE_PATH });
      sendError(res, 'invalid_input', 'Your link session expired. Start SSO sign-in again.');
      return;
    }
    const { password } = (req.body ?? {}) as { password?: unknown };
    if (typeof password !== 'string' || !password) {
      sendError(res, 'invalid_input', 'Enter your existing account password to confirm.');
      return;
    }
    try {
      const { user, token } = await auth.linkIdentityWithPassword({
        userId: pending.userId,
        password,
        provider: pending.provider,
        subject: pending.subject,
        email: pending.email,
        address: req.ip,
      });
      if (pending.googleCloudRefreshToken) {
        await saveGoogleCloud(req, user, pending.googleCloudRefreshToken, pending.email);
      }
      clearCookie(res, LINK_COOKIE, { path: STATE_PATH });
      setSessionCookie(res, token);
      res.send({ ok: true, user });
    } catch (error: unknown) {
      if (error instanceof SignInLockedError) {
        res.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)));
        sendError(res, 'rate_limited', error.message);
        return;
      }
      sendError(res, 'unauthenticated', safeSsoError(error));
    }
  });

  router.post('/link/cancel', async (_req: AppRequest, res: FastifyReply) => {
    clearCookie(res, LINK_COOKIE, { path: STATE_PATH });
    res.send({ ok: true });
  });

  return router;
}
