/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Feedback as an email to the Fox team.
 *
 * Fox sends it: the browser asks this install's server, which hands it to the
 * Fox mail service. When that cannot be done (offline, turned off, a demo's
 * shared login), the reader's own mail app opens with the same message.
 */
import { api } from '@/shared/api/client';
import { diagnosticsLines, FEEDBACK_KINDS, shortenToFit, type FeedbackDraft } from './feedbackIssue';

/** Shown to the reader and used by their mail app; Fox's own sending has its recipient set at the service. */
export const FEEDBACK_EMAIL = 'contact@foxschema.com';

/** Longer than this, some mail apps on Windows drop the end of a link or refuse it. */
export const MAX_MAILTO_URL = 1900;

const SHORTENED = '\n\n(Shortened to fit: paste the rest here.)';

const detailsText = (draft: FeedbackDraft) => (draft.diagnostics ? diagnosticsLines(draft.diagnostics).join('\n') : '');

/** Emails the report. Rejects with the reason, in words for the reader, when it was not sent. */
export async function sendFeedback(draft: FeedbackDraft, replyTo: string): Promise<void> {
  await api.post('/feedback', {
    kind: draft.kind,
    title: draft.title.trim(),
    description: draft.description.trim(),
    details: detailsText(draft),
    replyTo: replyTo.trim(),
  });
}

/** The running version, for the app details; null when the server does not say. */
export async function foxVersion(): Promise<string | null> {
  try {
    return (await api.get<{ version?: string }>('/health')).version ?? null;
  } catch {
    return null;
  }
}

/** The same message as a link for the reader's own mail app. */
export function buildFeedbackMailto(draft: FeedbackDraft): { url: string; shortened: boolean } {
  const subject = `[${FEEDBACK_KINDS[draft.kind].titlePrefix}] ${draft.title.trim()}`;
  const link = (description: string) => {
    const body = [description, detailsText(draft)].filter(Boolean).join('\n\n');
    // Half an emoji, left by shortening, cannot be encoded.
    const encode = (text: string) => encodeURIComponent(text.replace(/\p{Surrogate}/gu, ''));
    // Not URLSearchParams: mail apps show its "+" for a space.
    return `mailto:${FEEDBACK_EMAIL}?subject=${encode(subject)}&body=${encode(body.replace(/\n/g, '\r\n'))}`;
  };
  const description = draft.description.trim();
  const url = link(description);
  if (url.length <= MAX_MAILTO_URL) return { url, shortened: false };
  return { url: link(shortenToFit(description, SHORTENED, (text) => link(text).length <= MAX_MAILTO_URL)), shortened: true };
}
