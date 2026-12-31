/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin: how people sign in. SSO providers, the email relay for reset and
 * invite codes, the public URL, and demo mode. Mounted at /api/admin/sign-in
 * behind the session guard; every route needs `admin.users`.
 */
import type { FastifyReply } from 'fastify';
import { Router } from '../../platform/http/router';
import type { AuthedRequest } from '../../platform/http/types';
import { requirePermissions } from '../../platform/authorization/rbac.guard';
import { sendError } from '../../platform/http/respond';
import { rateLimit } from '../../platform/guards/rate-limit';
import {
  DEFAULT_CLERK_ORIGINS,
  enterpriseSso,
  isSelfRegistrationRole,
  isSsoProviderId,
  SignInSettings,
  type SelfRegistrationRole,
} from '../../platform/identity/sign-in-settings.service';
import { AuthMailer } from '../../platform/identity/auth-mail';
import { installOrigin, redirectUri } from '../../platform/identity/sso.service';
import { DemoMode } from '../../platform/identity/demo-mode.service';

export function createSignInSettingsRoutes(
  settings = new SignInSettings(),
  mailer = new AuthMailer(settings),
  demo = new DemoMode()
): Router {
  const router = Router();
  const guard = requirePermissions('admin.users');
  const testMailLimiter = rateLimit({ name: 'test-email', windowMs: 60 * 1000, max: 5 });

  const fail = (res: FastifyReply, error: unknown) =>
    sendError(res, 'invalid_input', error instanceof Error ? error.message : 'Could not save');

  router.get('/', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const [summary, demoState] = await Promise.all([settings.summary(), demo.get()]);
    // The callback URL to register with each provider.
    const providers = summary.providers.map((p) => ({ ...p, redirectUri: redirectUri(req, p.id, summary.publicUrl) }));
    const page = summary.clerkSignInPage;
    const works = !page.builtIn || DEFAULT_CLERK_ORIGINS.includes(installOrigin(req, summary.publicUrl));
    res.send({ ...summary, providers, clerkSignInPage: { ...page, works }, enterpriseSso: enterpriseSso(), demo: demoState });
  });

  router.put('/providers/:id', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const id = String(req.params.id ?? '');
    if (!isSsoProviderId(id)) {
      sendError(res, 'not_found', 'Unknown provider.');
      return;
    }
    try {
      await settings.saveProvider(
        id,
        (req.body ?? {}) as { clientId?: string; clientSecret?: string; tenant?: string; issuer?: string }
      );
      res.send({ ok: true });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  router.delete('/providers/:id', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const id = String(req.params.id ?? '');
    if (!isSsoProviderId(id)) {
      sendError(res, 'not_found', 'Unknown provider.');
      return;
    }
    await settings.removeProvider(id);
    res.send({ ok: true });
  });

  router.put('/mail', guard, async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await settings.saveMail((req.body ?? {}) as Parameters<SignInSettings['saveMail']>[0]);
      res.send({ ok: true });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  router.delete('/mail', guard, async (_req: AuthedRequest, res: FastifyReply) => {
    await settings.removeMail();
    res.send({ ok: true });
  });

  router.post('/mail/test', guard, testMailLimiter, async (req: AuthedRequest, res: FastifyReply) => {
    const { to } = (req.body ?? {}) as { to?: unknown };
    if (typeof to !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to.trim())) {
      sendError(res, 'invalid_input', 'Enter the address to send the test to.');
      return;
    }
    try {
      await mailer.sendTest(to.trim());
      res.send({ ok: true });
    } catch (error: unknown) {
      sendError(res, 'failed', error instanceof Error ? error.message : 'Could not send');
    }
  });

  /** Whether Google sign-in also connects Google Cloud for secrets. */
  router.put('/google-cloud', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') {
      sendError(res, 'invalid_input', 'enabled must be true or false.');
      return;
    }
    try {
      await settings.setGoogleCloudAtSignIn(enabled);
      res.send({ ok: true });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  /** Whether opening Fox goes straight to Clerk's sign-in page. */
  router.put('/clerk-page', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') {
      sendError(res, 'invalid_input', 'enabled must be true or false.');
      return;
    }
    try {
      await settings.setClerkSignInPage(enabled, installOrigin(req, (await settings.publicUrl()).url));
      res.send({ ok: true });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  /** Whether people may create their own email & password account, and which role they receive. */
  router.put('/self-registration', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const { enabled, defaultRole } = (req.body ?? {}) as { enabled?: unknown; defaultRole?: unknown };
    if (enabled === undefined && defaultRole === undefined) {
      sendError(res, 'invalid_input', 'Provide enabled or defaultRole.');
      return;
    }
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      sendError(res, 'invalid_input', 'enabled must be true or false.');
      return;
    }
    if (defaultRole !== undefined && !isSelfRegistrationRole(defaultRole)) {
      sendError(res, 'invalid_input', 'defaultRole must be demo, viewer, editor, owner, or admin.');
      return;
    }
    try {
      await settings.setSelfRegistration(
        enabled as boolean | undefined,
        defaultRole as SelfRegistrationRole | undefined
      );
      res.send({ ok: true });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  router.put('/public-url', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const { url } = (req.body ?? {}) as { url?: unknown };
    try {
      await settings.savePublicUrl(typeof url === 'string' ? url : '');
      res.send({ ok: true });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  /** Demo mode: a banner on every page, and this hint on the sign-in page. */
  router.put('/demo', guard, async (req: AuthedRequest, res: FastifyReply) => {
    try {
      res.send({ demo: await demo.save((req.body ?? {}) as { on?: unknown; hint?: unknown }) });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  /** Opt-in SSO auto-provisioning for verified direct OAuth/OIDC sign-ins. */
  router.put('/auto-provision', guard, async (req: AuthedRequest, res: FastifyReply) => {
    const body = (req.body ?? {}) as { enabled?: unknown; allowedDomains?: unknown };
    const hasEnabled = typeof body.enabled === 'boolean';
    const hasDomains = body.allowedDomains !== undefined;
    if (
      (body.enabled !== undefined && !hasEnabled) ||
      (hasDomains && !Array.isArray(body.allowedDomains) && typeof body.allowedDomains !== 'string') ||
      (!hasEnabled && !hasDomains)
    ) {
      sendError(res, 'invalid_input', 'Provide enabled (true or false) and/or allowedDomains.');
      return;
    }
    try {
      const autoProvision = await settings.saveAutoProvision({
        ...(hasEnabled ? { enabled: body.enabled as boolean } : {}),
        ...(hasDomains ? { allowedDomains: body.allowedDomains as string[] | string } : {}),
      });
      res.send({ ok: true, autoProvision });
    } catch (error: unknown) {
      fail(res, error);
    }
  });

  return router;
}
