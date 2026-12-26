/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Input validation for the drift routes.
 */
import {
  DRIFT_FREQUENCIES,
  DRIFT_MAX_RECIPIENTS,
  driftFrequencyHasTime,
  type DriftBaselineInput,
  type DriftFrequency,
  type DriftMonitorInput,
  type DriftSchedule,
} from '@foxschema/shared';
import { ServiceError } from '../../platform/contracts/actor';
import { scheduleProblem } from './drift-schedule';

const invalid = (message: string): ServiceError => new ServiceError('invalid_input', message);

/** Trimmed, on one line: names end up in an email subject. */
function text(value: unknown, max = 200): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function parseBaseline(value: unknown): DriftBaselineInput {
  const raw = record(value);
  if (raw.kind === 'now') return { kind: 'now' };
  if (raw.kind === 'snapshot') {
    const databaseId = text(raw.databaseId);
    const versionId = text(raw.versionId);
    if (!databaseId || !versionId) throw invalid('Choose the snapshot to compare with.');
    return { kind: 'snapshot', databaseId, versionId };
  }
  if (raw.kind === 'connection') {
    const connectionId = text(raw.connectionId);
    if (!connectionId) throw invalid('Choose the connection to compare with.');
    const schema = text(raw.schema);
    return { kind: 'connection', connectionId, ...(schema ? { schema } : {}) };
  }
  throw invalid('Choose a baseline: the schema as it is now, a snapshot, or another connection.');
}

function parseSchedule(value: unknown): DriftSchedule {
  const raw = record(value);
  if (!(DRIFT_FREQUENCIES as readonly unknown[]).includes(raw.every)) throw invalid('Choose how often to check.');
  const every = raw.every as DriftFrequency;
  const schedule: DriftSchedule = {
    every,
    timezone: text(raw.timezone) || 'UTC',
    ...(driftFrequencyHasTime(every) ? { time: text(raw.time) } : {}),
    ...(every === 'weekly' ? { weekday: raw.weekday as number } : {}),
  };
  const problem = scheduleProblem(schedule);
  if (problem) throw invalid(problem);
  return schedule;
}

// One mailbox, nothing a header or an SMTP command could be built from.
const EMAIL = /^[^\s@<>,;:"()[\]\\]{1,64}@[^\s@<>,;:"()[\]\\]{1,190}$/;

function parseRecipients(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid('recipients must be a list of email addresses.');
  const seen = new Map<string, string>();
  for (const item of value) {
    const address = typeof item === 'string' ? item.trim() : '';
    if (!address) continue;
    if (!EMAIL.test(address)) throw invalid(`"${text(address, 80)}" is not an email address.`);
    seen.set(address.toLowerCase(), address);
  }
  if (seen.size > DRIFT_MAX_RECIPIENTS) throw invalid(`An alert can go to at most ${DRIFT_MAX_RECIPIENTS} addresses.`);
  return [...seen.values()];
}

export function parseMonitorInput(body: unknown): DriftMonitorInput {
  const raw = record(body);
  const name = text(raw.name, 120);
  if (!name) throw invalid('Give the monitor a name.');
  const connectionId = text(raw.connectionId);
  if (!connectionId) throw invalid('Choose the connection to watch.');
  const schema = text(raw.schema);
  return {
    name,
    connectionId,
    ...(schema ? { schema } : {}),
    baseline: parseBaseline(raw.baseline),
    schedule: parseSchedule(raw.schedule),
    recipients: parseRecipients(raw.recipients),
    enabled: raw.enabled !== false,
  };
}
