/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { api, type RequestOptions } from './client';
import type { AppRole, Permission, PermissionMeta } from '../lib/permissions';

/** These routes predate the shared client and tolerate an empty reply; keep that. */
const EMPTY_OK: RequestOptions = { allowEmpty: true };

export interface AuthUser {
  id: string;
  email: string;
  onboardingCompleted: boolean;
  role: AppRole;
  permissions: Permission[];
  /** Nobody has entered this server's setup code yet: the role and permissions are limited until someone does. */
  serverUnconfirmed?: boolean;
}

export interface UserPreferences {
  role?: string;
  primaryDatabase?: string;
  primaryGoal?: string;
  theme?: string;
  onboardingCompleted: boolean;
}

/**
 * First-run setup state. Every install signs in; until one account can, the
 * sign-in screen offers setup instead.
 */
export interface SetupState {
  setupRequired: boolean;
  /** The install's bound email; setup must use it. */
  setupEmail: string | null;
  /** Setup needs the setup code now: this browser is not on the server's machine, and data is here already. */
  setupCodeRequired: boolean;
  /** Setup needs no code now; the account is limited until the code is entered in Preferences. */
  confirmLater?: boolean;
  /** An account exists, but nobody has entered the setup code yet: the owner can still take over with it. */
  serverUnconfirmed?: boolean;
  /** Whether the install is a demo; absent from a server that predates demo mode. */
  demo?: DemoModeInfo;
  /** `clerk`: people sign in on Clerk's page. Absent from a server that predates it. */
  signInPage?: 'clerk' | null;
  /** Whether email & password self-registration is enabled by an admin. */
  selfRegistration?: boolean;
}

const NO_SETUP: SetupState = { setupRequired: false, setupEmail: null, setupCodeRequired: false };

export async function apiSetupState(): Promise<SetupState> {
  try {
    return await api.get<SetupState>('/auth/setup', EMPTY_OK);
  } catch {
    return NO_SETUP;
  }
}

/** Create (or claim) the first admin account and sign in as it. */
export async function apiSetup(email: string, password: string, code?: string, subscribe = false): Promise<AuthUser> {
  const { user } = await api.post<{ user: AuthUser }>(
    '/auth/setup',
    { email, password, ...(code ? { code } : {}), ...(subscribe ? { subscribe: true } : {}) },
    EMPTY_OK
  );
  return user;
}

/** Prove with the setup code that this server is yours; answers the account with its full role. */
export async function apiConfirmServer(code: string): Promise<AuthUser> {
  return (await api.post<{ user: AuthUser }>('/auth/setup/confirm', { code })).user;
}

/** Print (and optionally rotate) the setup code in the Fox server terminal log. */
export async function apiAnnounceSetupCode(regenerate = false): Promise<{ ok: boolean }> {
  return api.post<{ ok: boolean }>('/auth/setup/code-announce', { regenerate }, EMPTY_OK);
}

/** When a launch session's account is due, and whether that time has come. */
export interface RegistrationDue {
  dueAt: string;
  required: boolean;
}

/** `mail`: a code was `sent`, none went out yet, or this install cannot send one (`off`). */
export interface EmailVerification {
  verified: boolean;
  mail?: 'sent' | 'not_sent' | 'off';
}

/**
 * The signed-in session. `launch` is the owner of a personal install who came
 * in through `foxschema open` before creating an account; `registration` says
 * when they must. `emailVerification` is set for an account asked to verify
 * its address. `workspaceId` is the workspace the server opened: the one the
 * browser asked for, or the default one when that is gone.
 */
export interface SessionInfo {
  user: AuthUser;
  launch: boolean;
  registration: RegistrationDue | null;
  emailVerification: EmailVerification | null;
  workspaceId?: string;
}

/** Current session, or null if not signed in. */
export async function apiSession(): Promise<SessionInfo | null> {
  try {
    const body = await api.get<
      Partial<Omit<SessionInfo, 'workspaceId'>> & { user: AuthUser | null; workspace?: { id?: string } }
    >('/auth/me', EMPTY_OK);
    if (!body?.user) return null;
    return {
      user: body.user,
      launch: body.launch === true,
      registration: body.registration ?? null,
      emailVerification: body.emailVerification ?? null,
      ...(body.workspace?.id ? { workspaceId: body.workspace.id } : {}),
    };
  } catch {
    return null;
  }
}

/** Current user, or null if not signed in. */
export async function apiMe(): Promise<AuthUser | null> {
  return (await apiSession())?.user ?? null;
}

/** Exchange the one-time token from a `foxschema open` launch link for a session. */
export async function apiLaunch(token: string): Promise<AuthUser> {
  const { user } = await api.post<{ user: AuthUser }>('/auth/launch', { token }, EMPTY_OK);
  return user;
}

/** How a verification code went out: this install's mail server, or the Fox mail service. */
export type VerifyDelivery = 'email' | 'service';

/** Send (again) the code that verifies the signed-in account's email. */
export async function apiSendVerification(): Promise<{ delivery?: VerifyDelivery; verified?: boolean; email?: string }> {
  return api.post('/auth/verify/send', {}, EMPTY_OK);
}

/** Enter the code from the verification email. */
export async function apiVerifyEmail(code: string): Promise<void> {
  await api.post('/auth/verify', { code }, EMPTY_OK);
}

export async function apiLogin(email: string, password: string): Promise<AuthUser> {
  const { user } = await api.post<{ user: AuthUser }>('/auth/login', { email, password }, EMPTY_OK);
  return user;
}

/** Self-register a new non-admin account with email and password, and sign in. */
export async function apiRegister(email: string, password: string, news = false): Promise<AuthUser> {
  const { user } = await api.post<{ user: AuthUser }>(
    '/auth/register',
    { email, password, ...(news ? { news: true } : {}) },
    EMPTY_OK
  );
  return user;
}

export async function apiLogout(): Promise<void> {
  await api.post('/auth/logout', undefined, EMPTY_OK);
}

/** End this account's sessions in every other browser; how many ended. */
export async function apiSignOutOthers(): Promise<number> {
  return (await api.post<{ signedOut: number }>('/auth/sign-out-others', undefined)).signedOut;
}

/** Where reset codes go on this install: by email, or to the server log. */
export type CodeDelivery = 'email' | 'log';
export type CodePurpose = 'reset' | 'invite';

/** Ask for a reset code. Answers the same whether or not the email has an account. */
export async function apiForgotPassword(email: string): Promise<{ delivery: CodeDelivery }> {
  return api.post<{ ok: true; delivery: CodeDelivery }>('/auth/password/forgot', { email }, EMPTY_OK);
}

/** Who a reset or invite code is for; throws when it is wrong or expired. */
export async function apiInspectCode(code: string): Promise<{ email: string; purpose: CodePurpose }> {
  return api.post('/auth/password/code', { code }, EMPTY_OK);
}

/**
 * Choose a password with a reset or invite code, and sign in. `subscribe` is
 * the new account's "Email me Fox news" choice (invites only).
 */
export async function apiRedeemCode(code: string, password: string, subscribe = false): Promise<AuthUser> {
  const { user } = await api.post<{ user: AuthUser }>(
    '/auth/password/reset',
    { code, password, ...(subscribe ? { subscribe: true } : {}) },
    EMPTY_OK
  );
  return user;
}

export async function apiGetPreferences(): Promise<UserPreferences> {
  const { preferences } = await api.get<{ preferences: UserPreferences }>('/user/preferences', EMPTY_OK);
  return preferences;
}

export async function apiPutPreferences(prefs: Partial<UserPreferences>): Promise<UserPreferences> {
  const { preferences } = await api.put<{ preferences: UserPreferences }>('/user/preferences', prefs, EMPTY_OK);
  return preferences;
}

export async function apiAdminListUsers(): Promise<{
  users: Array<{
    id: string;
    email: string;
    role: AppRole;
    active: boolean;
    /** False while an invite has not been accepted. */
    passwordSet?: boolean;
    /** Providers whose sign-in is linked to this account. */
    ssoProviders?: string[];
    createdAt: string;
    permissions: Permission[];
  }>;
}> {
  return api.get('/admin/users', EMPTY_OK);
}

/** A one-time code an admin asked for, and how it reached (or failed to reach) its owner. */
export interface IssuedCode {
  code: string;
  /** Opens the right page with the code filled in; '' when no public URL is set. */
  link: string;
  expiresAt: string;
  delivery: CodeDelivery | 'failed';
  deliveryError?: string;
}

/**
 * Admin adds an account (there is no self-registration). Without a password
 * this invites them: they get a code and choose their own password.
 */
export async function apiAdminCreateUser(
  email: string,
  password: string,
  role: AppRole
): Promise<{ invite?: IssuedCode }> {
  return api.post('/admin/users', { email, ...(password ? { password } : {}), role }, EMPTY_OK);
}

/** A fresh code for a user: a reset, or a new invite if they never chose a password. */
export async function apiAdminIssueCode(userId: string): Promise<IssuedCode & { purpose: CodePurpose }> {
  return api.post(`/admin/users/${encodeURIComponent(userId)}/code`, {}, EMPTY_OK);
}

// --- One admin or several --------------------------------------------------
export type AdminPolicyValue = 'one' | 'several';

export interface AdminPolicySettings {
  adminPolicy: AdminPolicyValue;
  /** `env` when FOX_ADMIN_POLICY sets it (read-only here); null before it is recorded. */
  source: SettingSource | null;
  activeAdmins: string[];
  /** Whether accounts other than admins may create workspaces. */
  membersCanCreateWorkspaces: boolean;
  /** Whether workspace owners may invite emails that have no account (which makes one). */
  ownersCanInviteNew: boolean;
}

export async function apiAdminGetPolicy(): Promise<AdminPolicySettings> {
  return api.get('/admin/policy', EMPTY_OK);
}

export async function apiAdminSetPolicy(adminPolicy: AdminPolicyValue): Promise<void> {
  await api.put('/admin/policy', { adminPolicy }, EMPTY_OK);
}

export async function apiAdminSetMembersCanCreateWorkspaces(on: boolean): Promise<void> {
  await api.put('/admin/policy', { membersCanCreateWorkspaces: on }, EMPTY_OK);
}

export async function apiAdminSetOwnersCanInviteNew(on: boolean): Promise<void> {
  await api.put('/admin/policy', { ownersCanInviteNew: on }, EMPTY_OK);
}

/** Make `userId` the admin; the caller takes `demoteTo` in the same step. */
export async function apiAdminTransferAdmin(
  userId: string,
  demoteTo: Exclude<AppRole, 'admin'> = 'owner'
): Promise<void> {
  await api.post(`/admin/users/${encodeURIComponent(userId)}/transfer-admin`, { demoteTo }, EMPTY_OK);
}

// --- Sign-in settings (SSO providers, email, public URL) --------------------
export type SsoProviderId = 'google' | 'microsoft' | 'github' | 'clerk';
export type SettingSource = 'env' | 'app';

export interface SsoProviderSettings {
  id: SsoProviderId;
  label: string;
  configured: boolean;
  source: SettingSource | null;
  clientId: string;
  hasSecret: boolean;
  tenant?: string;
  issuer?: string;
  /** The callback URL to register with the provider. */
  redirectUri: string;
}

export interface MailSettings {
  configured: boolean;
  source: SettingSource | null;
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  username: string;
  hasPassword: boolean;
  from: string;
}

export interface SsoAutoProvisionSettings {
  enabled: boolean;
  allowedDomains: string[];
  source: SettingSource | null;
}

export interface SignInSettingsState {
  publicUrl: string;
  publicUrlSource: SettingSource | null;
  providers: SsoProviderSettings[];
  mail: MailSettings;
  /** Demo mode: a banner on every page and `hint` on the sign-in page. */
  demo: { on: boolean; hint: string };
  /**
   * Whether Google sign-in also connects Google Cloud for secrets.
   * `dedicatedClient`: GCP_OAUTH_CLIENT_ID is set, so it never does.
   */
  googleCloud: { enabled: boolean; source: SettingSource | null; dedicatedClient: boolean };
  /** Opt-in SSO auto-provisioning for verified direct OAuth/OIDC sign-ins. */
  autoProvision: SsoAutoProvisionSettings;
  /** Whether to offer sign-in apps of one's own (EDITION=enterprise on the server). */
  enterpriseSso: boolean;
  /** Whether opening Fox goes straight to Clerk's sign-in page. */
  clerkSignInPage: {
    enabled: boolean;
    source: SettingSource | null;
    /** It uses Fox's own Clerk app, because this install has none. */
    builtIn: boolean;
    /** False when that app cannot send people back to this address. */
    works: boolean;
  };
  /** Whether people may create their own email & password account, and which role they receive. */
  selfRegistration: SelfRegistrationSettings;
}

export type SelfRegistrationRole = 'demo' | 'viewer' | 'editor' | 'owner' | 'admin';

export interface SelfRegistrationSettings {
  enabled: boolean;
  source: SettingSource | null;
  defaultRole?: SelfRegistrationRole;
  roleSource?: SettingSource | null;
}

export async function apiSignInSettings(): Promise<SignInSettingsState> {
  return api.get('/admin/sign-in', EMPTY_OK);
}

/** What the sign-in page and the demo banner read: public, before anyone signs in. */
export interface DemoModeInfo {
  on: boolean;
  /** The admin's sign-in hint, typically the published demo login. */
  hint?: string;
}

/** Save demo mode; answers the settings as saved (the hint is kept while off). */
export async function apiSaveDemoMode(input: { on?: boolean; hint?: string }): Promise<{ on: boolean; hint: string }> {
  return (await api.put<{ demo: { on: boolean; hint: string } }>('/admin/sign-in/demo', input)).demo;
}

export async function apiSaveSsoProvider(
  id: SsoProviderId,
  input: { clientId: string; clientSecret?: string; tenant?: string; issuer?: string }
): Promise<void> {
  await api.put(`/admin/sign-in/providers/${id}`, input, EMPTY_OK);
}

export async function apiRemoveSsoProvider(id: SsoProviderId): Promise<void> {
  await api.delete(`/admin/sign-in/providers/${id}`, undefined, EMPTY_OK);
}

export async function apiSaveMailSettings(input: {
  host: string;
  port: number;
  security: MailSettings['security'];
  username?: string;
  password?: string;
  from: string;
}): Promise<void> {
  await api.put('/admin/sign-in/mail', input, EMPTY_OK);
}

export async function apiRemoveMailSettings(): Promise<void> {
  await api.delete('/admin/sign-in/mail', undefined, EMPTY_OK);
}

export async function apiSendTestEmail(to: string): Promise<void> {
  await api.post('/admin/sign-in/mail/test', { to }, EMPTY_OK);
}

/** Whether Google sign-in also asks for Google Cloud access and saves a connection. */
export async function apiSetGoogleCloudAtSignIn(enabled: boolean): Promise<void> {
  await api.put('/admin/sign-in/google-cloud', { enabled }, EMPTY_OK);
}

/** Whether opening Fox goes straight to Clerk's sign-in page. */
export async function apiSetClerkSignInPage(enabled: boolean): Promise<void> {
  await api.put('/admin/sign-in/clerk-page', { enabled }, EMPTY_OK);
}

/** Whether people may create their own email & password account, and which role they receive. */
export async function apiSetSelfRegistration(
  input: boolean | { enabled?: boolean; defaultRole?: SelfRegistrationRole }
): Promise<void> {
  const body = typeof input === 'boolean' ? { enabled: input } : input;
  await api.put('/admin/sign-in/self-registration', body, EMPTY_OK);
}

export async function apiSavePublicUrl(url: string): Promise<void> {
  await api.put('/admin/sign-in/public-url', { url }, EMPTY_OK);
}

export async function apiSaveSsoAutoProvision(input: {
  enabled?: boolean;
  allowedDomains?: string[];
}): Promise<void> {
  await api.put('/admin/sign-in/auto-provision', input, EMPTY_OK);
}

export async function apiAdminSetUserRole(userId: string, role: AppRole): Promise<void> {
  await api.put(`/admin/users/${encodeURIComponent(userId)}/role`, { role }, EMPTY_OK);
}

export async function apiAdminSetUserActive(userId: string, active: boolean): Promise<void> {
  await api.put(`/admin/users/${encodeURIComponent(userId)}/active`, { active }, EMPTY_OK);
}

/** Remove a user's linked SSO logins; their sessions end. */
export async function apiAdminUnlinkSso(userId: string): Promise<void> {
  await api.delete(`/admin/users/${encodeURIComponent(userId)}/sso`, undefined, EMPTY_OK);
}

export async function apiAdminSetUserPassword(userId: string, password: string): Promise<void> {
  await api.put(`/admin/users/${encodeURIComponent(userId)}/password`, { password }, EMPTY_OK);
}

export async function apiAdminRolePermissions(): Promise<{
  matrix: Record<AppRole, Permission[]>;
  catalog: PermissionMeta[];
}> {
  return api.get('/admin/role-permissions', EMPTY_OK);
}

export async function apiAdminSetRolePermissions(
  role: AppRole,
  permissions: Permission[]
): Promise<Permission[]> {
  const { permissions: next } = await api.put<{ role: AppRole; permissions: Permission[] }>(`/admin/role-permissions/${encodeURIComponent(role)}`, { permissions }, EMPTY_OK);
  return next;
}

// --- Saved connections (server-side, credentials encrypted at rest) ---------
export interface SavedConnectionSummary {
  id: string;
  name: string;
  dialect: string;
  schema?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  /** How Fox authenticates: password (default), windows (NTLM), ldap (Db2 directory). */
  authMethod?: string;
  /** NTLM domain when authMethod is windows. */
  domain?: string;
  /** Whether a password is stored server-side (drives the "save password" checkbox on edit). */
  hasPassword?: boolean;
  /**
   * Stored TLS settings (never the client key). The edit form sends them back
   * unchanged; weakening them makes the server ask for the password again.
   */
  ssl?: { enabled: boolean; rejectUnauthorized?: boolean; ca?: string };
  /** MongoDB: the database the user is defined in (connection-string authSource). */
  authSource?: string;
  createdAt: string;
}

export async function apiListConnections(): Promise<SavedConnectionSummary[]> {
  const { connections } = await api.get<{ connections: SavedConnectionSummary[] }>('/connections', EMPTY_OK);
  return connections;
}

export async function apiCreateConnection(input: {
  name?: string;
  dialect: string;
  schema?: string;
  option: Record<string, unknown>;
  savePassword?: boolean;
}): Promise<SavedConnectionSummary> {
  const { connection } = await api.post<{ connection: SavedConnectionSummary }>('/connections', input, EMPTY_OK);
  return connection;
}

export async function apiUpdateConnection(
  id: string,
  input: {
    name?: string;
    dialect: string;
    schema?: string;
    option: Record<string, unknown>;
    savePassword?: boolean;
  }
): Promise<SavedConnectionSummary> {
  const { connection } = await api.put<{ connection: SavedConnectionSummary }>(`/connections/${id}`, input, EMPTY_OK);
  return connection;
}

export async function apiDeleteConnection(id: string): Promise<void> {
  await api.delete(`/connections/${id}`, undefined, EMPTY_OK);
}
