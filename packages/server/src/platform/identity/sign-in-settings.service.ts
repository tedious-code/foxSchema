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
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isAppRole, type AppRole } from '@foxschema/shared';
import type { SmtpOptions, SmtpSecurity } from '@foxschema/db/mail';
import { AppSettingsStore } from '../settings/app-settings.service';
import { decryptSecret, encryptSecret } from '../crypto/crypto';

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

/**
 * Fox's own Clerk app, used when this install has none of its own, so that
 * turning sign-in on asks for no keys. It is a public OAuth client: there is
 * no secret to ship, and PKCE protects the exchange. Clerk sends people back
 * only to addresses registered with the app, which are these.
 */
const DEFAULT_CLERK = {
  clientId: 'PDE5gt59FwS663M6',
  issuer: 'https://clerk.foxschema.com',
};
export const DEFAULT_CLERK_ORIGINS: readonly string[] = [
  'https://web.foxschema.com',
  'https://demo.foxschema.com',
  'http://localhost:3210',
  'http://localhost:5173',
];

export type SettingSource = 'env' | 'app';

export interface SsoProviderConfig {
  id: SsoProviderId;
  label: string;
  clientId: string;
  /** Empty for a public client: Fox's own Clerk app. */
  clientSecret: string;
  /** Fox's own Clerk app rather than one this install set up. */
  builtIn?: boolean;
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

export interface SsoAutoProvisionSummary {
  enabled: boolean;
  allowedDomains: string[];
  source: SettingSource | null;
}

export interface ClerkSignInPage {
  /** Opening Fox goes straight to Clerk's page, once Clerk is configured. */
  enabled: boolean;
  source: SettingSource | null;
  /** Whether it uses Fox's own Clerk app, because this install has none. */
  builtIn: boolean;
}

export type SelfRegistrationRole = Exclude<AppRole, 'demo'>;

export const SELF_REGISTRATION_ROLES: readonly SelfRegistrationRole[] = ['viewer', 'editor', 'owner', 'admin'];

export function isSelfRegistrationRole(value: unknown): value is SelfRegistrationRole {
  return isAppRole(value) && value !== 'demo';
}

export interface SelfRegistrationSummary {
  enabled: boolean;
  source: SettingSource | null;
  defaultRole: SelfRegistrationRole;
  roleSource: SettingSource | null;
}

export interface SignInSettingsSummary {
  publicUrl: string;
  publicUrlSource: SettingSource | null;
  providers: SsoProviderSummary[];
  mail: MailSummary;
  /** Whether Google sign-in also connects Google Cloud for secrets. */
  googleCloud: GoogleCloudAtSignIn;
  /** Whether verified direct SSO sign-ins may auto-create non-admin accounts. */
  autoProvision: SsoAutoProvisionSummary;
  /** Whether Clerk's page is this install's sign-in page. */
  clerkSignInPage: ClerkSignInPage;
  /** Whether people may create their own non-admin email & password account. */
  selfRegistration: SelfRegistrationSummary;
}

interface StoredAutoProvision {
  enabled: boolean;
  allowedDomains?: string[];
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
const GOOGLE_CLOUD_KEY = 'auth.sso.google.cloud';
const AUTO_PROVISION_KEY = 'auth.sso.auto_provision';
const CLERK_PAGE_KEY = 'auth.sso.clerk.sign_in_page';
const SELF_REGISTRATION_KEY = 'auth.self_registration';
const SELF_REGISTRATION_ROLE_KEY = 'auth.self_registration.default_role';
const SECURITIES: SmtpSecurity[] = ['tls', 'starttls', 'none'];

const CLERK_API_KEY_PREFIX = /^(pk_test_|pk_live_|sk_test_|sk_live_)/i;
const CLERK_API_KEY_ERROR =
  'Use the OAuth Client ID and Client Secret from Clerk Dashboard → Configure → OAuth applications (not pk_/sk_ API keys).';

const CLERK_ENDPOINT_SUFFIXES = [
  '/.well-known/openid-configuration',
  '/oauth/authorize',
  '/oauth/token_info',
  '/oauth/token',
  '/oauth/userinfo',
] as const;

const V4_PRIVATE_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function isValidDomainLabel(label: string): boolean {
  return (
    label.length >= 1 &&
    label.length <= 63 &&
    !label.startsWith('-') &&
    !label.endsWith('-') &&
    /^[a-z0-9-]+$/.test(label)
  );
}

function isValidMultiLabelDomain(domain: string): boolean {
  if (!domain || domain.length > 253) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(isValidDomainLabel);
}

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

/**
 * Whether the Sign-in tab offers Enterprise SSO: sign-in apps of one's own. It
 * decides what the tab shows, not what works: a
 * provider already set up, or set by SSO_*, keeps working in any edition.
 */
export function enterpriseSso(): boolean {
  return env('EDITION').toLowerCase() === 'enterprise';
}

/** Why Fox's own Clerk app cannot be used at `origin`, and what to do. */
export function defaultClerkAddressError(origin: string): string {
  const own = enterpriseSso() ? ' To use this address, add your own Clerk app under Enterprise SSO.' : '';
  return `Fox's built-in sign-in works at ${DEFAULT_CLERK_ORIGINS.join(', ')}, not at ${origin}.${own}`;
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

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function parseIpv6Hextets(address: string): number[] | null {
  let a = address.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (dotted) {
    const o = dotted.slice(1).map(Number);
    if (o.some((n) => n > 255)) return null;
    a = `${a.slice(0, dotted.index)}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const parts = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

/** True when `ip` is private, loopback, link-local, CGNAT, multicast, cloud-metadata, or reserved. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const raw = (ip ?? '').trim();
  if (!raw || raw.includes('%')) return true;
  const bare = raw.replace(/^\[|\]$/g, '');
  const family = isIP(bare);
  if (family === 4) {
    const n = ipv4ToInt(bare);
    return V4_PRIVATE_CIDRS.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (ipv4ToInt(base) & mask);
    });
  }
  if (family === 6) {
    const h = parseIpv6Hextets(bare);
    if (!h) return true;
    const toV4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zeroUntil = (n: number) => h.slice(0, n).every((x) => x === 0);
    if (h.every((x) => x === 0)) return true; // ::
    if (zeroUntil(7) && h[7] === 1) return true; // ::1
    if (zeroUntil(5) && h[5] === 0xffff) return isPrivateOrReservedIp(toV4(h[6]!, h[7]!)); // ::ffff:x.y.z.w
    if (zeroUntil(6)) return isPrivateOrReservedIp(toV4(h[6]!, h[7]!)); // IPv4-compatible ::x.y.z.w
    if (h[0] === 0x64 && h[1] === 0xff9b) {
      // NAT64 64:ff9b::/96 (and local-use 64:ff9b:1::/48)
      if (!h.slice(2, 6).every((x) => x === 0)) return true;
      return isPrivateOrReservedIp(toV4(h[6]!, h[7]!));
    }
    if (h[0] === 0x2002) {
      // 6to4 2002::/16 embeds IPv4 in h[1..2]
      return isPrivateOrReservedIp(toV4(h[1]!, h[2]!));
    }
    const first = h[0]!;
    return (
      (first & 0xfe00) === 0xfc00 || // unique-local fc00::/7
      (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
      (first & 0xffc0) === 0xfec0 || // site-local fec0::/10
      (first & 0xff00) === 0xff00 // multicast ff00::/8
    );
  }
  return true;
}

function isBlockedInternalHostname(bareHost: string): boolean {
  return (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost === 'local' ||
    bareHost.endsWith('.local') ||
    bareHost === 'internal' ||
    bareHost.endsWith('.internal') ||
    bareHost === 'metadata.google.internal' ||
    bareHost === 'metadata.goog'
  );
}

/** True when local loopback OIDC issuers (localhost / 127.0.0.1) are permitted. */
export function allowLocalOidcIssuer(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.FOX_ALLOW_LOCAL_ISSUER === '1';
}

/**
 * Resolve `hostname` and ensure every resolved A/AAAA address is a public IP
 * (defends outbound OIDC token/userinfo fetches against DNS rebinding to internal networks).
 */
export async function assertPublicOidcHost(
  hostname: string,
  lookupFn: (host: string) => Promise<Array<{ address: string }>> = (host) => dnsLookup(host, { all: true })
): Promise<void> {
  const bare = (hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!bare || isBlockedInternalHostname(bare)) {
    throw new Error(`OIDC issuer host "${bare || hostname}" is not a public hostname.`);
  }
  if (isIP(bare) !== 0 || bare.includes(':')) {
    if (isPrivateOrReservedIp(bare)) {
      throw new Error(`OIDC issuer host "${bare}" resolves to a private or reserved IP address.`);
    }
    return;
  }
  const records = await lookupFn(bare);
  if (!records || records.length === 0) {
    throw new Error(`Could not resolve OIDC issuer host "${bare}".`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(`OIDC issuer host "${bare}" resolves to a private or reserved IP address.`);
    }
  }
}

/** In place of a domain list: any email the provider verified. Said out loud, never the default. */
export const ANY_DOMAIN = '*';

/**
 * Normalize and validate an allowlist of email domains for opt-in SSO auto-provisioning.
 */
export function normalizeAllowedDomains(raw: string[] | string): string[] {
  const items = typeof raw === 'string' ? raw.split(/[\n,]+/) : raw;
  if (!Array.isArray(items)) {
    throw new Error('Allowed domains must be a list of domain names such as acme.com.');
  }
  const named = items.map((d) => (typeof d === 'string' ? d.trim() : d)).filter((d) => d !== '');
  if (named.includes(ANY_DOMAIN)) {
    if (named.length > 1) throw new Error('Use * on its own (any verified email), or list domains such as acme.com.');
    return [ANY_DOMAIN];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') {
      throw new Error('Each allowed domain must be a domain name such as acme.com.');
    }
    const cleaned = item.trim().toLowerCase().replace(/^@/, '');
    if (!cleaned) continue;
    if (!isValidMultiLabelDomain(cleaned)) {
      throw new Error(`Invalid email domain "${item.trim()}". Enter a valid domain such as acme.com.`);
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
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
  if (url.username || url.password) {
    throw new Error('Issuer URL must not contain a user name or password.');
  }
  if (url.search || url.hash) {
    throw new Error('Issuer URL must not contain a query string or fragment.');
  }
  const bareHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const isLoopback = bareHost === 'localhost' || bareHost === '127.0.0.1';
  const allowLocalIssuer = allowLocalOidcIssuer();
  if (isLoopback && !allowLocalIssuer) {
    throw new Error('Localhost and loopback issuer URLs are not allowed in production.');
  }
  const isDevLoopback = isLoopback && allowLocalIssuer;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isDevLoopback)) {
    throw new Error('Issuer URL must start with https://.');
  }
  if (!isDevLoopback) {
    if (isBlockedInternalHostname(bareHost)) {
      throw new Error('Issuer URL must use a public hostname.');
    }
    if ((isIP(bareHost) !== 0 || bareHost.includes(':')) && isPrivateOrReservedIp(bareHost)) {
      throw new Error('Issuer URL must not point to a private, loopback, or reserved IP address.');
    }
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  for (const suffix of CLERK_ENDPOINT_SUFFIXES) {
    if (pathname.toLowerCase().endsWith(suffix)) {
      pathname = pathname.slice(0, -suffix.length).replace(/\/+$/, '');
      break;
    }
  }
  return `${url.origin}${pathname}`;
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

  /**
   * One provider with its secret, for the sign-in flow; null when not
   * configured. Clerk falls back to Fox's own app.
   */
  async provider(id: string): Promise<SsoProviderConfig | null> {
    if (!isSsoProviderId(id)) return null;
    if (id === 'clerk' && (await this.usesDefaultClerk())) {
      return (await this.offersDefaultClerk()) ? this.defaultClerk() : null;
    }
    return this.ownProvider(id);
  }

  private defaultClerk(): SsoProviderConfig {
    return { id: 'clerk', label: LABELS.clerk, ...DEFAULT_CLERK, clientSecret: '', builtIn: true, source: 'app' };
  }

  /**
   * True when nobody started setting up a Clerk app here. A half-set or
   * unreadable one is a mistake to report, not a reason to switch to another
   * Clerk, whose users are different people.
   */
  private async usesDefaultClerk(): Promise<boolean> {
    return !env(ENV.clerk.id) && !(await this.storedProvider('clerk'))?.clientId;
  }

  /**
   * Fox's own Clerk app is offered beside the password form until this install
   * has sign-in apps of its own, whose rules (a tenant, a company account) it
   * would go around. SSO_CLERK_SIGN_IN_PAGE decides either way.
   */
  private async offersDefaultClerk(): Promise<boolean> {
    const page = await this.clerkSignInPage();
    if (page.enabled) return true;
    if (page.source === 'env') return false;
    const own = await Promise.all(SSO_PROVIDER_IDS.map((id) => this.ownProvider(id)));
    return own.every((p) => p === null);
  }

  /** A provider this install set up itself. */
  private async ownProvider(id: SsoProviderId): Promise<SsoProviderConfig | null> {
    const fromEnv = this.envProvider(id);
    if (fromEnv) return fromEnv;
    const stored = await this.storedProvider(id);
    if (!stored?.clientId || !stored.secret) return null;
    let issuer: string | undefined;
    if (id === 'clerk') {
      if (!stored.issuer) return null;
      try {
        issuer = normalizeIssuerUrl(stored.issuer);
      } catch {
        return null;
      }
      if (!issuer) return null;
    }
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
      issuer,
      source: 'app',
    };
  }

  /** The configured providers, in button order. */
  async providers(): Promise<SsoProviderConfig[]> {
    const all = await Promise.all(SSO_PROVIDER_IDS.map((id) => this.provider(id)));
    return all.filter((p): p is SsoProviderConfig => p !== null);
  }

  /**
   * Who may get an account by signing in with `provider`. Anyone can sign up at
   * Fox's own Clerk app, so it makes accounts only where an admin chose it.
   */
  async autoProvisionFor(provider: SsoProviderConfig): Promise<SsoAutoProvisionSummary> {
    const rule = await this.autoProvision();
    return provider.builtIn && !(await this.clerkSignInPage()).enabled ? { ...rule, enabled: false } : rule;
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
    if (id === 'clerk' && (CLERK_API_KEY_PREFIX.test(clientId) || CLERK_API_KEY_PREFIX.test(newSecret))) {
      throw new Error(CLERK_API_KEY_ERROR);
    }
    const secret = newSecret ? encryptSecret(newSecret) : existing?.secret;
    if (!secret) throw new Error('Client secret is required.');
    const tenant = (input.tenant ?? '').trim();
    if (tenant && !/^[A-Za-z0-9.-]+$/.test(tenant)) throw new Error('Tenant must be a tenant id or domain.');
    let issuer: string | undefined;
    if (id === 'clerk') {
      issuer = normalizeIssuerUrl(input.issuer ?? existing?.issuer ?? '');
      if (!issuer) throw new Error('Issuer URL is required for Clerk.');
      if (existing?.issuer && existing.issuer !== issuer && !newSecret) {
        throw new Error('Enter the client secret when changing the Clerk issuer URL.');
      }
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
    // Never move people to Fox's own Clerk app unasked: its users are others.
    if (id === 'clerk') await this.settings.set(CLERK_PAGE_KEY, 'off');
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

  /**
   * Whether Clerk's page is this install's sign-in page. Off until an admin
   * turns it on. SSO_CLERK_SIGN_IN_PAGE=on|off sets it on the server.
   */
  async clerkSignInPage(): Promise<ClerkSignInPage> {
    const fromEnv = env('SSO_CLERK_SIGN_IN_PAGE').toLowerCase();
    const builtIn = await this.usesDefaultClerk();
    if (fromEnv === 'on' || fromEnv === 'true') return { enabled: true, source: 'env', builtIn };
    if (fromEnv === 'off' || fromEnv === 'false') return { enabled: false, source: 'env', builtIn };
    const stored = await this.settings.get(CLERK_PAGE_KEY);
    return { enabled: stored === 'on', source: stored ? 'app' : null, builtIn };
  }

  /** `origin`: the address people reach this install at. */
  async setClerkSignInPage(enabled: boolean, origin: string): Promise<void> {
    if (env('SSO_CLERK_SIGN_IN_PAGE')) {
      throw new Error("Using Clerk's page to sign in is set by SSO_CLERK_SIGN_IN_PAGE on the server.");
    }
    if (enabled) {
      if (await this.usesDefaultClerk()) {
        if (!DEFAULT_CLERK_ORIGINS.includes(origin)) throw new Error(defaultClerkAddressError(origin));
      } else if (!(await this.ownProvider('clerk'))) {
        throw new Error('Finish setting up your own Clerk app, or turn it off.');
      }
    }
    await this.settings.set(CLERK_PAGE_KEY, enabled ? 'on' : 'off');
  }

  /** The page people sign in on, for the browser: null is Fox's own. */
  async signInPage(origin: string): Promise<'clerk' | null> {
    if (!(await this.clerkSignInPage()).enabled) return null;
    const clerk = await this.provider('clerk');
    // Clerk would refuse to send people back here, and they could not get in.
    if (!clerk || (clerk.builtIn && !DEFAULT_CLERK_ORIGINS.includes(origin))) return null;
    return 'clerk';
  }

  /**
   * Opt-in SSO auto-provisioning: off by default (invite-only). When enabled,
   * direct OAuth/OIDC sign-ins with a verified email in `allowedDomains` may
   * create a non-admin member account automatically. With no domains it stays
   * off: "anyone with a Google account" has to be asked for, as `*`.
   */
  async autoProvision(): Promise<SsoAutoProvisionSummary> {
    const rawEnabled = env('SSO_AUTO_PROVISION').toLowerCase();
    const rawDomains = env('SSO_ALLOWED_DOMAINS');
    if (rawEnabled || rawDomains) {
      const enabled = rawEnabled === '1' || rawEnabled === 'true' || rawEnabled === 'on';
      let allowedDomains: string[] = [];
      if (rawDomains) {
        try {
          allowedDomains = normalizeAllowedDomains(rawDomains);
        } catch {
          // Fail closed if server env allowlist is malformed.
          return { enabled: false, allowedDomains: [], source: 'env' };
        }
      }
      return { enabled: enabled && allowedDomains.length > 0, allowedDomains, source: 'env' };
    }
    const stored = parse<StoredAutoProvision>(await this.settings.get(AUTO_PROVISION_KEY));
    if (!stored) return { enabled: false, allowedDomains: [], source: null };
    let allowedDomains: string[] = [];
    if (Array.isArray(stored.allowedDomains)) {
      try {
        allowedDomains = normalizeAllowedDomains(stored.allowedDomains);
      } catch {
        return { enabled: false, allowedDomains: [], source: 'app' };
      }
    }
    return { enabled: stored.enabled === true && allowedDomains.length > 0, allowedDomains, source: 'app' };
  }

  async saveAutoProvision(input: {
    enabled?: boolean;
    allowedDomains?: string[] | string;
  }): Promise<SsoAutoProvisionSummary> {
    if (env('SSO_AUTO_PROVISION') || env('SSO_ALLOWED_DOMAINS')) {
      throw new Error('SSO auto-provisioning is configured by server environment variables.');
    }
    const existing = parse<StoredAutoProvision>(await this.settings.get(AUTO_PROVISION_KEY));
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled === true;
    const allowedDomains =
      input.allowedDomains !== undefined
        ? normalizeAllowedDomains(input.allowedDomains)
        : normalizeAllowedDomains(existing?.allowedDomains ?? []);
    if (enabled && allowedDomains.length === 0) {
      throw new Error('List the email domains that may get an account, or enter * to allow any verified email.');
    }
    const stored: StoredAutoProvision = { enabled, allowedDomains };
    await this.settings.set(AUTO_PROVISION_KEY, JSON.stringify(stored));
    return { enabled, allowedDomains, source: 'app' };
  }

  /**
   * Whether people may create their own account on the sign-in screen (email &
   * password or SSO), and which role those accounts receive. On by default
   * with least-privilege `viewer` role; any administrator can turn it off for
   * invite-only access.
   * FOX_SELF_REGISTRATION=on|off|true|false and
   * FOX_SELF_REGISTRATION_ROLE=viewer|editor|owner|admin set them on the server.
   */
  async selfRegistration(): Promise<SelfRegistrationSummary> {
    const fromEnv = env('FOX_SELF_REGISTRATION').toLowerCase();
    let enabled: boolean;
    let source: SettingSource | null;
    if (fromEnv === 'on' || fromEnv === 'true') {
      enabled = true;
      source = 'env';
    } else if (fromEnv) {
      enabled = false;
      source = 'env';
    } else {
      const stored = await this.settings.get(SELF_REGISTRATION_KEY);
      if (stored) {
        enabled = stored === 'on';
        source = 'app';
      } else {
        enabled = true;
        source = null;
      }
    }

    const roleFromEnv = env('FOX_SELF_REGISTRATION_ROLE').toLowerCase();
    let defaultRole: SelfRegistrationRole = 'viewer';
    let roleSource: SettingSource | null = null;
    if (roleFromEnv) {
      defaultRole = isSelfRegistrationRole(roleFromEnv) ? roleFromEnv : 'viewer';
      roleSource = 'env';
    } else {
      const storedRole = (await this.settings.get(SELF_REGISTRATION_ROLE_KEY))?.toLowerCase();
      if (isSelfRegistrationRole(storedRole)) {
        defaultRole = storedRole;
        roleSource = 'app';
      }
    }

    return { enabled, source, defaultRole, roleSource };
  }

  async setSelfRegistration(enabled?: boolean, defaultRole?: SelfRegistrationRole): Promise<void> {
    if (enabled !== undefined) {
      if (env('FOX_SELF_REGISTRATION')) {
        throw new Error('Self-registration is set by FOX_SELF_REGISTRATION on the server.');
      }
      await this.settings.set(SELF_REGISTRATION_KEY, enabled ? 'on' : 'off');
    }
    if (defaultRole !== undefined) {
      if (env('FOX_SELF_REGISTRATION_ROLE')) {
        throw new Error('Self-registration default role is set by FOX_SELF_REGISTRATION_ROLE on the server.');
      }
      if (!isSelfRegistrationRole(defaultRole)) {
        throw new Error('Default role must be viewer, editor, owner, or admin.');
      }
      await this.settings.set(SELF_REGISTRATION_ROLE_KEY, defaultRole);
    }
  }

  async summary(): Promise<SignInSettingsSummary> {
    const { url, source } = await this.publicUrl();
    const providers = await Promise.all(
      SSO_PROVIDER_IDS.map(async (id): Promise<SsoProviderSummary> => {
        const fromEnv = this.envProvider(id);
        const stored = fromEnv ? null : await this.storedProvider(id);
        const active = await this.ownProvider(id);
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
    return {
      publicUrl: url,
      publicUrlSource: source,
      providers,
      mail,
      googleCloud: await this.googleCloudAtSignIn(),
      autoProvision: await this.autoProvision(),
      clerkSignInPage: await this.clerkSignInPage(),
      selfRegistration: await this.selfRegistration(),
    };
  }
}
