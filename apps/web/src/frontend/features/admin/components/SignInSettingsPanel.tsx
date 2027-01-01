/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin → Sign-in: Google / Microsoft / GitHub / Clerk sign-in, opt-in SSO
 * auto-provisioning, the email relay that sends invite and reset codes, the
 * public URL their links point to, and demo mode for a published demo.
 *
 * Secrets are write-only: the server says whether one is stored, never what
 * it is, so an empty secret field on save keeps the stored one. Anything set
 * by environment variables on the server is shown read-only.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { DEMO_HINT_MAX } from '@foxschema/shared';
import { AlertTriangle, Check, Copy, Loader2 } from 'lucide-react';
import {
  apiRemoveMailSettings,
  apiRemoveSsoProvider,
  apiSaveDemoMode,
  apiSaveMailSettings,
  apiSavePublicUrl,
  apiSaveSsoAutoProvision,
  apiSetClerkSignInPage,
  apiSetSelfRegistration,
  apiSaveSsoProvider,
  apiSendTestEmail,
  apiSetGoogleCloudAtSignIn,
  apiSignInSettings,
  type MailSettings,
  type SelfRegistrationRole,
  type SignInSettingsState,
  type SsoAutoProvisionSettings,
  type SsoProviderSettings,
} from '@/shared/api/authApi';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { useAuthStore } from '@/platform/authStore';

const inputCls =
  'w-full rounded-md border border-slate-800 bg-slate-950 px-2 py-1.5 text-xs outline-none accent-focus disabled:opacity-60';
const labelCls = 'text-[10px] font-semibold uppercase tracking-wider text-slate-400';
const buttonCls =
  'rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white accent-focus disabled:opacity-40';
const primaryCls = 'rounded-md accent-grad on-accent-fg px-3 py-1 text-xs font-bold disabled:opacity-60';

/** Where to create each provider's OAuth app. */
const CONSOLES: Record<SsoProviderSettings['id'], { url: string; name: string }> = {
  google: { url: 'https://console.cloud.google.com/apis/credentials', name: 'Google Cloud console → Credentials' },
  microsoft: {
    url: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    name: 'Microsoft Entra → App registrations',
  },
  github: { url: 'https://github.com/settings/developers', name: 'GitHub → Settings → Developer settings → OAuth Apps' },
  clerk: { url: 'https://dashboard.clerk.com/', name: 'Clerk Dashboard → Configure → OAuth applications' },
};

/** Common relays, to fill host, port and security in one click. */
const MAIL_PRESETS: Array<{ label: string; host: string; port: number; security: MailSettings['security'] }> = [
  { label: 'Hostinger', host: 'smtp.hostinger.com', port: 465, security: 'tls' },
  { label: 'Gmail / Google Workspace', host: 'smtp.gmail.com', port: 587, security: 'starttls' },
  { label: 'Microsoft 365', host: 'smtp.office365.com', port: 587, security: 'starttls' },
];

const Status: React.FC<{ configured: boolean; source: 'env' | 'app' | null }> = ({ configured, source }) => (
  <span
    className={`text-[10px] font-semibold uppercase tracking-wide rounded-full px-1.5 py-0.5 border ${
      configured ? 'text-emerald-300 border-emerald-500/30' : 'text-slate-500 border-slate-700'
    }`}
  >
    {configured ? (source === 'env' ? 'On · server env' : 'On') : 'Off'}
  </span>
);

function CopyText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      data-testid="sign-in-copy"
      type="button"
      aria-label="Copy redirect URL"
      title={copied ? 'Copied' : 'Copy redirect URL'}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
      className="text-slate-400 hover:text-slate-100 rounded p-0.5 accent-focus"
    >
      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
    </button>
  );
}

export const SignInSettingsPanel: React.FC = () => {
  const [state, setState] = useState<SignInSettingsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await apiSignInSettings());
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not load sign-in settings');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Run a save, then reload so the screen shows what the server now has. */
  const run = async (action: () => Promise<void>, done: string) => {
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not save');
    }
  };

  if (!state) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-400 py-8 justify-center">
        {error ?? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" /> Loading…
          </>
        )}
      </div>
    );
  }

  return (
    <div data-testid="admin-sign-in-settings" className="space-y-4">
      {/* Stays in view: the Save that caused it may be far down the panel. */}
      {(error || notice) && (
        <div className="sticky top-0 z-10">
          {error ? (
            <div role="alert" className="text-xs text-rose-200 border border-rose-500/40 bg-rose-950 rounded-md px-3 py-2">
              {error}
            </div>
          ) : (
            <div role="status" className="text-xs text-emerald-200 border border-emerald-500/40 bg-emerald-950 rounded-md px-3 py-2">
              {notice}
            </div>
          )}
        </div>
      )}

      <EasySignInSection page={state.clerkSignInPage} enterprise={state.enterpriseSso} run={run} />

      <SelfRegistrationSection
        selfRegistration={state.selfRegistration ?? { enabled: true, source: null, defaultRole: 'viewer', roleSource: null }}
        run={run}
      />

      <SsoAutoProvisionSection autoProvision={state.autoProvision} run={run} />

      <Folded testId="sign-in-advanced" title="Advanced" about="Email for invites, public URL, demo mode">
        <MailSection mail={state.mail} run={run} />
        <PublicUrlSection state={state} run={run} />
        <DemoSection demo={state.demo} run={run} />
      </Folded>

      <EnterpriseSso state={state} run={run} />
    </div>
  );
};

/**
 * Demo mode says this install is a demo: a banner on every page, and a hint —
 * the published demo login — on the sign-in page. What a demo account may do
 * is the Demo role's business, not this switch's.
 */
const DemoSection: React.FC<{ demo: SignInSettingsState['demo']; run: Run }> = ({ demo, run }) => {
  const [hint, setHint] = useState(demo.hint);
  const save = (input: { on?: boolean; hint?: string }, done: string) =>
    void run(async () => {
      const saved = await apiSaveDemoMode(input);
      // This tab's banner follows at once; other tabs on their next load.
      useAuthStore.setState({ demo: { on: saved.on, hint: saved.hint || undefined } });
    }, done);
  return (
    <section data-testid="sign-in-demo" className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex-1">Demo mode</h3>
        <Status configured={demo.on} source={null} />
      </div>
      <p className="text-[11px] text-slate-400 leading-snug">
        For a published demo with one shared login. Give that account the <b className="text-slate-200">Demo</b> role
        under Users: it browses, compares and runs queries, and cannot save or change anything, reset its password,
        or sign the other visitors out. Turning this on shows a demo banner on every page and the hint below on the
        sign-in page.
      </p>
      <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
        <input
          type="checkbox"
          data-testid="sign-in-demo-toggle"
          checked={demo.on}
          onChange={(e) => save({ on: e.target.checked }, e.target.checked ? 'Demo mode is on.' : 'Demo mode is off.')}
        />
        This install is a demo
      </label>
      <label htmlFor="sign-in-demo-hint" className={`block ${labelCls}`}>
        Sign-in hint
      </label>
      <textarea
        id="sign-in-demo-hint"
        data-testid="sign-in-demo-hint"
        rows={2}
        maxLength={DEMO_HINT_MAX}
        value={hint}
        onChange={(e) => setHint(e.target.value)}
        placeholder="Demo login: demo@example.com / its password"
        className={`w-full ${inputCls}`}
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="sign-in-demo-save"
          className={buttonCls}
          disabled={hint.trim() === demo.hint}
          onClick={() => save({ hint }, 'Sign-in hint saved.')}
        >
          Save hint
        </button>
        <p className="text-[11px] text-slate-500">Anyone can read it: put only the demo account's login here.</p>
      </div>
    </section>
  );
};

/** A closed section: there for whoever needs it, out of the way for everyone else. */
const Folded: React.FC<{ testId: string; title: string; about: string; children: React.ReactNode }> = ({
  testId,
  title,
  about,
  children,
}) => (
  <details data-testid={testId} className="rounded-lg border border-slate-800">
    <summary className="px-3 py-2.5 text-xs font-bold text-slate-200 cursor-pointer rounded-lg accent-focus">
      {title}
      <span className="ml-2 font-normal text-[11px] text-slate-500">{about}</span>
    </summary>
    <div className="space-y-4 border-t border-slate-800 p-3">{children}</div>
  </details>
);

/**
 * Sign-in apps of one's own: an Enterprise feature, not mentioned in other editions. What an install already had set up
 * stays, under a plain name, so an admin can still change it or turn it off.
 */
const EnterpriseSso: React.FC<{ state: SignInSettingsState; run: Run }> = ({ state, run }) => {
  const all = state.enterpriseSso;
  // `source` as well as `configured`: one that stopped working is still theirs to fix.
  const providers = state.providers.filter((p) => all || p.configured || p.source);
  if (providers.length === 0) return null;
  return (
    <Folded
      testId="sign-in-enterprise"
      title={all ? 'Enterprise SSO' : 'Sign-in already set up'}
      about={all ? 'Your own Google, Microsoft, GitHub or Clerk app' : 'Change it or turn it off'}
    >
      {providers.map((p) => (
        <ProviderCard key={p.id} provider={p} run={run}>
          {p.id === 'google' && <GoogleCloudAtSignIn state={state} configured={p.configured} run={run} />}
        </ProviderCard>
      ))}
    </Folded>
  );
};

type Run = (action: () => Promise<void>, done: string) => Promise<void>;

const PublicUrlSection: React.FC<{ state: SignInSettingsState; run: Run }> = ({ state, run }) => {
  const [url, setUrl] = useState(state.publicUrl);
  const locked = state.publicUrlSource === 'env';
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-1.5">
      <label htmlFor="sign-in-public-url" className={labelCls}>
        Public URL
      </label>
      <div className="flex gap-2">
        <input data-testid="sign-in-public-url"
          id="sign-in-public-url"
          value={url}
          disabled={locked}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://fox.example.com"
          className={inputCls}
        />
        {!locked && (
          <button data-testid="sign-in-public-url-save" type="button" className={buttonCls} onClick={() => void run(() => apiSavePublicUrl(url), 'Public URL saved.')}>
            Save
          </button>
        )}
      </div>
      <p className="text-[11px] text-slate-500">
        Where people reach Fox. Invite and reset emails link here, and SSO providers send people back here.
        {locked && ' Set on the server (APP_PUBLIC_URL).'}
      </p>
    </section>
  );
};

/**
 * Google sign-in that also connects Google Cloud for secrets: one consent,
 * then a "Google Cloud" connection in the person's personal workspace.
 */
const GoogleCloudAtSignIn: React.FC<{ state: SignInSettingsState; configured: boolean; run: Run }> = ({
  state,
  configured,
  run,
}) => {
  const { enabled, source, dedicatedClient } = state.googleCloud;
  const locked = source === 'env';
  return (
    <div data-testid="sign-in-google-cloud" className="space-y-1 border-t border-slate-800 pt-2">
      {locked ? (
        <p className="text-[11px] text-slate-500">
          Google Cloud at sign-in is {enabled ? 'on' : 'off'} (SSO_GOOGLE_CONNECT_GCP).
        </p>
      ) : (
        <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            data-testid="sign-in-google-cloud-toggle"
            checked={enabled}
            onChange={(e) =>
              void run(
                () => apiSetGoogleCloudAtSignIn(e.target.checked),
                e.target.checked
                  ? 'Google sign-in now also connects Google Cloud.'
                  : 'Google sign-in no longer asks for Google Cloud access.'
              )
            }
          />
          Also connect Google Cloud for secrets
        </label>
      )}
      <p className="text-[11px] text-slate-500 leading-snug">
        Signing in with Google also asks for read-only Google Cloud access. The first time someone grants it,
        Fox saves a <b className="text-slate-300">Google Cloud</b> connection in their personal workspace for
        fetching secrets. One they already have is never replaced, and turning the access down on Google’s
        screen still signs them in.
        {!configured && ' Needs this install’s own Google app above.'}
      </p>
      {dedicatedClient && (
        <p data-testid="sign-in-google-cloud-dedicated" className="text-[11px] text-amber-300 leading-snug">
          Not in effect: Google Cloud has its own OAuth client on this server (GCP_OAUTH_CLIENT_ID), and access
          granted at sign-in would not work with it. People connect with Connect Google Cloud instead.
        </p>
      )}
    </div>
  );
};

const CLERK_API_KEY_PREFIX = /^(pk|sk)_(test|live)_/i;

const parseAllowedDomains = (raw: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const cleaned = part.trim().toLowerCase().replace(/^@/, '');
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
};

const SELF_REG_ROLE_LABELS: Record<SelfRegistrationRole, string> = {
  demo: 'Demo (public demo — read-only, no credentials or migrations)',
  viewer: 'Viewer (read-only — recommended)',
  editor: 'Editor (run SQL & edit)',
  owner: 'Owner (manage workspaces)',
  admin: 'Admin (full access)',
};

const SELF_REG_ROLE_NAME: Record<SelfRegistrationRole, string> = {
  demo: 'Demo',
  viewer: 'Viewer',
  editor: 'Editor',
  owner: 'Owner',
  admin: 'Admin',
};

/**
 * Admin-toggleable email & password self-registration: on by default.
 * Off means invite-only. When on, anyone who can reach this install may create an
 * account with the configured default role (Viewer by default).
 */
const SelfRegistrationSection: React.FC<{
  selfRegistration: SignInSettingsState['selfRegistration'];
  run: Run;
}> = ({ selfRegistration, run }) => {
  const locked = selfRegistration.source === 'env';
  const roleLocked = selfRegistration.roleSource === 'env';
  const defaultRole: SelfRegistrationRole = selfRegistration.defaultRole ?? 'viewer';
  return (
    <section
      data-testid="sign-in-self-registration"
      className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-2.5"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex-1">Email &amp; password sign-up</h3>
        <Status configured={selfRegistration.enabled} source={selfRegistration.source} />
      </div>
      <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
        <input
          type="checkbox"
          data-testid="admin-signin-self-registration"
          aria-describedby="sign-in-self-registration-help"
          checked={selfRegistration.enabled}
          disabled={locked}
          onChange={(e) =>
            void run(
              () => apiSetSelfRegistration({ enabled: e.target.checked }),
              e.target.checked
                ? `Self-registration is on. New sign-ups receive the ${SELF_REG_ROLE_NAME[defaultRole]} role.`
                : 'Self-registration is off. Only administrators can add accounts.'
            )
          }
        />
        Allow people to sign up
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="admin-signin-self-registration-role" className="text-[11px] font-medium text-slate-300">
          Default role for new sign-ups
        </label>
        <select
          id="admin-signin-self-registration-role"
          data-testid="admin-signin-self-registration-role"
          value={defaultRole}
          disabled={roleLocked}
          onChange={(e) => {
            const nextRole = e.target.value as SelfRegistrationRole;
            void run(
              () => apiSetSelfRegistration({ defaultRole: nextRole }),
              `New sign-ups will receive the ${SELF_REG_ROLE_NAME[nextRole]} role.`
            );
          }}
          className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 accent-focus outline-none disabled:opacity-60"
        >
          {(['demo', 'viewer', 'editor', 'owner', 'admin'] as const).map((role) => (
            <option key={role} value={role}>
              {SELF_REG_ROLE_LABELS[role]}
            </option>
          ))}
        </select>
        {roleLocked && <span className="text-[10px] text-slate-400">(set via FOX_SELF_REGISTRATION_ROLE)</span>}
      </div>
      {(defaultRole === 'admin' || defaultRole === 'owner') && (
        <div
          role={defaultRole === 'admin' ? 'alert' : 'note'}
          data-testid="admin-signin-self-registration-role-warning"
          className={
            defaultRole === 'admin'
              ? 'rounded-md border border-amber-500/40 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-200 leading-snug'
              : 'rounded-md border border-amber-500/30 bg-amber-950/20 px-2.5 py-1.5 text-[11px] text-amber-200/90 leading-snug'
          }
        >
          {defaultRole === 'admin' ? (
            <>
              <strong className="font-semibold text-amber-100">Security warning:</strong> Anyone who can reach this URL
              will get full <b className="text-amber-100">Admin</b> access, including saved connections, user management,
              and settings. Only use Admin on a private local or trusted install.
            </>
          ) : (
            'New sign-ups will be able to manage workspaces and connections.'
          )}
        </div>
      )}
      <p id="sign-in-self-registration-help" className="text-[11px] text-slate-400 leading-snug">
        On by default. When on, anyone who can reach this URL can create an account with the{' '}
        <b className="text-slate-200">{SELF_REG_ROLE_NAME[defaultRole]}</b> role using their email and password or SSO.
        {locked && ' Set on the server (FOX_SELF_REGISTRATION).'}
      </p>
    </section>
  );
};

/**
 * Opt-in SSO auto-provisioning: creates a least-privilege Viewer account +
 * personal workspace for verified users signing in via direct configured SSO.
 */
const SsoAutoProvisionSection: React.FC<{ autoProvision: SsoAutoProvisionSettings; run: Run }> = ({
  autoProvision,
  run,
}) => {
  const storedDomains = autoProvision.allowedDomains.join(', ');
  const [domainsText, setDomainsText] = useState(storedDomains);
  const locked = autoProvision.source === 'env';

  useEffect(() => {
    setDomainsText(storedDomains);
  }, [storedDomains]);

  const parsedDomains = parseAllowedDomains(domainsText);
  const domainsDirty = parsedDomains.join(', ') !== storedDomains;

  const anyDomain = parsedDomains.includes('*');
  const saveDomains = () =>
    void run(
      async () => {
        await apiSaveSsoAutoProvision({ allowedDomains: parsedDomains });
        setDomainsText(parsedDomains.join(', '));
      },
      anyDomain
        ? 'Saved: any verified email may get an account.'
        : parsedDomains.length > 0
          ? `Allowed SSO domains saved (${parsedDomains.join(', ')}).`
          : 'Allowed SSO domains cleared.'
    );

  return (
    <section
      data-testid="sign-in-auto-provision"
      className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-2"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex-1">New people</h3>
        <Status configured={autoProvision.enabled} source={autoProvision.source} />
      </div>
      <p className="text-[11px] text-slate-400 leading-snug">
        Off: only people you invite. On: anyone at the domains below gets a{' '}
        <b className="text-slate-200">Viewer</b> account the first time they sign in.
      </p>
      {!locked ? (
        <>
          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              data-testid="sign-in-auto-provision-toggle"
              checked={autoProvision.enabled}
              disabled={!autoProvision.enabled && parsedDomains.length === 0}
              aria-describedby="sign-in-auto-provision-domains-help"
              onChange={(e) =>
                void run(
                  () =>
                    apiSaveSsoAutoProvision(
                      e.target.checked ? { enabled: true, allowedDomains: parsedDomains } : { enabled: false }
                    ),
                  e.target.checked
                    ? 'Automatic SSO account creation is on.'
                    : 'Automatic SSO account creation is off.'
                )
              }
            />
            Create accounts automatically
          </label>
          <div className="space-y-1.5 pt-0.5">
            <label htmlFor="sign-in-auto-provision-domains" className={`block ${labelCls}`}>
              Allowed email domains
            </label>
            <div className="flex gap-2">
              <input
                id="sign-in-auto-provision-domains"
                data-testid="sign-in-auto-provision-domains"
                aria-describedby="sign-in-auto-provision-domains-help"
                value={domainsText}
                onChange={(e) => setDomainsText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && domainsDirty) {
                    e.preventDefault();
                    saveDomains();
                  }
                }}
                placeholder="acme.com, acme.io"
                className={inputCls}
              />
              <button
                type="button"
                data-testid="sign-in-auto-provision-save"
                className={`${buttonCls} shrink-0`}
                disabled={!domainsDirty}
                onClick={saveDomains}
              >
                Save domains
              </button>
            </div>
            <p id="sign-in-auto-provision-domains-help" className="text-[11px] text-slate-500 leading-snug">
              Enter{' '}
              <code className="text-slate-400">*</code> to allow any verified email.
            </p>
            {anyDomain && (
              <p
                role="alert"
                data-testid="sign-in-auto-provision-any-warning"
                className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-200 leading-snug"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
                Anyone who can sign in with your configured providers gets an account, and can make this server
                connect to databases they enter. Use this only when the provider itself limits who can sign in.
              </p>
            )}
          </div>
        </>
      ) : (
        <div className="rounded-md border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-[11px] text-slate-400 space-y-1">
          <p>
            Automatic account creation is{' '}
            <strong className="text-slate-200">{autoProvision.enabled ? 'on' : 'off'}</strong>
            {autoProvision.allowedDomains.includes('*') ? (
              ' for any verified email your configured SSO apps permit.'
            ) : autoProvision.allowedDomains.length > 0 ? (
              <>
                {' '}
                for verified emails at <code className="text-slate-200">{autoProvision.allowedDomains.join(', ')}</code>
                .
              </>
            ) : (
              '. It needs SSO_ALLOWED_DOMAINS: your domains, or * for any verified email.'
            )}
          </p>
          <p className="text-slate-500">Set on the server (SSO_AUTO_PROVISION / SSO_ALLOWED_DOMAINS).</p>
        </div>
      )}
    </section>
  );
};

const ProviderCard: React.FC<{ provider: SsoProviderSettings; run: Run; children?: React.ReactNode }> = ({
  provider: p,
  run,
  children,
}) => {
  const [clientId, setClientId] = useState(p.clientId);
  const [secret, setSecret] = useState('');
  const [tenant, setTenant] = useState(p.tenant ?? '');
  const [issuer, setIssuer] = useState(p.issuer ?? '');

  useEffect(() => {
    setClientId(p.clientId);
    setTenant(p.tenant ?? '');
    setIssuer(p.issuer ?? '');
  }, [p.clientId, p.tenant, p.issuer]);

  const locked = p.source === 'env';
  const providerConsole = CONSOLES[p.id];
  const looksLikeClerkApiKey =
    p.id === 'clerk' &&
    (CLERK_API_KEY_PREFIX.test(clientId.trim()) || CLERK_API_KEY_PREFIX.test(secret.trim()));
  const save = () =>
    run(async () => {
      await apiSaveSsoProvider(p.id, {
        clientId,
        ...(secret ? { clientSecret: secret } : {}),
        ...(p.id === 'microsoft' ? { tenant } : {}),
        ...(p.id === 'clerk' ? { issuer } : {}),
      });
      setSecret('');
    }, `${p.label} sign-in saved.`);

  return (
    <div data-testid={`sign-in-provider-${p.id}`} className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-slate-200 flex-1">{p.label}</span>
        <Status configured={p.configured} source={p.source} />
      </div>
      <p className="text-[11px] text-slate-500">
        Create an OAuth app in{' '}
        <a href={providerConsole.url} target="_blank" rel="noreferrer noopener" className="underline hover:text-slate-300">
          {providerConsole.name}
        </a>{' '}
        with this redirect URL:
      </p>
      <div className="flex items-center gap-2 rounded border border-slate-800 bg-slate-950 px-2 py-1">
        <code className="flex-1 break-all font-mono text-[11px] text-slate-300">{p.redirectUri}</code>
        <CopyText text={p.redirectUri} />
      </div>
      {p.id === 'clerk' && (
        <p className="text-[11px] text-slate-500 leading-snug">
          Paste this URL under <strong className="text-slate-300">Redirect URIs</strong> and click{' '}
          <strong className="text-slate-300">Add URI</strong> in your Clerk OAuth application, then{' '}
          <strong className="text-slate-300">Save</strong> in the bar that appears.
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`sso-${p.id}-client`} className={labelCls}>
            Client ID
          </label>
          <input data-testid={`sign-in-provider-client-id-${p.id}`} id={`sso-${p.id}-client`} value={clientId} disabled={locked} onChange={(e) => setClientId(e.target.value)} className={inputCls} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`sso-${p.id}-secret`} className={labelCls}>
            Client secret
          </label>
          <PasswordInput
            data-testid={`sign-in-provider-secret-${p.id}`}
            id={`sso-${p.id}-secret`}
            value={secret}
            disabled={locked}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={p.hasSecret ? 'Stored — leave empty to keep' : ''}
            autoComplete="off"
            className={inputCls}
          />
        </div>
        {looksLikeClerkApiKey && (
          <div
            role="status"
            data-testid="sign-in-clerk-api-key-hint"
            className="sm:col-span-2 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-200 leading-snug"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-300" aria-hidden="true" />
            <p>
              Values starting with <code className="font-mono text-amber-100">pk_</code> or{' '}
              <code className="font-mono text-amber-100">sk_</code> are Clerk API keys. For SSO, open{' '}
              <strong className="font-semibold text-amber-100">Configure → OAuth applications</strong> in Clerk to copy
              your OAuth <strong className="font-semibold text-amber-100">Client ID</strong> and{' '}
              <strong className="font-semibold text-amber-100">Client Secret</strong>.
            </p>
          </div>
        )}
        {p.id === 'microsoft' && (
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor="sso-microsoft-tenant" className={labelCls}>
              Tenant (directory) ID
            </label>
            <input data-testid="sign-in-microsoft-tenant"
              id="sso-microsoft-tenant"
              value={tenant}
              disabled={locked}
              onChange={(e) => setTenant(e.target.value)}
              placeholder="common"
              className={inputCls}
            />
            <p className="text-[11px] text-slate-500">
              Empty or <code>common</code>: personal Microsoft accounts only, plus work accounts whose domain
              Microsoft has verified. Enter your organization&apos;s tenant ID to let its work accounts sign in.
            </p>
          </div>
        )}
        {p.id === 'clerk' && (
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor="sso-clerk-issuer" className={labelCls}>
              Clerk Discovery or Issuer URL
            </label>
            <input
              data-testid="sign-in-clerk-issuer"
              id="sso-clerk-issuer"
              aria-describedby="sso-clerk-issuer-help"
              value={issuer}
              disabled={locked}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder="https://your-app.clerk.accounts.dev"
              className={inputCls}
            />
            <p id="sso-clerk-issuer-help" className="text-[11px] text-slate-500 leading-snug">
              Paste the <strong className="text-slate-300">Discovery URL</strong> (
              <code className="text-slate-400">…/.well-known/openid-configuration</code>) or{' '}
              <strong className="text-slate-300">Authorize URL</strong> copied straight from your Clerk OAuth
              application — Fox trims the endpoint suffix automatically. Clerk&apos;s default{' '}
              <code className="text-slate-400">profile</code> and <code className="text-slate-400">email</code> scopes
              work out of the box.
            </p>
          </div>
        )}
      </div>
      {!locked && (
        <div className="flex gap-2">
          <button data-testid={`sign-in-provider-save-${p.id}`} type="button" className={primaryCls} onClick={() => void save()}>
            Save
          </button>
          {p.configured && (
            <button data-testid={`sign-in-provider-turn-off-${p.id}`}
              type="button"
              className={buttonCls}
              onClick={() => void run(() => apiRemoveSsoProvider(p.id), `${p.label} sign-in turned off.`)}
            >
              Turn off
            </button>
          )}
        </div>
      )}
      {children}
    </div>
  );
};

/** The one switch most installs need: Clerk's page as the sign-in page, with no keys to enter. */
const EasySignInSection: React.FC<{
  page: SignInSettingsState['clerkSignInPage'];
  enterprise: boolean;
  run: Run;
}> = ({ page, enterprise, run }) => (
  <section data-testid="sign-in-easy" className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-2">
    <div className="flex items-center gap-2">
      <h3 className="text-xs font-bold text-slate-200 flex-1">Google, GitHub, Microsoft and email</h3>
      <Status configured={page.enabled && page.works} source={page.source} />
    </div>
    <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
      <input
        type="checkbox"
        data-testid="sign-in-clerk-page-toggle"
        aria-describedby="sign-in-clerk-page-help"
        checked={page.enabled}
        disabled={page.source === 'env' || (!page.works && !page.enabled)}
        onChange={(e) =>
          void run(
            () => apiSetClerkSignInPage(e.target.checked),
            e.target.checked ? 'Fox now opens the Clerk sign-in page first.' : 'Fox shows its own sign-in page again.'
          )
        }
      />
      Open this sign-in page first
    </label>
    <p id="sign-in-clerk-page-help" className="text-[11px] text-slate-500 leading-snug">
      {page.works ? (
        <>
          Off: Fox&apos;s sign-in page shows email and password, and a button for these. On: Fox goes straight to the
          Clerk sign-in page{page.builtIn ? '' : ' of your own Clerk app'}, and Fox passwords keep working at{' '}
          <code className="text-slate-400">/?password=1</code>.
        </>
      ) : (
        <>
          Not available at this address.
          {enterprise && ' Add your own Clerk app under Enterprise SSO to use it here.'}
        </>
      )}
      {page.source === 'env' && ' Set on the server (SSO_CLERK_SIGN_IN_PAGE).'}
    </p>
  </section>
);

const MailSection: React.FC<{ mail: MailSettings; run: Run }> = ({ mail, run }) => {
  const me = useAuthStore((s) => s.user?.email ?? '');
  const [host, setHost] = useState(mail.host);
  const [port, setPort] = useState(String(mail.port || 587));
  const [security, setSecurity] = useState<MailSettings['security']>(mail.security);
  const [username, setUsername] = useState(mail.username);
  const [password, setPassword] = useState('');
  const [from, setFrom] = useState(mail.from);
  const [testTo, setTestTo] = useState(me);
  const locked = mail.source === 'env';

  const preset = (label: string) => {
    const p = MAIL_PRESETS.find((x) => x.label === label);
    if (!p) return;
    setHost(p.host);
    setPort(String(p.port));
    setSecurity(p.security);
  };

  const save = () =>
    run(async () => {
      await apiSaveMailSettings({
        host,
        port: Number(port),
        security,
        username,
        ...(password ? { password } : {}),
        from,
      });
      setPassword('');
    }, 'Email settings saved.');

  return (
    <section data-testid="sign-in-mail" className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5 space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-bold text-slate-200 flex-1">Email for invites and password resets</h3>
        <Status configured={mail.configured} source={mail.source} />
      </div>
      <p className="text-[11px] text-slate-500">
        Without email, invite and reset codes are shown to you here and written to the server log.
      </p>
      {!locked && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-500">Fill in for:</span>
          {MAIL_PRESETS.map((p) => (
            <button data-testid={`sign-in-mail-preset-${p.label}`} key={p.label} type="button" className={buttonCls} onClick={() => preset(p.label)}>
              {p.label}
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-4">
        <div className="flex flex-col gap-1 sm:col-span-2">
          <label htmlFor="mail-host" className={labelCls}>
            SMTP host
          </label>
          <input data-testid="sign-in-mail-host" id="mail-host" value={host} disabled={locked} onChange={(e) => setHost(e.target.value)} placeholder="smtp.example.com" className={inputCls} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="mail-port" className={labelCls}>
            Port
          </label>
          <input data-testid="sign-in-mail-port" id="mail-port" inputMode="numeric" value={port} disabled={locked} onChange={(e) => setPort(e.target.value)} className={inputCls} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="mail-security" className={labelCls}>
            Security
          </label>
          <select data-testid="sign-in-mail-security"
            id="mail-security"
            value={security}
            disabled={locked}
            onChange={(e) => setSecurity(e.target.value as MailSettings['security'])}
            className={inputCls}
          >
            <option value="tls">TLS (465)</option>
            <option value="starttls">STARTTLS (587)</option>
            <option value="none">None (local relay)</option>
          </select>
        </div>
        <div className="flex flex-col gap-1 sm:col-span-2">
          <label htmlFor="mail-username" className={labelCls}>
            Username
          </label>
          <input data-testid="sign-in-mail-username" id="mail-username" value={username} disabled={locked} onChange={(e) => setUsername(e.target.value)} autoComplete="off" className={inputCls} />
        </div>
        <div className="flex flex-col gap-1 sm:col-span-2">
          <label htmlFor="mail-password" className={labelCls}>
            Password
          </label>
          <PasswordInput
            data-testid="sign-in-mail-password"
            id="mail-password"
            value={password}
            disabled={locked}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={mail.hasPassword ? 'Stored — leave empty to keep' : ''}
            autoComplete="new-password"
            className={inputCls}
          />
        </div>
        <div className="flex flex-col gap-1 sm:col-span-4">
          <label htmlFor="mail-from" className={labelCls}>
            Send as
          </label>
          <input data-testid="sign-in-mail-from" id="mail-from" value={from} disabled={locked} onChange={(e) => setFrom(e.target.value)} placeholder="Fox <fox@example.com>" className={inputCls} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!locked && (
          <button data-testid="sign-in-mail-save" type="button" className={primaryCls} onClick={() => void save()}>
            Save
          </button>
        )}
        {mail.configured && (
          <>
            <input data-testid="sign-in-mail-test-to"
              aria-label="Send a test to"
              value={testTo}
              onChange={(e) => setTestTo(e.target.value)}
              placeholder="you@example.com"
              className={`${inputCls} max-w-[14rem]`}
            />
            <button data-testid="sign-in-mail-test-send"
              type="button"
              className={buttonCls}
              onClick={() => void run(() => apiSendTestEmail(testTo), `Test email sent to ${testTo}.`)}
            >
              Send test email
            </button>
            {!locked && (
              <button data-testid="sign-in-mail-turn-off" type="button" className={buttonCls} onClick={() => void run(() => apiRemoveMailSettings(), 'Email turned off.')}>
                Turn off
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
};
