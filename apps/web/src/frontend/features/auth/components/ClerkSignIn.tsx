/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Sign-in when Clerk's page is this install's sign-in page. Opening Fox goes
 * straight there, and so does signing out: the server asks Clerk for its
 * sign-in page even when Clerk still knows the person. When a sign-in failed,
 * Fox waits for a click instead, or it could fail the same way without end.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { startSso } from '../api/authApi';
import { AuthError } from './AuthError';
import { authLinkCls, authSubmitCls } from './authStyles';

/** On the way to Clerk's page. Replaces this page in history, so Back does not land on it. */
export const ClerkRedirect: React.FC = () => {
  const started = useRef(false);

  useEffect(() => {
    if (!started.current) {
      started.current = true;
      startSso('clerk', { replace: true });
    }
    // Restored by the browser as it was left: go on, rather than spin for ever.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) startSso('clerk', { replace: true });
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  return (
    <div
      role="status"
      data-testid="auth-clerk-opening"
      className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400"
    >
      <Loader2 className="w-5 h-5 animate-spin" aria-label="Opening the sign-in page" />
    </div>
  );
};

export const ClerkSignIn: React.FC<{
  /** Why the person is back here, if there is a reason to show. */
  message: string | null;
  onPassword: () => void;
  onHaveCode: () => void;
}> = ({ message, onPassword, onHaveCode }) => {
  const [opening, setOpening] = useState(false);
  if (opening) return <ClerkRedirect />;
  return (
    <div data-testid="auth-clerk-signin" className="flex flex-col gap-4">
      <AuthError message={message} />
      <button type="button" data-testid="auth-clerk-continue" className={authSubmitCls} onClick={() => setOpening(true)}>
        Sign in
      </button>
      <div className="flex flex-col items-center gap-1 text-xs text-slate-500">
        <button type="button" onClick={onPassword} className={authLinkCls} data-testid="auth-clerk-use-password">
          Use a Fox password instead
        </button>
        <button type="button" onClick={onHaveCode} className={authLinkCls} data-testid="auth-clerk-have-code">
          Have an invite or reset code?
        </button>
      </div>
    </div>
  );
};
