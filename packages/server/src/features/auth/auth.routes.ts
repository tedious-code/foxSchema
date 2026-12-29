/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { clearCookie } from '../../platform/http/reply';
import type { FastifyReply } from 'fastify';
import type { AppRequest } from '../../platform/http/types';
import { Router } from '../../platform/http/router';
import { AuthModule, SESSION_COOKIE, SignInLockedError, type AuthUser } from '../../platform/identity/auth.service';
import { AuthMailer } from '../../platform/identity/auth-mail';
import { DemoMode } from '../../platform/identity/demo-mode.service';
import { SignInSettings } from '../../platform/identity/sign-in-settings.service';
import { installOrigin } from '../../platform/identity/sso.service';
import { SignupModule } from '../users';
import { AppSettingsStore } from '../../platform/settings/app-settings.service';
import { sendError } from '../../platform/http/respond';
import { READ_ONLY_ACCOUNT } from '../../platform/authorization/read-only';
import { ServiceError } from '../../platform/contracts/actor';
import { rateLimit } from '../../platform/guards/rate-limit';
import { getLogger } from '../../platform/logger/logger';
import { isDirectLocalRequest, launchLinksAllowed, resetSetupCode, setupCode, setupCodeMatches } from '../../platform/identity/setup-code';
import { readCookie, requestedWorkspace, setSessionCookie } from '../../platform/identity/auth.guard';

export function createAuthRoutes(
  auth: AuthModule,
  mailer = new AuthMailer(),
  signup = new SignupModule(new AppSettingsStore()),
  demo = new DemoMode(),
  settings = new SignInSettings()
): Router {
  const router = Router();

  /**
   * A new account's owner ticked "Email me Fox news": pass it on to the
   * subscriber list, after the reply, and never let it fail the sign-up.
   */
  const subscribeIfAsked = (wanted: unknown, email: string) => {
    if (wanted !== true) return;
    signup.subscribeNewAccount(email).catch((error: unknown) => {
      getLogger().warn(
        `Could not add a new account to the Fox news list: ${error instanceof Error ? error.message : String(error)}`
      );
    });
  };

  // Sign-in is the only way in, so it is what gets guessed at. Per address,
  // before any account exists to charge.
  const signInLimiter = rateLimit({ name: 'sign-in', windowMs: 15 * 60 * 1000, max: 20 });
  // Asking for a reset sends email, and a code is guessed at here: fewer.
  const resetLimiter = rateLimit({ name: 'password-reset', windowMs: 15 * 60 * 1000, max: 10 });

  // Opt-in self-registration: closed by default (invite-only) unless an admin
  // explicitly enables it. Always creates a least-privilege non-admin account.
  router.post('/register', signInLimiter, async (req: AppRequest, res: FastifyReply) => {
    if (!(await settings.selfRegistration()).enabled) {
      sendError(res, 'forbidden', 'Accounts are created by an administrator. Ask yours to add you.');
      return;
    }
    if ((await auth.setupState()).setupRequired) {
      sendError(res, 'conflict', 'Complete first-run setup first.');
      return;
    }
    const { email, password, news, subscribe } = (req.body ?? {}) as {
      email?: unknown;
      password?: unknown;
      news?: unknown;
      subscribe?: unknown;
    };
    if (typeof email !== 'string' || typeof password !== 'string') {
      sendError(res, 'invalid_input', 'Email and password are required.');
      return;
    }
    try {
      const { user, token } = await auth.registerUser(email, password);
      setSessionCookie(res, token);
      res.send({ user });
      subscribeIfAsked(news === true || subscribe === true, user.email);
    } catch (error: unknown) {
      if (error instanceof ServiceError) {
        sendError(res, error.code, error.message);
        return;
      }
      sendError(res, 'invalid_input', error instanceof Error ? error.message : 'Registration failed');
    }
  });

  /**
   * What the app needs before anyone signs in, read once at startup: whether
   * first-run setup is open and this caller needs the setup code, and whether
   * the install is a demo (with, only then, the admin's sign-in hint).
   */
  router.get('/setup', async (req: AppRequest, res: FastifyReply) => {
    const [state, demoView, signInPage, selfReg] = await Promise.all([
      auth.setupState(),
      demo.publicView(),
      settings.publicUrl().then(({ url }) => settings.signInPage(installOrigin(req, url))),
      settings.selfRegistration(),
    ]);
    const codeRequired = state.setupRequired && !isDirectLocalRequest(req);
    if (codeRequired) announceSetupCode();
    res.send({
      ...state,
      setupCodeRequired: codeRequired,
      demo: demoView,
      signInPage,
      selfRegistration: selfReg.enabled,
    });
  });

  router.post('/setup', signInLimiter, async (req: AppRequest, res: FastifyReply) => {
    const { email, password, code, subscribe } = (req.body ?? {}) as {
      email?: string;
      password?: string;
      code?: string;
      subscribe?: unknown;
    };
    const state = await auth.setupState();
    if (!state.setupRequired) {
      sendError(res, 'conflict', 'Setup is already complete. Sign in instead.');
      return;
    }
    // Someone who came in by launch link already proved they run the install.
    const launched = (await auth.resolveSession(readCookie(req, SESSION_COOKIE)))?.launch === true;
    if (!launched && !isDirectLocalRequest(req) && !setupCodeMatches(code)) {
      announceSetupCode();
      sendError(res, 'forbidden', 'Enter the setup code printed in the Fox server log.');
      return;
    }
    try {
      const { user, token } = await auth.completeSetup(email ?? '', password ?? '');
      resetSetupCode();
      announced = false;
      setSessionCookie(res, token);
      res.send({ user });
      subscribeIfAsked(subscribe, user.email);
      // The account form already offered Fox news, and a launch session never
      // saw the separate signup wizard: don't ask again on the next load.
      if (launched) {
        signup.skip().catch((error: unknown) => {
          getLogger().warn(
            `Could not record the signup offer as answered: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      }
      // After the reply: the account exists whether or not the mail goes out,
      // and the app offers to send the code again.
      sendVerificationCode(user).catch((error: unknown) => {
        getLogger().warn(
          `Could not send the email-verification code: ${error instanceof Error ? error.message : String(error)}`
        );
      });
    } catch (error: unknown) {
      sendError(res, 'invalid_input', error instanceof Error ? error.message : 'Setup failed');
    }
  });

  /**
   * Re-print the current one-time setup code in the server log so an operator
   * configuring Fox from another machine can locate it. Rotating the code
   * (`regenerate: true`) is restricted to direct local requests so a remote
   * unauthenticated caller cannot DoS setup by invalidating the code in flight.
   * Never returns the code in the HTTP body.
   */
  router.post('/setup/code-announce', signInLimiter, async (req: AppRequest, res: FastifyReply) => {
    const state = await auth.setupState();
    if (!state.setupRequired) {
      sendError(res, 'conflict', 'Setup is already complete. Sign in instead.');
      return;
    }
    const { regenerate } = (req.body ?? {}) as { regenerate?: boolean };
    if (regenerate === true) {
      if (!isDirectLocalRequest(req)) {
        sendError(
          res,
          'forbidden',
          'Only a direct local request can rotate the setup code. Check the existing code in the server log.',
        );
        return;
      }
      resetSetupCode();
    }
    announceSetupCode(true);
    res.send({ ok: true });
  });

  /**
   * Accounts whose latest code went out, so the reminder says "the code we
   * sent" only when one was. In memory: after a restart it offers to send one.
   */
  const codeSentTo = new Set<string>();
  const sendVerificationCode = async (user: AuthUser) => {
    // A new code replaces the last one, so an earlier success no longer counts.
    codeSentTo.delete(user.id);
    const delivery = await mailer.sendVerification(await auth.issueVerifyCode(user.id));
    codeSentTo.add(user.id);
    return delivery;
  };
  /** `sent`: a code is on its way. `off`: this install has no way to send one. */
  const verificationMail = async (userId: string): Promise<'sent' | 'not_sent' | 'off'> =>
    codeSentTo.has(userId) ? 'sent' : (await mailer.canSendVerification()) ? 'not_sent' : 'off';

  /**
   * The launch link `foxschema open` opens: exchange its one-time token for a
   * session as the install's owner, before they have an account.
   *
   * Only on a personal install that listens on this machine alone, and only
   * from this machine. The token is the proof; these keep a leaked one from
   * working anywhere else.
   */
  router.post('/launch', signInLimiter, async (req: AppRequest, res: FastifyReply) => {
    if (!launchLinksAllowed() || !isDirectLocalRequest(req)) {
      sendError(res, 'forbidden', 'Launch links work only on a personal install, from the machine it runs on.');
      return;
    }
    const { token } = (req.body ?? {}) as { token?: unknown };
    try {
      const { user, token: session } = await auth.redeemLaunchToken(token);
      setSessionCookie(res, session);
      res.send({ user });
    } catch (error: unknown) {
      sendError(res, 'unauthenticated', error instanceof Error ? error.message : 'This launch link does not work.');
    }
  });

  const verifyLimiter = rateLimit({ name: 'email-verify', windowMs: 15 * 60 * 1000, max: 10 });

  /** Send (again) the code that verifies the signed-in account's email. */
  router.post('/verify/send', verifyLimiter, async (req: AppRequest, res: FastifyReply) => {
    const session = await auth.resolveSession(readCookie(req, SESSION_COOKIE));
    if (!session || session.launch) {
      sendError(res, 'unauthenticated', 'Sign in to verify your email.');
      return;
    }
    // A shared login (the Demo role) does not manage its own account: any
    // visitor could mail its address over and over.
    if (!session.user.permissions.includes('account.self')) {
      sendError(res, 'forbidden', READ_ONLY_ACCOUNT);
      return;
    }
    if ((await auth.emailVerification(session.user.id)).verified) {
      codeSentTo.delete(session.user.id);
      res.send({ ok: true, verified: true });
      return;
    }
    try {
      res.send({ ok: true, delivery: await sendVerificationCode(session.user), email: session.user.email });
    } catch (error: unknown) {
      sendError(res, 'unavailable', error instanceof Error ? error.message : 'Could not send the code.');
    }
  });

  /** Enter the code from the verification email. */
  router.post('/verify', verifyLimiter, async (req: AppRequest, res: FastifyReply) => {
    const session = await auth.resolveSession(readCookie(req, SESSION_COOKIE));
    if (!session || session.launch) {
      sendError(res, 'unauthenticated', 'Sign in to verify your email.');
      return;
    }
    const { code } = (req.body ?? {}) as { code?: unknown };
    try {
      await auth.verifyEmail(session.user.id, code);
      codeSentTo.delete(session.user.id);
      res.send({ ok: true, verified: true });
    } catch (error: unknown) {
      sendError(res, 'invalid_input', error instanceof Error ? error.message : 'Could not verify the email.');
    }
  });

  router.post('/login', signInLimiter, async (req: AppRequest, res: FastifyReply) => {
    const { email, password } = req.body as { email: string; password: string };
    try {
      const { user, token } = await auth.login(email, password, req.ip);
      setSessionCookie(res, token);
      res.send({ user });
    } catch (error: unknown) {
      if (error instanceof SignInLockedError) {
        res.header('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)));
        sendError(res, 'rate_limited', error.message);
        return;
      }
      sendError(res, 'unauthenticated', error instanceof Error ? error.message : 'Login failed');
    }
  });

  /**
   * Forgot password. The answer is the same whether or not the email has an
   * account, and the code is sent after the response, so neither the reply
   * nor its timing says which emails exist. `delivery` describes the install
   * (email or server log), not the account.
   */
  router.post('/password/forgot', resetLimiter, async (req: AppRequest, res: FastifyReply) => {
    const { email } = (req.body ?? {}) as { email?: string };
    const delivery = await mailer.delivery();
    res.send({ ok: true, delivery });
    try {
      const issued = await auth.requestPasswordReset(email ?? '');
      if (issued) await mailer.send('reset', issued);
    } catch (error: unknown) {
      getLogger().warn(
        `Could not send a password-reset email: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  });

  /** Who a reset or invite code is for, so the page can greet them; 404s when it does not work. */
  router.post('/password/code', resetLimiter, async (req: AppRequest, res: FastifyReply) => {
    const { code } = (req.body ?? {}) as { code?: string };
    const found = await auth.inspectCode(code);
    if (!found) {
      sendError(res, 'not_found', 'This code is wrong or has expired. Ask for a new one.');
      return;
    }
    res.send(found);
  });

  /** Choose a password with a reset or invite code, and sign in. */
  router.post('/password/reset', resetLimiter, async (req: AppRequest, res: FastifyReply) => {
    const { code, password, subscribe } = (req.body ?? {}) as { code?: string; password?: string; subscribe?: unknown };
    try {
      const { user, token, purpose } = await auth.redeemCode(code, password ?? '');
      setSessionCookie(res, token);
      res.send({ user });
      // Only a new account (an accepted invite) is asked; a reset is not a sign-up.
      if (purpose === 'invite') subscribeIfAsked(subscribe, user.email);
    } catch (error: unknown) {
      sendError(res, 'invalid_input', error instanceof Error ? error.message : 'Could not set the password');
    }
  });

  router.post('/logout', async (req: AppRequest, res: FastifyReply) => {
    await auth.logout(readCookie(req, SESSION_COOKIE));
    clearCookie(res, SESSION_COOKIE, { path: '/' });
    res.send({ ok: true });
  });

  /** End this person's sessions everywhere else (another browser, a lost laptop). */
  router.post('/sign-out-others', async (req: AppRequest, res: FastifyReply) => {
    const token = readCookie(req, SESSION_COOKIE);
    const user = await auth.getUserByToken(token);
    if (!user || !token) {
      sendError(res, 'unauthenticated', 'Authentication required');
      return;
    }
    // A shared login is every visitor at once: this would sign all the others out.
    if (!user.permissions.includes('account.self')) {
      sendError(res, 'forbidden', READ_ONLY_ACCOUNT);
      return;
    }
    res.send({ signedOut: await auth.signOutOtherSessions(user.id, token) });
  });

  /**
   * Who is signed in. A launch session also says when its account is due; an
   * account asked to verify its email says whether it has.
   */
  router.get('/me', async (req: AppRequest, res: FastifyReply) => {
    const session = await auth.resolveSession(readCookie(req, SESSION_COOKIE));
    if (session) {
      const { user, launch } = session;
      const verification = launch ? null : await auth.emailVerification(user.id);
      // A workspace the browser remembers but the account left: answer with
      // the default one, so the app can boot and switch.
      const { workspace, permissions } = await auth
        .inWorkspace(user, requestedWorkspace(req))
        .catch((err: unknown) => {
          if (err instanceof ServiceError && err.code === 'not_found') return auth.inWorkspace(user, undefined);
          throw err;
        });
      res.send({
        user: { ...user, permissions },
        workspace,
        launch,
        registration: launch ? await auth.registrationState() : null,
        emailVerification: verification?.required
          ? { verified: verification.verified, ...(verification.verified ? {} : { mail: await verificationMail(user.id) }) }
          : null,
      });
      return;
    }
    // Nobody signed in is an answer, not an error: the app asks this on every
    // boot, and a 401 here is logged by the browser as a failed request.
    res.send({ user: null });
  });

  return router;
}

let announced = false;

/** Print the setup code to the server log, once (or again when `force` is true). */
function announceSetupCode(force = false): void {
  if (announced && !force) return;
  announced = true;
  getLogger().warn(
    `First-run setup: enter code ${setupCode()} on the sign-in screen to create the admin account ` +
      '(derived from your install encryption key; only needed when setting up from another machine).'
  );
}
