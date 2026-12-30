/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Preferences → Security → Confirm this server. The first account was created
 * from another machine, so Fox keeps it limited until whoever holds it shows
 * they run the server.
 */
import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from '@/platform/authStore';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { AuthError } from './AuthError';
import { SetupCodeHelp } from './SetupCodeHelp';
import { authInputCls, authLabelCls, authSubmitCls } from './authStyles';

export const ConfirmServer: React.FC = () => {
  const confirmServer = useAuthStore((s) => s.confirmServer);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(await confirmServer(code.trim()));
    setBusy(false);
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      data-testid="confirm-server"
      className="space-y-4 rounded-lg border border-amber-500/30 bg-slate-950/40 px-3 py-3 text-xs"
    >
      <p className="text-slate-300">
        Enter the setup code to show that you run this server. Until then you can look around, but you cannot save
        connections, add people or change settings.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
          <label htmlFor="confirm-server-code" className={authLabelCls}>
            Setup code
          </label>
          <PasswordInput
            id="confirm-server-code"
            data-testid="confirm-server-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={`w-full ${authInputCls} font-mono`}
          />
        </div>
        <button
          type="submit"
          data-testid="confirm-server-submit"
          disabled={busy || !code.trim()}
          className={`${authSubmitCls} px-4 !py-2`}
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          Confirm this server
        </button>
      </div>
      <AuthError message={error} />
      <SetupCodeHelp />
    </form>
  );
};
