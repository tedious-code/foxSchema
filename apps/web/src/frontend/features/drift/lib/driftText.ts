/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * How a monitor reads on screen: its status, its schedule, its times.
 */
import type { DriftAlertSummary, DriftFrequency, DriftMonitor, DriftSchedule } from '@foxschema/shared';

export const FREQUENCY_LABEL: Record<DriftFrequency, string> = {
  '15min': 'Every 15 minutes',
  hourly: 'Every hour',
  '6hours': 'Every 6 hours',
  daily: 'Every day',
  weekdays: 'Monday to Friday',
  weekly: 'Every week',
};
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function scheduleText(s: DriftSchedule): string {
  if (!s.time) return FREQUENCY_LABEL[s.every];
  const day = s.every === 'weekly' ? `Every ${WEEKDAYS[s.weekday ?? 1]}` : FREQUENCY_LABEL[s.every];
  return `${day} at ${s.time} (${s.timezone})`;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface StatusView {
  label: string;
  tone: 'ok' | 'drift' | 'failed' | 'idle';
}

export function statusView(m: DriftMonitor): StatusView {
  switch (m.status) {
    case 'failed':
      return { label: 'Check failed', tone: 'failed' };
    case 'drift':
      return { label: `Drift: ${plural(m.openChanges, 'change')}`, tone: 'drift' };
    case 'ok':
      return { label: 'No drift', tone: 'ok' };
    case 'waiting':
      return { label: 'Not checked yet', tone: 'idle' };
  }
}

export function when(iso: string | undefined): string {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
}

export function alertTitle(a: DriftAlertSummary): string {
  return a.kind === 'failed' ? 'Checks keep failing' : `${plural(a.newCount, 'new change')}, ${a.changeCount} in total`;
}

/** What became of the email, or null when there was none to send. */
export function deliveryText(a: DriftAlertSummary): { text: string; problem: boolean } | null {
  switch (a.delivery) {
    case 'none':
      return null;
    case 'sent':
      return { text: 'Email sent', problem: false };
    case 'pending':
      return { text: 'Email not sent yet', problem: true };
    case 'not_configured':
      return { text: 'Email not sent: this Fox has no mail server', problem: true };
    case 'failed':
      return { text: `Email not sent: ${a.deliveryError ?? 'unknown error'}`, problem: true };
  }
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
