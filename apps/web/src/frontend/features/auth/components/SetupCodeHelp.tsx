/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Where the setup code comes from: read it in the server log, paste the
 * encryption key instead, or work the code out from that key.
 */
import React, { useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { SETUP_CODE_COMMAND } from '@foxschema/shared';
import { apiAnnounceSetupCode } from '@/shared/api/authApi';
import { writeClipboard } from '@/shared/utils/clipboard';
import { authLinkCls } from './authStyles';

/** `foxschema` is the container name the deployment guide uses. */
const DOCKER_LOG_COMMAND = `docker logs foxschema 2>&1 | grep 'enter code'`;

/** Reads the key without echoing it or putting it in the shell history (bash and zsh). */
const READ_KEY_COMMAND = 'read -rs APP_ENCRYPTION_KEY';

const codeCls = 'font-mono text-slate-200 break-words';

/** A command to run in a terminal, with a copy button. */
const CommandLine: React.FC<{ command: string; testId: string }> = ({ command, testId }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative rounded-md border border-slate-800 bg-slate-950/60 p-2 pr-9">
      <code data-testid={testId} className="block break-all font-mono text-[11px] text-slate-200">
        {command}
      </code>
      <button
        type="button"
        data-testid={`${testId}-copy`}
        aria-label={copied ? 'Command copied' : 'Copy the command'}
        onClick={() => void writeClipboard(command).then(setCopied)}
        className="absolute right-1.5 top-1.5 rounded p-1 text-slate-400 hover:text-slate-100 accent-focus focus:outline-none"
      >
        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
};

export const SetupCodeHelp: React.FC = () => {
  const [announcing, setAnnouncing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const announce = async () => {
    setAnnouncing(true);
    setNote(null);
    try {
      await apiAnnounceSetupCode(false);
      setNote('Printed. Look at the last lines of the server log.');
    } catch (err: unknown) {
      setNote(err instanceof Error ? err.message : 'Could not print the setup code.');
    } finally {
      setAnnouncing(false);
    }
  };

  return (
    <div className="space-y-3 text-xs text-slate-400" data-testid="setup-code-help">
      <p>
        The setup code has 8 characters, only <b className="text-slate-300">0-9 and A-F</b>, like{' '}
        <code className={codeCls}>1A2B-3C4D</code>. Get it in one of three ways:
      </p>
      <ol className="list-decimal space-y-3 pl-4">
        <li className="space-y-1">
          <p className="font-semibold text-slate-300">Read it in the server log</p>
          <p>
            Find the line <code className={codeCls}>First-run setup: enter code XXXX-XXXX</code>. On a hosting service,
            open the app&apos;s runtime logs. With Docker, run this with your container&apos;s name:
          </p>
          <CommandLine command={DOCKER_LOG_COMMAND} testId="setup-code-docker-command" />
          <button
            type="button"
            data-testid="auth-setup-code-announce"
            disabled={announcing}
            onClick={() => void announce()}
            className={`${authLinkCls} inline-flex items-center gap-1 disabled:opacity-50`}
          >
            <RefreshCw className={`w-3 h-3 ${announcing ? 'animate-spin' : ''}`} />
            Print it in the log again
          </button>
          {note && (
            <p role="status" data-testid="auth-setup-code-note" className="text-cyan-300">
              {note}
            </p>
          )}
        </li>
        <li className="space-y-1">
          <p className="font-semibold text-slate-300">Paste your encryption key instead</p>
          <p>
            The whole <code className={codeCls}>APP_ENCRYPTION_KEY</code> you gave the server works in the same box. A
            Docker container that made its own key keeps it in{' '}
            <code className={codeCls}>/data/.app_encryption_key</code>.
          </p>
        </li>
        <li className="space-y-1">
          <p className="font-semibold text-slate-300">Work it out from the key</p>
          <p>
            In a terminal, run this, paste the key and press Enter. It shows nothing, and stays out of your history:
          </p>
          <CommandLine command={READ_KEY_COMMAND} testId="setup-code-key-command" />
          <p>Then run this. It prints the setup code:</p>
          <CommandLine command={SETUP_CODE_COMMAND} testId="setup-code-command" />
        </li>
      </ol>
    </div>
  );
};
