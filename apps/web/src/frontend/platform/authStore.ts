/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { create } from 'zustand';
import {
  apiConfirmServer,
  apiLaunch,
  apiLogin,
  apiLogout,
  apiPutPreferences,
  apiRedeemCode,
  apiRegister,
  apiSendVerification,
  apiSession,
  apiSetup,
  apiSetupState,
  apiVerifyEmail,
  type AuthUser,
  type DemoModeInfo,
  type EmailVerification,
  type RegistrationDue,
  type SessionInfo,
  type SetupState,
  type UserPreferences,
} from '@/shared/api/authApi';
import { onWorkspaceUnavailable } from '@/shared/api/client';
import { followServerWorkspace, followSignedInUser } from '@/shared/lib/editorWorkspaceStorage';
import { reloadPage } from '@/shared/lib/reloadPage';
import type { Permission } from '@/shared/lib/permissions';
import { userCan } from '@/shared/lib/permissions';

/** `setup`: no account can sign in yet, so the first admin must be created. */
type AuthStatus = 'loading' | 'setup' | 'anon' | 'onboarding' | 'ready';

interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  error: string | null;
  busy: boolean;
  /** First-run setup details, while status is `setup` or a launch session has no account yet. */
  setupState: SetupState | null;
  /** Whether the install is a demo (banner, sign-in hint); read with the setup state at startup. */
  demo: DemoModeInfo | null;
  /** `clerk`: people sign in on Clerk's page; read with the setup state at startup. */
  signInPage: 'clerk' | null;
  /** Whether email & password self-registration is enabled by an admin. */
  selfRegistration: boolean;
  /** An account exists but the setup code was never entered: the sign-in page offers the owner a way in. */
  serverUnconfirmed: boolean;
  /** Counts the clicks on "Confirm this server", so Preferences shows that section even when already open. */
  confirmServerAsked: number;
  /**
   * Fox was just opened with no one signed in, so the sign-in page may open by
   * itself. Not after signing out: Clerk would sign the person straight back in.
   */
  openSignInPage: boolean;
  /** The owner, in by `foxschema open` launch link, with no account yet. */
  launch: boolean;
  /** For a launch session: when the account is due. */
  registration: RegistrationDue | null;
  /** Set for an account asked to verify its email. */
  emailVerification: EmailVerification | null;
  /** The "Create your account" dialog a launch session opens from the banner or the profile menu. */
  registerDialogOpen: boolean;
  setRegisterDialogOpen: (open: boolean) => void;

  init: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, news?: boolean) => Promise<void>;
  setup: (email: string, password: string, code?: string, subscribe?: boolean) => Promise<void>;
  /** Enter the setup code while signed in; the problem to show, or null when the server is confirmed. */
  confirmServer: (code: string) => Promise<string | null>;
  /** Set a password with a reset or invite code, and sign in. */
  redeem: (code: string, password: string, subscribe?: boolean) => Promise<boolean>;
  logout: () => Promise<void>;
  completeOnboarding: (prefs: Partial<UserPreferences>) => Promise<void>;
  refreshMe: () => Promise<void>;
  clearError: () => void;
  can: (permission: Permission) => boolean;
  /** Send (again) the email-verification code; the message to show. */
  sendVerification: () => Promise<{ ok: boolean; message: string }>;
  /** Enter the code from the verification email; true when it worked. */
  verifyEmail: (code: string) => Promise<boolean>;
}

function statusFor(user: AuthUser | null): AuthStatus {
  if (!user) return 'anon';
  return user.onboardingCompleted ? 'ready' : 'onboarding';
}

/**
 * The one-time token from a `foxschema open` launch link (`#launch=…`). Read
 * once and removed from the address bar: it works once anyway, and a dead
 * link in history or a shared URL helps nobody.
 */
function takeLaunchToken(): string {
  if (typeof window === 'undefined') return '';
  const match = /^#launch=([^&]+)/.exec(window.location.hash);
  if (!match) return '';
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return decodeURIComponent(match[1]!);
}

/**
 * `?signed_in=1`: the server just signed this browser in on the provider's
 * page. Read once and removed from the address bar.
 */
function takeSignedInMark(): boolean {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.search);
  if (query.get('signed_in') !== '1') return false;
  query.delete('signed_in');
  const rest = query.toString();
  window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash);
  return true;
}

/** After the account is created, long enough for the mail service to have answered. */
const CODE_SENT_CHECK_MS = 5_000;

const SESSION_NOT_KEPT = 'You signed in, but this browser did not keep it. Allow cookies for this site, then try again.';

/**
 * Where the app starts, given the setup state and the session.
 *
 * A launch session goes to the workspace while its grace period lasts, and to
 * "Create your account" once it is over. Otherwise, until an account can sign
 * in, setup.
 */
function startState(setupState: SetupState, session: SessionInfo | null): Partial<AuthState> {
  const signedIn = {
    launch: session?.launch ?? false,
    registration: session?.registration ?? null,
    emailVerification: session?.emailVerification ?? null,
  };
  if (session?.launch) {
    return session.registration?.required
      ? { ...signedIn, setupState, user: session.user, status: 'setup' }
      : { ...signedIn, setupState, user: session.user, status: statusFor(session.user) };
  }
  if (setupState.setupRequired) return { ...signedIn, setupState, user: null, status: 'setup' };
  return { ...signedIn, user: session?.user ?? null, status: statusFor(session?.user ?? null) };
}

/**
 * Point this browser at the workspace the server opened.
 *
 * `/auth/me` falls back to the default workspace when the remembered one is
 * gone (left, archived, deleted, or an id another install on this origin
 * stored), but every other route answers 404 for it. So the stored id follows
 * the server, and the page reloads once, before anything else is asked: the
 * editor hydrated from the old id and must not save into the new one.
 * Returns true when it is reloading.
 */
function followSessionWorkspace(session: SessionInfo | null): boolean {
  if (!session?.workspaceId) return false;
  if (followServerWorkspace(session.workspaceId, session.user?.id) !== 'moved') return false;
  reloadPage();
  return true;
}

/**
 * An account signed in on a page another one used: that one's tabs, query
 * results and typed passwords are still in memory, and the two may share a
 * workspace. Reload before showing anything; the session cookie carries the
 * sign-in across. Returns true when it is reloading.
 */
function reloadForNewUser(user: AuthUser): boolean {
  if (followSignedInUser(user.id) !== 'moved') return false;
  reloadPage();
  return true;
}

// A request mid-session found the workspace gone (removed from it, archived):
// ask the server which one it opens instead, and go there.
let recovering = false;
onWorkspaceUnavailable(() => {
  if (recovering) return;
  recovering = true;
  void apiSession()
    .then((session) => followSessionWorkspace(session))
    .finally(() => {
      recovering = false;
    });
});

const SIGNED_OUT = { launch: false, registration: null, emailVerification: null } as const;

/** Ask, a little later, whether the first verification code went out: the server sends it after answering. */
function checkCodeSent(userId: string): void {
  setTimeout(() => {
    void apiSession().then((session) => {
      if (session?.emailVerification && useAuthStore.getState().user?.id === userId) {
        useAuthStore.setState({ emailVerification: session.emailVerification });
      }
    });
  }, CODE_SENT_CHECK_MS);
}

/** The startup read in flight, so a second `init()` joins it instead of asking again. */
let initRun: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'loading',
  user: null,
  error: null,
  busy: false,
  setupState: null,
  demo: null,
  signInPage: null,
  selfRegistration: false,
  serverUnconfirmed: false,
  confirmServerAsked: 0,
  openSignInPage: false,
  ...SIGNED_OUT,
  registerDialogOpen: false,
  setRegisterDialogOpen: (open) => set({ registerDialogOpen: open }),

  can: (permission) => userCan(get().user, permission),

  // Every install signs in. Until one account can, the first admin is set up,
  // except for the owner arriving by `foxschema open` launch link: they use
  // Fox first and create the account within the grace period.
  //
  // The launch link is redeemed first, since it decides the session. Then both
  // reads at once: they are independent, and in series they were two round
  // trips before the first screen. `apiSession` answers null rather than
  // throwing when no one is signed in, so asking during setup is harmless.
  init: () =>
    (initRun ??= (async () => {
      const launchToken = takeLaunchToken();
      // A dead link (used, expired, another machine) just means the usual page.
      if (launchToken) await apiLaunch(launchToken).catch(() => undefined);
      const [setupState, session] = await Promise.all([apiSetupState(), apiSession()]);
      if (followSessionWorkspace(session)) return;
      const start = startState(setupState, session);
      const signInPage = setupState.signInPage ?? null;
      const notKept = takeSignedInMark() && start.status === 'anon';
      set({
        ...start,
        demo: setupState.demo ?? null,
        signInPage,
        selfRegistration: setupState.selfRegistration === true,
        serverUnconfirmed: setupState.serverUnconfirmed === true,
        // A demo's sign-in page shows the login to use, so it stays on screen.
        openSignInPage: start.status === 'anon' && !!signInPage && !setupState.demo?.on && !notKept,
        ...(notKept ? { error: SESSION_NOT_KEPT } : {}),
      });
    })().finally(() => {
      initRun = null;
    })),

  refreshMe: async () => {
    const session = await apiSession();
    // Someone else signed in from another tab.
    if (session?.user && reloadForNewUser(session.user)) return;
    set({
      user: session?.user ?? null,
      status: statusFor(session?.user ?? null),
      launch: session?.launch ?? false,
      registration: session?.registration ?? null,
      emailVerification: session?.emailVerification ?? null,
    });
  },

  login: async (email, password) => {
    set({ busy: true, error: null });
    try {
      const user = await apiLogin(email, password);
      if (reloadForNewUser(user)) return;
      set({ user, status: statusFor(user), busy: false, ...SIGNED_OUT });
      // Whether this account still has its email to verify.
      // And which workspace it opened: the one this browser remembers may
      // belong to another account or install.
      void apiSession().then((session) => {
        if (!session || followSessionWorkspace(session)) return;
        set({ emailVerification: session.emailVerification });
      });
    } catch (e: unknown) {
      set({
        error: e instanceof Error ? e.message : 'Login failed',
        busy: false,
      });
    }
  },

  register: async (email, password, news = false) => {
    set({ busy: true, error: null });
    try {
      const user = await apiRegister(email, password, news);
      if (reloadForNewUser(user)) return;
      set({ user, status: statusFor(user), busy: false, ...SIGNED_OUT });
      void apiSession().then((session) => {
        if (!session || followSessionWorkspace(session)) return;
        set({ emailVerification: session.emailVerification });
      });
    } catch (e: unknown) {
      set({
        error: e instanceof Error ? e.message : 'Registration failed',
        busy: false,
      });
    }
  },

  setup: async (email, password, code, subscribe = false) => {
    set({ busy: true, error: null });
    try {
      const user = await apiSetup(email, password, code, subscribe);
      if (reloadForNewUser(user)) return;
      // The new account is asked to verify its email; the code is on its way,
      // unless the server has to be confirmed first.
      set({
        user,
        setupState: null,
        status: statusFor(user),
        busy: false,
        launch: false,
        registration: null,
        emailVerification: user.serverUnconfirmed ? null : { verified: false },
        serverUnconfirmed: user.serverUnconfirmed === true,
      });
      if (!user.serverUnconfirmed) checkCodeSent(user.id);
    } catch (e: unknown) {
      set({
        error: e instanceof Error ? e.message : 'Setup failed',
        busy: false,
      });
    }
  },

  confirmServer: async (code) => {
    try {
      const user = await apiConfirmServer(code);
      set({ user, serverUnconfirmed: false, emailVerification: { verified: false } });
      checkCodeSent(user.id);
      return null;
    } catch (e: unknown) {
      return e instanceof Error ? e.message : 'Could not confirm this server';
    }
  },

  redeem: async (code, password, subscribe = false) => {
    set({ busy: true, error: null });
    try {
      const user = await apiRedeemCode(code, password, subscribe);
      if (reloadForNewUser(user)) return true;
      set({ user, status: statusFor(user), busy: false, ...SIGNED_OUT });
      return true;
    } catch (e: unknown) {
      set({ error: e instanceof Error ? e.message : 'Could not set the password', busy: false });
      return false;
    }
  },

  logout: async () => {
    await apiLogout().catch(() => undefined);
    // Asked before leaving the page, so the right one follows at once. A launch
    // session leaves the install with no account: setup, not sign-in.
    const setupState = await apiSetupState().catch(() => null);
    const signInPage = setupState?.signInPage ?? null;
    set({
      user: null,
      error: null,
      ...SIGNED_OUT,
      ...(setupState
        ? {
            demo: setupState.demo ?? null,
            signInPage,
            selfRegistration: setupState.selfRegistration === true,
            serverUnconfirmed: setupState.serverUnconfirmed === true,
          }
        : {}),
      ...(setupState?.setupRequired ? { setupState, status: 'setup' } : { status: 'anon' }),
      openSignInPage: !!signInPage && !setupState?.setupRequired && !setupState?.demo?.on,
    });
  },

  completeOnboarding: async (prefs) => {
    set({ busy: true, error: null });
    try {
      await apiPutPreferences({ ...prefs, onboardingCompleted: true });
      const user = get().user;
      set({
        user: user ? { ...user, onboardingCompleted: true } : user,
        status: 'ready',
        busy: false,
      });
    } catch (e: unknown) {
      set({
        error: e instanceof Error ? e.message : 'Could not save preferences',
        busy: false,
      });
    }
  },

  clearError: () => set({ error: null }),

  sendVerification: async () => {
    try {
      const sent = await apiSendVerification();
      if (sent.verified) {
        set({ emailVerification: { verified: true } });
        return { ok: true, message: 'Your email is already verified.' };
      }
      set({ emailVerification: { verified: false, mail: 'sent' } });
      return { ok: true, message: `Code sent to ${sent.email ?? 'your email'}. It works for 30 minutes.` };
    } catch (e: unknown) {
      return { ok: false, message: e instanceof Error ? e.message : 'Could not send the code.' };
    }
  },

  verifyEmail: async (code) => {
    set({ busy: true, error: null });
    try {
      await apiVerifyEmail(code);
      set({ emailVerification: { verified: true }, busy: false });
      return true;
    } catch (e: unknown) {
      set({ error: e instanceof Error ? e.message : 'Could not verify the email', busy: false });
      return false;
    }
  },
}));
