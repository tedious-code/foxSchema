/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * How people sign in, as an admin configured it.
 *
 * Three things: the SSO providers (Google, Microsoft, GitHub), the SMTP relay
 * that sends password-reset and invite emails, and the public URL those emails
 * link to. Each can come from environment variables — for Docker and servers —
 * or from the admin screen, for the desktop app where there is no environment
 * to edit. Environment wins, and an item set there is read-only on screen.
 *
 * Stored in `app_settings` as JSON; client secrets and the SMTP password are
 * encrypted with the install key, and nothing here ever returns them.
 */
import type { SmtpOptions, SmtpSecurity } from '@foxschema/db/mail';
import { AppSettingsStore } from '../settings/app-settings.service';
import { decryptSecret, encryptSecret } from '../crypto/crypto';
import { brokerUrl } from './sso-broker';

export type SsoProviderId = 'google' | 'microsoft' | 'github' | 'clerk';
export const SSO_PROVIDER_IDS: SsoProviderId[] = ['google', 'microsoft', 'github', 'clerk'];

const LABELS: Record<SsoProviderId, string> = {
  google: 'Google',
  microsoft: 'Microsoft',
  github: 'GitHub',
  clerk: 'Clerk',
};
const ENV: Record<SsoProviderId, { id: string; secret: string; tenant?: string; issuer?: string }> = {
  google: { id: 'SSO_GOOGLE_CLIENT_ID', secret: 'SSO_GOOGLE_CLIENT_SECRET' },
  microsoft: {
    id: 'SSO_MICROSOFT_CLIENT_ID',
    secret: 'SSO_MICROSOFT_CLIENT_SECRET',
    tenant: 'SSO_MICROSOFT_TENANT',
  },
  github: { id: 'SSO_GITHUB_CLIENT_ID', secret: 'SSO_GITHUB_CLIENT_SECRET' },
  clerk: {
    id: 'SSO_CLERK_CLIENT_ID',
    secret: 'SSO_CLERK_CLIENT_SECRET',
    issuer: 'SSO_CLERK_ISSUER',
  },
};

export type SettingSource = 'env' | 'app';

export interface SsoProviderConfig {
  id: SsoProviderId;
  label: string;
  clientId: string;
  clientSecret: string;
  /** Microsoft only: a tenant id or domain, or `common` / `organizations` / `consumers`. */
  tenant?: string;
  /** Clerk only: the Clerk Frontend API / OIDC issuer URL (e.g. `https://your-app.clerk.accounts.dev`). */
  issuer?: string;
  source: SettingSource;
}

export interface MailConfig {
  smtp: SmtpOptions;
  /** The sender, e.g. `Fox <fox@example.com>`. */
  from: string;
  source: SettingSource;
}

/** What the admin screen may see: no secret, only whether one is set. */
export interface SsoProviderSummary {
  id: SsoProviderId;
  label: string;
  configured: boolean;
  source: SettingSource | null;
  clientId: string;
  hasSecret: boolean;
  tenant?: string;
  issuer?: string;
}

export interface MailSummary {
  configured: boolean;
  source: SettingSource | null;
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  hasPassword: boolean;
  from: string;
}

export interface BrokerSummary {
  /** Google / GitHub through the Fox sign-in service on foxschema.com. */
  enabled: boolean;
  source: SettingSource | null;
  url: string;
  /** Whether admin accounts may sign in through it. */
  admins: boolean;
  adminsSource: SettingSource | null;
}

export interface GoogleCloudAtSignIn {
  enabled: boolean;
  source: SettingSource | null;
  /**
   * GCP_OAUTH_CLIENT_ID / _SECRET are set: Google Cloud has a client of its
   * own, and a token the sign-in client was granted would not refresh with
   * it. Sign-in then never asks for Google Cloud, whatever `enabled` says.
   */
  dedicatedClient: boolean;
}

export interface SignInSettingsSummary {
  publicUrl: string;
  publicUrlSource: SettingSource | null;
  providers: SsoProviderSummary[];
  mail: MailSummary;
  broker: BrokerSummary;
  /** Whether Google sign-in also connects Google Cloud for secrets. */
  googleCloud: GoogleCloudAtSignIn;
}

interface StoredProvider {
  clientId: string;
  secret: string;
  tenant?: string;
  issuer?: string;
}

interface StoredMail {
  host: string;
  port: number;
  security: SmtpSecurity;
  username?: string;
  password?: string;
  from: string;
}

const providerKey = (id: SsoProviderId) => `auth.sso.${id}`;
const MAIL_KEY = 'auth.mail';
const PUBLIC_URL_KEY = 'auth.public_url';
const BROKER_KEY = 'auth.broker';
const BROKER_ADMINS_KEY = 'auth.broker.admins';
const GOOGLE_CLOUD_KEY = 'auth.sso.google.cloud';
const SECURITIES: SmtpSecurity[] = ['tls', 'starttls', 'none'];

function env(name: string | undefined): string {
  return name ? (process.env[name] ?? '').trim() : '';
}

function parse<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function isSsoProviderId(id: string): id is SsoProviderId {
  return (SSO_PROVIDER_IDS as string[]).includes(id);
}

/**
 * The security a port implies when none is given: 465 is implicit TLS (RFC
 * 8314). STARTTLS there waits for a greeting the server never sends in the
 * clear, so every invite and reset email timed out.
 */
export function defaultSecurity(port: number): SmtpSecurity {
  return port === 465 ? 'tls' : 'starttls';
}

/** A public URL an email may link to: http(s), no path beyond `/`, no credentials. */
export function normalizePublicUrl(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Enter a full URL, such as https://fox.example.com.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The URL must start with https://.');
  if (url.username || url.password) throw new Error('The URL must not contain a user name or password.');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Validate a Clerk OIDC issuer URL: https:// (http:// allowed on loopback for local dev). */
export function normalizeIssuerUrl(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Issuer URL must be a valid URL, such as https://your-app.clerk.accounts.dev.');
  }
  const isLoopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new Error('Issuer URL must start with https://.');
  }
  if (url.username || url.password) {
    throw new Error('Issuer URL must not contain a user name or password.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export class SignInSettings {
  constructor(private settings = new AppSettingsStore()) {}

  private envProvider(id: SsoProviderId): SsoProviderConfig | null {
    const names = ENV[id];
    const clientId = env(names.id);
    const clientSecret = env(names.secret);
    if (!clientId || !clientSecret) return null;
    const rawIssuer = names.issuer ? env(names.issuer) : '';
    let issuer: string | undefined;
    if (id === 'clerk') {
      if (!rawIssuer) return null;
      try {
        issuer = normalizeIssuerUrl(rawIssuer);
      } catch {
        return null;
      }
    }
    return {
      id,
      label: LABELS[id],
      clientId,
      clientSecret,
      tenant: names.tenant ? env(names.tenant) || 'common' : undefined,
      issuer,
      source: 'env',
    };
  }

  private async storedProvider(id: SsoProviderId): Promise<StoredProvider | null> {
    return parse<StoredProvider>(await this.settings.get(providerKey(id)));
  }

  /** One provider with its secret, for the sign-in flow; null when not configured. */
  async provider(id: string): Promise<SsoProviderConfig | null> {
    if (!isSsoProviderId(id)) return null;
    const fromEnv = this.envProvider(id);
    if (fromEnv) return fromEnv;
    const stored = await this.storedProvider(id);
    if (!stored?.clientId || !stored.secret) return null;
    if (id === 'clerk' && !stored.issuer) return null;
    let clientSecret: string;
    try {
      clientSecret = decryptSecret(stored.secret);
    } catch {
      return null; // encrypted under another key: treat as not configured
    }
    return {
      id,
      label: LABELS[id],
      clientId: stored.clientId,
      clientSecret,
      tenant: id === 'microsoft' ? stored.tenant || 'common' : undefined,
      issuer: id === 'clerk' ? stored.issuer : undefined,
      source: 'app',
    };
  }

  /** The configured providers, in button order. */
  async providers(): Promise<SsoProviderConfig[]> {
    const all = await Promise.all(SSO_PROVIDER_IDS.map((id) => this.provider(id)));
    return all.filter((p): p is SsoProviderConfig => p !== null);
  }

  async saveProvider(
    id: SsoProviderId,
    input: { clientId?: string; clientSecret?: string; tenant?: string; issuer?: string }
  ): Promise<void> {
    if (this.envProvider(id)) throw new Error(`${LABELS[id]} is set by environment variables on the server.`);
    const clientId = (input.clientId ?? '').trim();
    if (!clientId) throw new Error('Client ID is required.');
    const existing = await this.storedProvider(id);
    const newSecret = (input.clientSecret ?? '').trim();
    const secret = newSecret ? encryptSecret(newSecret) : existing?.secret;
    if (!secret) throw new Error('Client secret is required.');
    const tenant = (input.tenant ?? '').trim();
    if (tenant && !/^[A-Za-z0-9.-]+$/.test(tenant)) throw new Error('Tenant must be a tenant id or domain.');
    let issuer: string | undefined;
    if (id === 'clerk') {
      issuer = normalizeIssuerUrl(input.issuer ?? existing?.issuer ?? '');
      if (!issuer) throw new Error('Issuer URL is required for Clerk.');
    }
    const stored: StoredProvider = {
      clientId,
      secret,
      ...(id === 'microsoft' && tenant ? { tenant } : {}),
      ...(id === 'clerk' && issuer ? { issuer } : {}),
    };
    await this.settings.set(providerKey(id), JSON.stringify(stored));
  }

  async removeProvider(id: SsoProviderId): Promise<void> {
    await this.settings.set(providerKey(id), '');
  }

  private envMail(): MailConfig | null {
    const host = env('SMTP_HOST');
    const from = env('SMTP_FROM');
    if (!host || !from) return null;
    const security = (env('SMTP_SECURITY') || defaultSecurity(Number(env('SMTP_PORT')))) as SmtpSecurity;
    return {
      smtp: {
        host,
        port: Number(env('SMTP_PORT')) || (security === 'tls' ? 465 : 587),
        security: SECURITIES.includes(security) ? security : 'starttls',
        username: env('SMTP_USERNAME') || undefined,
        password: env('SMTP_PASSWORD') || undefined,
      },
      from,
      source: 'env',
    };
  }

  /** How to send email, or null when no relay is configured. */
  async mail(): Promise<MailConfig | null> {
    const fromEnv = this.envMail();
    if (fromEnv) return fromEnv;
    const stored = parse<StoredMail>(await this.settings.get(MAIL_KEY));
    if (!stored?.host || !stored.from) return null;
    let password: string | undefined;
    try {
      password = stored.password ? decryptSecret(stored.password) : undefined;
    } catch {
      return null;
    }
    return {
      smtp: { host: stored.host, port: stored.port, security: stored.security, username: stored.username, password },
      from: stored.from,
      source: 'app',
    };
  }

  async saveMail(input: {
    host?: string;
    port?: number;
    security?: string;
    username?: string;
    password?: string;
    from?: string;
  }): Promise<void> {
    if (this.envMail()) throw new Error('Email is set by environment variables on the server.');
    const host = (input.host ?? '').trim();
    const from = (input.from ?? '').trim();
    const port = Number(input.port);
    const security = (input.security || defaultSecurity(port)) as SmtpSecurity;
    if (!host) throw new Error('SMTP host is required.');
    if (!/^[^\s@<>]+@[^\s@<>]+$/.test(from.replace(/^.*<([^>]+)>\s*$/, '$1'))) {
      throw new Error('Sender must be an email address, optionally with a name: Fox <fox@example.com>.');
    }
    if (!SECURITIES.includes(security)) throw new Error('Security must be tls, starttls or none.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535.');
    if (port === 465 && security === 'starttls') {
      throw new Error('Port 465 uses TLS from the first byte: choose TLS (465), or STARTTLS on port 587.');
    }
    const existing = parse<StoredMail>(await this.settings.get(MAIL_KEY));
    const newPassword = input.password ?? '';
    const stored: StoredMail = {
      host,
      port,
      security,
      username: (input.username ?? '').trim() || undefined,
      password: newPassword ? encryptSecret(newPassword) : existing?.password,
      from,
    };
    await this.settings.set(MAIL_KEY, JSON.stringify(stored));
  }

  async removeMail(): Promise<void> {
    await this.settings.set(MAIL_KEY, '');
  }

  /**
   * The address people reach this install at, for links in emails and SSO
   * callbacks. Empty when nobody set it: emails then carry the code alone,
   * because a link built from the request's Host header would let anyone who
   * can send a request choose where a victim's reset link points.
   */
  async publicUrl(): Promise<{ url: string; source: SettingSource | null }> {
    const fromEnv = env('APP_PUBLIC_URL') || env('SSO_REDIRECT_BASE');
    if (fromEnv) return { url: normalizePublicUrl(fromEnv), source: 'env' };
    const stored = (await this.settings.get(PUBLIC_URL_KEY)) ?? '';
    return { url: stored, source: stored ? 'app' : null };
  }

  async savePublicUrl(raw: string): Promise<void> {
    if (env('APP_PUBLIC_URL') || env('SSO_REDIRECT_BASE')) {
      throw new Error('The public URL is set by environment variables on the server.');
    }
    await this.settings.set(PUBLIC_URL_KEY, normalizePublicUrl(raw));
  }

  /**
   * Whether this install signs people in with Google / GitHub through the
   * Fox sign-in service. Off until an admin turns it on (or FOX_SSO_BROKER=on):
   * it means trusting foxschema.com to say who is signing in.
   */
  async broker(): Promise<{ enabled: boolean; source: SettingSource | null }> {
    const fromEnv = env('FOX_SSO_BROKER').toLowerCase();
    if (fromEnv === 'on' || fromEnv === 'true') return { enabled: true, source: 'env' };
    if (fromEnv === 'off' || fromEnv === 'false') return { enabled: false, source: 'env' };
    const stored = await this.settings.get(BROKER_KEY);
    return { enabled: stored === 'on', source: stored ? 'app' : null };
  }

  async setBroker(enabled: boolean): Promise<void> {
    if (env('FOX_SSO_BROKER')) throw new Error('The Fox sign-in service is set by FOX_SSO_BROKER on the server.');
    await this.settings.set(BROKER_KEY, enabled ? 'on' : 'off');
  }

  /**
   * Whether admin accounts may sign in through the Fox sign-in service. On by
   * default; turned off, whoever controls foxschema.com or its signing key
   * still cannot sign in as an admin here, only as people with less power.
   * FOX_SSO_BROKER_ADMINS=off sets it on the server.
   */
  async brokerAdmins(): Promise<{ allowed: boolean; source: SettingSource | null }> {
    const fromEnv = env('FOX_SSO_BROKER_ADMINS').toLowerCase();
    if (fromEnv === 'on' || fromEnv === 'true') return { allowed: true, source: 'env' };
    if (fromEnv === 'off' || fromEnv === 'false') return { allowed: false, source: 'env' };
    const stored = await this.settings.get(BROKER_ADMINS_KEY);
    return { allowed: stored !== 'off', source: stored ? 'app' : null };
  }

  async setBrokerAdmins(allowed: boolean): Promise<void> {
    if (env('FOX_SSO_BROKER_ADMINS')) throw new Error('Whether admins may use the Fox sign-in service is set by FOX_SSO_BROKER_ADMINS on the server.');
    await this.settings.set(BROKER_ADMINS_KEY, allowed ? 'on' : 'off');
  }

  /**
   * Whether signing in with this install's own Google app also asks for
   * read-only Google Cloud access and, the first time someone grants it,
   * saves a "Google Cloud" connection in their personal workspace. Off by
   * default: it puts a Google Cloud consent in front of everyone who signs in
   * with Google. SSO_GOOGLE_CONNECT_GCP=on|off sets it on the server.
   */
  async googleCloudAtSignIn(): Promise<GoogleCloudAtSignIn> {
    // The same pair internal/gcp-oauth.ts prefers over the sign-in client.
    const dedicatedClient = !!(env('GCP_OAUTH_CLIENT_ID') && env('GCP_OAUTH_CLIENT_SECRET'));
    const fromEnv = env('SSO_GOOGLE_CONNECT_GCP').toLowerCase();
    if (fromEnv === 'on' || fromEnv === 'true') return { enabled: true, source: 'env', dedicatedClient };
    if (fromEnv === 'off' || fromEnv === 'false') return { enabled: false, source: 'env', dedicatedClient };
    const stored = await this.settings.get(GOOGLE_CLOUD_KEY);
    return { enabled: stored === 'on', source: stored ? 'app' : null, dedicatedClient };
  }

  async setGoogleCloudAtSignIn(enabled: boolean): Promise<void> {
    if (env('SSO_GOOGLE_CONNECT_GCP')) {
      throw new Error('Connecting Google Cloud at sign-in is set by SSO_GOOGLE_CONNECT_GCP on the server.');
    }
    await this.settings.set(GOOGLE_CLOUD_KEY, enabled ? 'on' : 'off');
  }

  async summary(): Promise<SignInSettingsSummary> {
    const { url, source } = await this.publicUrl();
    const providers = await Promise.all(
      SSO_PROVIDER_IDS.map(async (id): Promise<SsoProviderSummary> => {
        const fromEnv = this.envProvider(id);
        const stored = fromEnv ? null : await this.storedProvider(id);
        const active = await this.provider(id);
        return {
          id,
          label: LABELS[id],
          configured: !!active,
          source: fromEnv ? 'env' : stored?.clientId ? 'app' : null,
          clientId: fromEnv?.clientId ?? stored?.clientId ?? '',
          hasSecret: !!(fromEnv?.clientSecret || stored?.secret),
          ...(id === 'microsoft' ? { tenant: fromEnv?.tenant ?? stored?.tenant ?? '' } : {}),
          ...(id === 'clerk' ? { issuer: fromEnv?.issuer ?? stored?.issuer ?? '' } : {}),
        };
      })
    );
    const envMail = this.envMail();
    const storedMail = envMail ? null : parse<StoredMail>(await this.settings.get(MAIL_KEY));
    const mailSmtp = envMail?.smtp ?? storedMail;
    const mail: MailSummary = {
      configured: !!(await this.mail()),
      source: envMail ? 'env' : storedMail?.host ? 'app' : null,
      host: mailSmtp?.host ?? '',
      port: mailSmtp?.port ?? 587,
      security: mailSmtp?.security ?? 'starttls',
      username: mailSmtp?.username ?? '',
      hasPassword: !!mailSmtp?.password,
      from: envMail?.from ?? storedMail?.from ?? '',
    };
    const broker = await this.broker();
    const admins = await this.brokerAdmins();
    return {
      publicUrl: url,
      publicUrlSource: source,
      providers,
      mail,
      broker: { ...broker, url: brokerUrl(), admins: admins.allowed, adminsSource: admins.source },
      googleCloud: await this.googleCloudAtSignIn(),
    };
  }
}
