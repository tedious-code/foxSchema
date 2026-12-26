/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Send feedback: a bug, an idea or a question, emailed to the Fox team.
 *
 * Fox sends the email; the reader's own mail app is the way out when it cannot
 * (see `feedbackEmail.ts`), and a public GitHub issue is the other choice (see
 * `feedbackIssue.ts`). The dialog shows every app detail it would add, lets
 * the reader leave them out, and warns about a line that looks like it carries
 * a password before anything leaves.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bug, ExternalLink, Mail, Send, X } from 'lucide-react';
import { useSyncStore } from '@/features/compare';
import { useAuthStore } from '@/platform/authStore';
import { useUiStore } from '@/platform/uiStore';
import { sectionLabelCls } from '@/shared/components/surfaces';
import {
  buildFeedbackIssue,
  diagnosticsLines,
  feedbackSecretLines,
  FEEDBACK_KINDS,
  FEEDBACK_REPO,
  type FeedbackDiagnostics,
  type FeedbackDraft,
  type FeedbackKind,
} from '../lib/feedbackIssue';
import { buildFeedbackMailto, FEEDBACK_EMAIL, foxVersion, sendFeedback } from '../lib/feedbackEmail';

const inputCls =
  'w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100 placeholder:text-slate-600 accent-focus focus:outline-none';

/** What to say once it has gone, by the way it went. */
const DONE: Record<string, string | undefined> = {
  sent: 'Sent to the Fox team. Thank you!',
  'mail-app': 'Your email app opens with the report. Send it from there.',
  github: 'Opened on GitHub in a new tab. Submit it there; you can close this.',
};

export const FeedbackDialog: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const connections = useSyncStore((s) => s.connections);
  const activeView = useUiStore((s) => s.activeView);
  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [includeDetails, setIncludeDetails] = useState(true);
  const accountEmail = useAuthStore((s) => s.user?.email ?? '');
  /** A demo's shared login may not send mail through Fox; the server refuses it too. */
  const foxSends = useAuthStore((s) => s.can('app.write'));
  const [replyTo, setReplyTo] = useState(foxSends ? accountEmail : '');
  const [version, setVersion] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'mail-app' | 'github'>('idle');
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void foxVersion().then((v) => {
      if (alive) setVersion(v);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const diagnostics: FeedbackDiagnostics = useMemo(
    () => ({
      version,
      browser: typeof navigator === 'undefined' ? '' : navigator.userAgent,
      workspace: String(activeView ?? ''),
      engines: [...new Set(connections.map((c) => c.dialect).filter(Boolean))].sort(),
    }),
    [version, activeView, connections]
  );
  const secretLines = useMemo(() => feedbackSecretLines(description), [description]);
  const draft: FeedbackDraft = useMemo(
    () => ({ kind, title, description, diagnostics: includeDetails ? diagnostics : null }),
    [kind, title, description, includeDetails, diagnostics]
  );
  const issue = useMemo(() => buildFeedbackIssue(draft), [draft]);
  const mail = useMemo(() => buildFeedbackMailto(draft), [draft]);

  if (!open) return null;

  const missing = !title.trim() ? 'Give it a title.' : !description.trim() ? 'Say what happened or what you would like.' : null;

  const openOnGitHub = () => {
    if (missing) return;
    window.open(issue.url, '_blank', 'noopener,noreferrer');
    setStatus('github');
  };

  const send = async () => {
    if (missing || status === 'sending') return;
    setStatus('sending');
    setSendError(null);
    try {
      await sendFeedback(draft, replyTo);
      setStatus('sent');
      // Sent: a second click must not send it twice, and the next report starts empty.
      setTitle('');
      setDescription('');
    } catch (error: unknown) {
      setStatus('idle');
      setSendError(error instanceof Error ? error.message : 'The report could not be sent.');
    }
  };

  const mailAppLink = (
    <a
      data-testid="feedback-mail-app"
      href={missing ? undefined : mail.url}
      aria-disabled={!!missing}
      onClick={() => setStatus('mail-app')}
      className={`inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[12px] font-bold text-sky-100 ${
        missing ? 'pointer-events-none opacity-40' : ''
      }`}
    >
      <Mail className="w-3.5 h-3.5" /> Open in your email app
    </a>
  );

  return createPortal(
    <div
      data-testid="feedback-dialog"
      className="fixed inset-0 z-[320] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-dialog-title"
        className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-800 shrink-0">
          <Bug className="w-4 h-4 text-sky-300" />
          <h2 id="feedback-dialog-title" className="text-sm font-bold text-slate-100 flex-1">
            Report a bug or send feedback
          </h2>
          <button data-testid="feedback-close" type="button" aria-label="Close" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col gap-3 overflow-y-auto px-4 py-3">
          <p className="text-[11px] text-slate-400">
            This goes by email to the Fox team at {FEEDBACK_EMAIL}. Leave out passwords, hostnames and data. If you would
            rather discuss it in public, post it on GitHub ({FEEDBACK_REPO}) with your own account.
          </p>

          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Kind of feedback" data-testid="feedback-kind">
            {(Object.keys(FEEDBACK_KINDS) as FeedbackKind[]).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                data-testid={`feedback-kind-${k}`}
                onClick={() => setKind(k)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                  kind === k ? 'border-sky-500/50 bg-sky-500/15 text-sky-100' : 'border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {FEEDBACK_KINDS[k].label}
              </button>
            ))}
          </div>

          <label className="flex flex-col gap-1">
            <span className={sectionLabelCls}>Title</span>
            <input
              data-testid="feedback-title"
              className={inputCls}
              value={title}
              maxLength={200}
              placeholder="One line"
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className={sectionLabelCls}>Details</span>
            <textarea
              data-testid="feedback-description"
              className={`${inputCls} min-h-[8rem] font-mono text-[12px]`}
              value={description}
              placeholder={FEEDBACK_KINDS[kind].placeholder}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          {foxSends && (
            <label className="flex flex-col gap-1">
              <span className={sectionLabelCls}>Your email, so we can answer (optional)</span>
              <input
                data-testid="feedback-reply-to"
                type="email"
                className={inputCls}
                value={replyTo}
                maxLength={254}
                placeholder="you@example.com"
                onChange={(e) => setReplyTo(e.target.value)}
              />
            </label>
          )}

          {secretLines.length > 0 && (
            <p className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200" data-testid="feedback-secret-warning">
              Line{secretLines.length === 1 ? '' : 's'} {secretLines.join(', ')} look{secretLines.length === 1 ? 's' : ''} like{' '}
              {secretLines.length === 1 ? 'it carries' : 'they carry'} a password. Remove it before sending.
            </p>
          )}

          <div className="rounded-md border border-slate-800 bg-slate-950/50 px-2.5 py-2">
            <label className="flex items-center gap-2 text-[12px] text-slate-300">
              <input
                type="checkbox"
                data-testid="feedback-include-details"
                checked={includeDetails}
                onChange={(e) => setIncludeDetails(e.target.checked)}
              />
              Include app details
            </label>
            <ul className="mt-1.5 ml-6 list-none text-[11px] font-mono text-slate-500" data-testid="feedback-details">
              {diagnosticsLines(diagnostics).map((line) => (
                <li key={line} className={includeDetails ? '' : 'line-through opacity-60'}>
                  {line.replace(/^- /, '')}
                </li>
              ))}
            </ul>
          </div>

          {issue.truncated && (
            <p className="text-[11px] text-amber-200" data-testid="feedback-truncated">
              The details are too long for a link: GitHub opens with the start of them, and you paste the rest there.
            </p>
          )}
          {sendError && (
            <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200" data-testid="feedback-send-error">
              <p className="mb-2">
                {sendError} Nothing you wrote is lost: send it from your own email app instead.
                {mail.shortened && ' It opens with the start of the details; paste the rest there.'}
              </p>
              {mailAppLink}
            </div>
          )}
          {DONE[status] && (
            <p role="status" className="text-[11px] text-emerald-200" data-testid="feedback-sent">
              {DONE[status]}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-4 py-3 shrink-0">
          {missing && status !== 'sent' && <span className="mr-auto text-[11px] text-slate-500">{missing}</span>}
          <button type="button" data-testid="feedback-cancel" onClick={onClose} className="rounded-md border border-slate-600 px-3 py-1.5 text-[12px] text-slate-300">
            {status === 'sent' ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            data-testid="feedback-open-github"
            disabled={!!missing}
            onClick={openOnGitHub}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-600 px-3 py-1.5 text-[12px] text-slate-300 disabled:opacity-40"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Post on GitHub
          </button>
          {foxSends ? (
            <button
              type="button"
              data-testid="feedback-send"
              disabled={!!missing || status === 'sending'}
              onClick={() => void send()}
              className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[12px] font-bold text-sky-100 disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" /> {status === 'sending' ? 'Sending…' : 'Send'}
            </button>
          ) : (
            mailAppLink
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default FeedbackDialog;
