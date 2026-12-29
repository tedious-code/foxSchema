/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The pages before the workspace.
 *
 * - Sign up, the first time: until an account can sign in, the install asks
 *   for its administrator account. On an install used before, that claims
 *   the existing local account, so connections and history stay.
 * - Sign in, with email and password or Google / Microsoft / GitHub / Clerk.
 * - Forgot password, and a code from an invite or reset email.
 *
 * There is no open registration: after the first account, people join when
 * an administrator invites them.
 */
import React, { useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { useAuthStore } from '@/platform/authStore';
import { apiAnnounceSetupCode } from '@/shared/api/authApi';
import { Brand } from '@/shared/components/Brand';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { SsoButtons } from './SsoButtons';
import { ClerkRedirect, ClerkSignIn } from './ClerkSignIn';
import { AuthError } from './AuthError';
import { NewPasswordFields, NewsOptIn, newPasswordError, useCapsLock, CapsLockHint } from './NewPasswordFields';
import { ForgotPasswordView, RedeemCodeView } from './PasswordRecovery';
import { authInputCls, authLabelCls, authLinkCls, authSubmitCls } from './authStyles';
import { clearLinkCode, peekLinkCode } from '../lib/linkCode';
import { apiCancelSsoLink, apiLinkSsoAccount, apiPendingSsoLink } from '../api/authApi';

/** Surface an `?sso_error=…` returned by a failed SSO callback. */
function readSsoError(): string | null {
  if (typeof window === 'undefined') return null;
  const err = new URLSearchParams(window.location.search).get('sso_error');
  return err || null;
}

/** `?password=1`: Fox's own sign-in form, when Clerk's page is the usual one. */
function wantsPasswordForm(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('password') === '1';
}

interface PendingSsoLink {
  email: string;
  provider: string;
}

/**
 * `?sso_link=1`: SSO matched an account that has a password. The URL says only
 * that; whose account it is comes from the server, since a URL can carry
 * anyone's words. It stays until the link is done, so a reload keeps the step.
 */
function hasSsoLinkQuery(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('sso_link') === '1';
}

function clearQuery(): void {
  window.history.replaceState(null, '', window.location.pathname + window.location.hash);
}

/**
 * A code from an emailed link: `#reset=…` or `#invite=…`. Read once and then
 * removed from the address bar, so it does not linger in history or get
 * shared along with the URL.
 */
function takeCodeFromLink(): string {
  const found = peekLinkCode();
  if (!found) return '';
  clearLinkCode();
  return found.code;
}

/**
 * The link's code, held until a page that will show it has mounted. React may
 * run a state initializer more than once (StrictMode, or a render it throws
 * away because something in the tree suspended), and the first run has already
 * taken the code off the address bar: reading it again found nothing.
 */
let pendingLinkCode: string | null = null;

function linkCodeOnce(): string {
  pendingLinkCode ??= takeCodeFromLink();
  return pendingLinkCode;
}

type View = 'signin' | 'signup' | 'forgot' | 'code' | 'link';

const TITLES: Record<View | 'setup' | 'due' | 'signedOut', { title: string; subtitle: string }> = {
  setup: {
    title: 'Create your account',
    subtitle: 'The first account on this install is its administrator. Saved connections and history stay as they are.',
  },
  due: {
    title: 'Create your account to keep going',
    subtitle:
      'You have used Fox without an account long enough. Create it now: your connections and history stay as they are.',
  },
  signin: { title: 'Sign in to your workspace', subtitle: 'Welcome back.' },
  signup: { title: 'Create your account', subtitle: 'Sign up with your email and password.' },
  signedOut: { title: 'You are signed out', subtitle: '' },
  forgot: { title: 'Forgot your password?', subtitle: '' },
  code: { title: 'Use your code', subtitle: '' },
  link: {
    title: 'Link your SSO account',
    subtitle: 'Confirm your existing password once to enable SSO sign-in for this account.',
  },
};

export const AuthPage: React.FC = () => {
  const { status, setupState, launch, signInPage, openSignInPage, demo, error } = useAuthStore();
  const settingUp = status === 'setup' && !!setupState;
  const [linkCode, setLinkCode] = useState(linkCodeOnce);
  const [pendingSsoLink, setPendingSsoLink] = useState<PendingSsoLink | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<View>(linkCode ? 'code' : hasSsoLinkQuery() ? 'link' : 'signin');
  const [ssoError, setSsoError] = useState<string | null>(readSsoError);
  const [passwordForm, setPasswordForm] = useState(wantsPasswordForm);
  const loadingLink = view === 'link' && !pendingSsoLink;
  // Drop `?sso_error` from the address bar once shown, so a reload is clean.
  useEffect(() => {
    if (readSsoError()) clearQuery();
  }, []);
  useEffect(() => {
    if (!loadingLink) return;
    let current = true;
    void apiPendingSsoLink().then((pending) => {
      if (!current) return;
      if (pending) {
        setPendingSsoLink(pending);
        return;
      }
      clearQuery();
      setNotice('Your link session expired. Start the sign-in again.');
      setView('signin');
    });
    return () => {
      current = false;
    };
  }, [loadingLink]);
  // Mounted with it: a later visit to this page starts without it.
  useEffect(() => {
    pendingLinkCode = null;
  }, []);

  // A link pasted into a tab where Fox is already open changes only the
  // fragment, which does not reload the page: pick the code up from here too.
  useEffect(() => {
    const onHash = () => {
      const code = takeCodeFromLink();
      if (!code) return;
      useAuthStore.getState().clearError();
      setLinkCode(code);
      setView('code');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const [email, setEmail] = useState('');
  const clearError = useAuthStore((s) => s.clearError);

  const go = (next: View) => {
    clearError();
    setNotice(null);
    setSsoError(null);
    setView(next);
  };

  const onClerk = !settingUp && view === 'signin' && signInPage === 'clerk' && !passwordForm;
  const clerkMessage = error || ssoError || notice;
  if (onClerk && openSignInPage && !clerkMessage) return <ClerkRedirect />;

  const signedOut = onClerk && !openSignInPage && !clerkMessage && !demo?.on;
  const heading = TITLES[settingUp ? (launch ? 'due' : 'setup') : signedOut ? 'signedOut' : view];

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100 p-4">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-8">
          <Brand logoSize={52} textClassName="text-2xl font-bold" subtitle={false} className="mb-2" />
          <h1 className="text-base font-semibold text-slate-200 mt-1">{heading.title}</h1>
          {heading.subtitle && <p className="text-xs text-slate-500 mt-2 text-center max-w-xs">{heading.subtitle}</p>}
        </div>

        <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-6">
          {settingUp ? (
            <FirstAccountForm />
          ) : loadingLink ? (
            <div role="status" className="flex justify-center py-6">
              <Loader2 className="w-5 h-5 animate-spin text-slate-400" aria-label="Loading" />
            </div>
          ) : view === 'link' && pendingSsoLink ? (
            <LinkSsoAccountForm
              email={pendingSsoLink.email}
              provider={pendingSsoLink.provider}
              onForgot={() => {
                void apiCancelSsoLink();
                setEmail(pendingSsoLink.email);
                clearQuery();
                go('forgot');
                setPendingSsoLink(null);
              }}
              onCancel={() => {
                void apiCancelSsoLink();
                clearQuery();
                go('signin');
                setPendingSsoLink(null);
              }}
            />
          ) : view === 'signup' ? (
            <SignUpForm email={email} onEmail={setEmail} onSignIn={() => go('signin')} />
          ) : view === 'forgot' ? (
            <ForgotPasswordView initialEmail={email} onBack={() => go('signin')} onHaveCode={() => go('code')} />
          ) : view === 'code' ? (
            <RedeemCodeView key={linkCode} initialCode={linkCode} onBack={() => go('signin')} />
          ) : onClerk ? (
            <ClerkSignIn
              message={clerkMessage}
              onPassword={() => {
                clearError();
                setSsoError(null);
                setNotice(null);
                setPasswordForm(true);
              }}
              onHaveCode={() => go('code')}
            />
          ) : (
            <SignInForm
              email={email}
              onEmail={setEmail}
              onForgot={() => go('forgot')}
              onHaveCode={() => go('code')}
              onSignUp={() => go('signup')}
              notice={ssoError || notice}
            />
          )}
        </div>
      </div>
    </div>
  );
};

const SignInForm: React.FC<{
  email: string;
  onEmail: (v: string) => void;
  onForgot: () => void;
  onHaveCode: () => void;
  onSignUp: () => void;
  /** Why the person is back here, e.g. a link that ran out or an SSO sign-in that failed. */
  notice: string | null;
}> = ({ email, onEmail, onForgot, onHaveCode, onSignUp, notice }) => {
  const { login, error, busy, selfRegistration } = useAuthStore();
  const [password, setPassword] = useState('');
  const caps = useCapsLock();
  const demo = useAuthStore((s) => s.demo);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void login(email.trim(), password);
  };

  return (
    <form onSubmit={submit} data-testid="auth-login-form" className="flex flex-col gap-4">
      {demo?.on && (
        <div
          data-testid="auth-demo-hint"
          className="rounded-md border border-sky-500/30 bg-sky-950/30 px-3 py-2 text-xs text-sky-100"
        >
          <p className="font-bold">This is a demo of Fox</p>
          {demo.hint && <p className="mt-0.5 whitespace-pre-line text-sky-200/90">{demo.hint}</p>}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor="auth-email" className={authLabelCls}>
          Email
        </label>
        <input data-testid="auth-login-email"
          id="auth-email"
          type="email"
          required
          value={email}
          onChange={(e) => onEmail(e.target.value)}
          placeholder="your@email.com"
          autoComplete="username"
          className={authInputCls}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between">
          <label htmlFor="auth-password" className={authLabelCls}>
            Password
          </label>
          <button type="button" onClick={onForgot} className={authLinkCls} data-testid="auth-forgot-link">
            Forgot password?
          </button>
        </div>
        <PasswordInput
          id="auth-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          {...caps.inputProps}
          placeholder="••••••••"
          autoComplete="current-password"
          className={`w-full ${authInputCls}`}
        />
        <CapsLockHint on={caps.capsLock} />
      </div>

      <AuthError message={error || notice} />

      <button data-testid="auth-login-submit" type="submit" disabled={busy} className={authSubmitCls}>
        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
        Sign in
      </button>

      <SsoButtons />

      <div className="flex flex-col items-center gap-1 pt-1 text-xs text-slate-500">
        <button type="button" onClick={onHaveCode} className={authLinkCls} data-testid="auth-have-code">
          Have an invite or reset code?
        </button>
        {selfRegistration ? (
          <button type="button" onClick={onSignUp} className={authLinkCls} data-testid="auth-signup-link">
            Don&apos;t have an account? Sign up
          </button>
        ) : (
          <span>No account? Ask your administrator to invite you.</span>
        )}
      </div>
    </form>
  );
};

const SignUpForm: React.FC<{
  email: string;
  onEmail: (v: string) => void;
  onSignIn: () => void;
}> = ({ email, onEmail, onSignIn }) => {
  const { register, error, busy } = useAuthStore();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [news, setNews] = useState(false);
  const accountEmail = email.trim();
  const problem = newPasswordError(password, confirm, accountEmail);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setAttempted(true);
    if (problem) return;
    void register(accountEmail, password, news);
  };

  return (
    <form onSubmit={submit} data-testid="auth-signup-form" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="auth-signup-email" className={authLabelCls}>
          Email
        </label>
        <input
          data-testid="auth-signup-email"
          id="auth-signup-email"
          type="email"
          required
          value={email}
          onChange={(e) => onEmail(e.target.value)}
          placeholder="your@email.com"
          autoComplete="username"
          className={authInputCls}
        />
      </div>

      <NewPasswordFields
        email={accountEmail}
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
        showMismatch={attempted}
      />

      <NewsOptIn checked={news} onChange={setNews} />

      <AuthError message={error} />

      <button
        data-testid="auth-signup-submit"
        type="submit"
        disabled={busy || (attempted && !!problem)}
        className={authSubmitCls}
      >
        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
        Create account
      </button>

      <SsoButtons />

      <div className="flex flex-col items-center gap-1 pt-1 text-xs text-slate-500">
        <button type="button" onClick={onSignIn} className={authLinkCls} data-testid="auth-signin-link">
          Already have an account? Sign in
        </button>
      </div>
    </form>
  );
};

/**
 * Sign up, the first time: the install's administrator account. Also what a
 * launch session's "Create your account" opens, in the workspace.
 */
export const FirstAccountForm: React.FC = () => {
  const { setup, setupState, error, busy } = useAuthStore();
  const boundEmail = setupState?.setupEmail ?? null;
  const [email, setEmail] = useState(boundEmail ?? '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [news, setNews] = useState(false);
  const [announcing, setAnnouncing] = useState(false);
  const [announceNote, setAnnounceNote] = useState<string | null>(null);
  const accountEmail = boundEmail ?? email.trim();
  const problem = newPasswordError(password, confirm, accountEmail);

  const announceCode = async () => {
    setAnnouncing(true);
    setAnnounceNote(null);
    try {
      await apiAnnounceSetupCode(false);
      setAnnounceNote('The setup code was printed to the Fox server terminal log.');
    } catch (err: unknown) {
      setAnnounceNote(err instanceof Error ? err.message : 'Could not print the setup code.');
    } finally {
      setAnnouncing(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setAttempted(true);
    if (problem) return;
    void setup(accountEmail, password, setupState?.setupCodeRequired ? code.trim() : undefined, news);
  };

  return (
    <form onSubmit={submit} data-testid="auth-setup-form" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="auth-email" className={authLabelCls}>
          Email
        </label>
        <input data-testid="auth-setup-email"
          id="auth-email"
          type="email"
          required
          readOnly={!!boundEmail}
          value={boundEmail ?? email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="your@email.com"
          autoComplete="username"
          className={`${authInputCls} read-only:text-slate-400`}
        />
      </div>

      <NewPasswordFields
        email={accountEmail}
        password={password}
        confirm={confirm}
        onPassword={setPassword}
        onConfirm={setConfirm}
        showMismatch={attempted}
      />

      {setupState?.setupCodeRequired && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="auth-setup-code" className={authLabelCls}>
              Setup code
            </label>
            <button
              type="button"
              data-testid="auth-setup-code-announce"
              disabled={announcing}
              onClick={() => void announceCode()}
              className={`${authLinkCls} inline-flex items-center gap-1 disabled:opacity-50`}
            >
              <RefreshCw className={`w-3 h-3 ${announcing ? 'animate-spin' : ''}`} />
              Re-print code in server log
            </button>
          </div>
          <input data-testid="auth-setup-code"
            id="auth-setup-code"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="ABCD-EFGH"
            autoComplete="one-time-code"
            spellCheck={false}
            className={`${authInputCls} font-mono uppercase`}
          />
          <div className="rounded-md border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-[11px] text-slate-400 space-y-1">
            <p>
              <strong className="text-slate-300">What is this?</strong> A first-run security code derived from your
              install&apos;s encryption key that verifies you have access to the machine or container running Fox Schema
              before claiming the administrator account.
            </p>
            <p>
              <strong className="text-slate-300">Where to find it:</strong> Look in your Fox server terminal or
              container logs for <code className="text-slate-300">First-run setup: enter code XXXX-XXXX</code> (or paste
              your <code className="text-slate-300">APP_ENCRYPTION_KEY</code> directly).
            </p>
          </div>
          {announceNote && (
            <p data-testid="auth-setup-code-note" className="text-[11px] text-cyan-300">
              {announceNote}
            </p>
          )}
        </div>
      )}

      <NewsOptIn checked={news} onChange={setNews} />

      <AuthError message={error} />

      <button data-testid="auth-setup-submit" type="submit" disabled={busy || (attempted && !!problem)} className={authSubmitCls}>
        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
        Create account
      </button>
    </form>
  );
};

const LinkSsoAccountForm: React.FC<{
  email: string;
  provider: string;
  onForgot: () => void;
  onCancel: () => void;
}> = ({ email, provider, onForgot, onCancel }) => {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caps = useCapsLock();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiLinkSsoAccount(password);
      clearQuery();
      await useAuthStore.getState().init();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not link account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} data-testid="auth-sso-link-form" className="flex flex-col gap-4">
      <div
        id="auth-sso-link-desc"
        className="rounded-md border border-cyan-500/30 bg-cyan-950/20 px-3 py-2.5 text-xs text-cyan-100 leading-relaxed"
      >
        An account for <strong className="font-semibold">{email}</strong> already uses a password. Enter it once to
        confirm it&apos;s yours and link <strong className="font-semibold">{provider}</strong> — after this, you can
        sign in with either <strong className="font-semibold">{provider}</strong> or your password.
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between">
          <label htmlFor="auth-link-password" className={authLabelCls}>
            Existing password
          </label>
          <button type="button" onClick={onForgot} className={authLinkCls} data-testid="auth-sso-link-forgot">
            Forgot password?
          </button>
        </div>
        <PasswordInput
          id="auth-link-password"
          data-testid="auth-sso-link-password"
          aria-describedby="auth-sso-link-desc"
          required
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          {...caps.inputProps}
          placeholder="••••••••"
          autoComplete="current-password"
          className={`w-full ${authInputCls}`}
        />
        <CapsLockHint on={caps.capsLock} />
      </div>
      <AuthError message={error} />
      <button data-testid="auth-sso-link-submit" type="submit" disabled={busy} className={authSubmitCls}>
        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
        Link {provider} &amp; sign in
      </button>
      <button type="button" onClick={onCancel} className={authLinkCls} data-testid="auth-sso-link-cancel">
        Cancel and return to sign in
      </button>
    </form>
  );
};
