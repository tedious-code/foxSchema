/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The alert email, and sending it through this install's own mail server.
 *
 * Never through the Fox mail service: that one carries sign-in codes only,
 * and object names are the customer's.
 */
import { sendMail as smtpSend } from '@foxschema/db/mail';
import { driftLinkFragment, type DriftChange } from '@foxschema/shared';
import { SignInSettings } from '../../platform/identity/sign-in-settings.service';

export interface AlertMessageInput {
  kind: 'drift' | 'failed';
  alertId: string;
  workspaceId: string;
  monitorName: string;
  /** What was checked, e.g. `Production / public`. */
  watched: string;
  baselineLabel: string;
  changes: DriftChange[];
  error?: string;
}

export interface DriftMailer {
  configured(): Promise<boolean>;
  linkConfigured(): Promise<boolean>;
  /** False when this install has no mail server; a failed send throws. */
  send(to: string[], input: AlertMessageInput): Promise<boolean>;
}

const LISTED = 50;
const MARK = { ADDED: '+', MODIFIED: '~', REMOVED: '-' } as const;
const WORD = { ADDED: 'added', MODIFIED: 'changed', REMOVED: 'removed' } as const;

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function changeLine(c: DriftChange): string {
  const details = c.details.length ? ` (${c.details.slice(0, 5).join('; ')}${c.details.length > 5 ? '; …' : ''})` : '';
  return `${MARK[c.status]} ${c.objectType.toLowerCase()} ${c.name} ${WORD[c.status]}${details}`;
}

export function alertMessage(input: AlertMessageInput, publicUrl: string): { subject: string; text: string; html: string } {
  const link = publicUrl ? `${publicUrl.replace(/\/$/, '')}/${driftLinkFragment(input.workspaceId, input.alertId)}` : '';
  const fresh = input.changes.filter((c) => c.isNew);
  const known = input.changes.filter((c) => !c.isNew);

  const failed = input.kind === 'failed';
  const subject = failed
    ? `Fox cannot check ${input.monitorName}`
    : `Schema drift in ${input.monitorName}: ${plural(fresh.length, 'new change')}`;
  const intro = failed
    ? `Fox could not check ${input.watched} twice in a row, so it does not know whether the schema changed.`
    : `${input.watched} no longer matches its baseline, ${input.baselineLabel}.`;

  const sections: Array<{ title: string; lines: string[] }> = [];
  const list = (title: string, changes: DriftChange[]) => {
    if (changes.length === 0) return;
    const lines = changes.slice(0, LISTED).map(changeLine);
    if (changes.length > LISTED) lines.push(`and ${changes.length - LISTED} more`);
    sections.push({ title, lines });
  };
  if (failed) sections.push({ title: 'What went wrong', lines: [input.error ?? 'Unknown error'] });
  else {
    list('New', fresh);
    list('Reported before, still different', known);
  }

  const action = failed ? 'Open the monitor' : 'See the diff';
  const where = link ? `${action}: ${link}` : 'Open Fox and choose Drift to see it.';
  const footer = failed
    ? 'Fox keeps trying. You will not get this email again until a check has worked.'
    : 'You will not get another email about these changes.';

  const text = [intro, ...sections.flatMap((s) => ['', `${s.title}:`, ...s.lines.map((l) => `  ${l}`)]), '', where, '', footer].join('\n');
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#222;max-width:640px;margin:0 auto;padding:24px">
<p style="font-size:18px;font-weight:700;margin:0 0 16px">Fox</p>
<p>${escapeHtml(intro)}</p>
${sections
  .map(
    (s) =>
      `<p style="font-weight:700;margin:20px 0 6px">${escapeHtml(s.title)}</p><div style="font:13px/1.6 ui-monospace,Menlo,monospace;background:#f4f4f5;padding:12px 16px;border-radius:6px">${s.lines.map(escapeHtml).join('<br>')}</div>`
  )
  .join('\n')}
${
  link
    ? `<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="background:#e8912d;color:#111;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:6px;display:inline-block">${action}</a></p>`
    : `<p>${escapeHtml(where)}</p>`
}
<p style="color:#777;font-size:13px">${escapeHtml(footer)}</p>
</body></html>`;
  return { subject, text, html };
}

export class SmtpDriftMailer implements DriftMailer {
  constructor(private readonly settings = new SignInSettings()) {}

  async configured(): Promise<boolean> {
    return !!(await this.settings.mail());
  }

  async linkConfigured(): Promise<boolean> {
    return !!(await this.settings.publicUrl()).url;
  }

  async send(to: string[], input: AlertMessageInput): Promise<boolean> {
    const mail = await this.settings.mail();
    if (!mail) return false;
    const { url } = await this.settings.publicUrl();
    await smtpSend(mail.smtp, { from: mail.from, to, ...alertMessage(input, url) });
    return true;
  }
}
