/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Handing a report to the Fox mail service, which emails it to the team.
 *
 * The recipient is fixed at the service, never named here: an install holds no
 * mail password for it, and a request that could choose the recipient would
 * make every install a way to mail strangers.
 */
import { mailServiceHeaders, verifyMailServiceUrl } from '../../platform/identity/auth-mail';
import { ServiceError } from '../../platform/contracts/actor';

export const DEFAULT_FEEDBACK_URL = 'https://foxschema.com/wp-json/foxschema/v1/feedback';
const TIMEOUT_MS = 10_000;

export const FEEDBACK_KINDS = ['bug', 'idea', 'question'] as const;
/** What the service accepts too (packaging/wordpress/foxschema-mail.php). */
export const FEEDBACK_LIMITS = { title: 200, description: 10_000, details: 1_000, replyTo: 254 } as const;

export interface FeedbackReport {
  kind: (typeof FEEDBACK_KINDS)[number];
  title: string;
  description: string;
  /** The app details the person saw and left ticked; '' when they did not. */
  details: string;
  /** Where the team may answer; '' when the person gave none. */
  replyTo: string;
}

/**
 * Where reports go; null when this install sends none. `FOX_VERIFY_MAIL_URL=off`
 * already said that nothing goes to foxschema.com.
 */
export function feedbackUrl(): string | null {
  const raw = (process.env.FOX_FEEDBACK_URL ?? '').trim();
  if (raw.toLowerCase() === 'off') return null;
  if (raw) return raw;
  return verifyMailServiceUrl() ? DEFAULT_FEEDBACK_URL : null;
}

/** Strip ASCII control chars (`[\u0000-\u001f\u007f]`); multiline fields keep tab/LF/CR. */
function stripControlChars(value: string, keepNewlines: boolean): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x7f || (code < 0x20 && !(keepNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)))) {
      continue;
    }
    out += value[i];
  }
  return out;
}

/** The report in a request body, or the reason it is not one. */
export function readReport(body: unknown): FeedbackReport {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const text = (key: keyof typeof FEEDBACK_LIMITS, keepNewlines = false): string => {
    const value = b[key] ?? '';
    if (typeof value !== 'string') throw new ServiceError('invalid_input', `${key} must be text.`);
    const cleaned = stripControlChars(value, keepNewlines).trim();
    if (cleaned.length > FEEDBACK_LIMITS[key]) {
      throw new ServiceError('invalid_input', `Keep the ${key} under ${FEEDBACK_LIMITS[key].toLocaleString('en-US')} characters.`);
    }
    return cleaned;
  };
  const kind = FEEDBACK_KINDS.find((k) => k === b.kind);
  if (!kind) throw new ServiceError('invalid_input', 'kind is bug, idea or question.');
  // One line: it becomes the email's subject. Collapse whitespace before stripping remaining control chars.
  const title = stripControlChars(text('title', true).replace(/\s+/g, ' '), false).trim();
  const description = text('description', true);
  if (!title || !description) throw new ServiceError('invalid_input', 'A report needs a title and a description.');
  const replyTo = text('replyTo', false);
  if (replyTo && !/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(replyTo)) {
    throw new ServiceError('invalid_input', 'The reply address is not an email address.');
  }
  return { kind, title, description, details: text('details', true), replyTo };
}

export async function sendReport(report: FeedbackReport): Promise<void> {
  const url = feedbackUrl();
  if (!url) throw new ServiceError('unavailable', 'This install does not send reports.');
  let status: number;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: mailServiceHeaders(),
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
  } catch {
    throw new ServiceError('unavailable', 'Fox could not reach foxschema.com to send the report.');
  }
  if (status === 429) throw new ServiceError('unavailable', 'Too many reports were sent just now. Try again later.');
  if (status < 200 || status > 299) throw new ServiceError('unavailable', `The Fox mail service could not send the report (${status}).`);
}
