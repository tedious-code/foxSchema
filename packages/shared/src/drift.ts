/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Schema drift alerts: the wire shapes /api/drift and its screen share.
 */
import type { TableDiff } from '@foxschema/sql';

/** How often a monitor checks. Fixed steps, so nobody can schedule a full schema read every minute. */
export const DRIFT_FREQUENCIES = ['15min', 'hourly', '6hours', 'daily', 'weekdays', 'weekly'] as const;
export type DriftFrequency = (typeof DRIFT_FREQUENCIES)[number];

export interface DriftSchedule {
  every: DriftFrequency;
  /** `HH:MM`, 24-hour, for daily, weekdays and weekly. */
  time?: string;
  /** 0 is Sunday, for weekly. */
  weekday?: number;
  /** IANA name, e.g. `America/Edmonton`. */
  timezone: string;
}

/** Whether a frequency runs at a time of day the person picks. */
export function driftFrequencyHasTime(every: DriftFrequency): boolean {
  return every === 'daily' || every === 'weekdays' || every === 'weekly';
}

export const DRIFT_MAX_RECIPIENTS = 10;

export type DriftBaseline =
  | { kind: 'snapshot'; databaseId: string; versionId: string }
  | { kind: 'connection'; connectionId: string; schema?: string };

/** `now` takes a snapshot of the monitored schema while saving, and uses it. */
export type DriftBaselineInput = DriftBaseline | { kind: 'now' };

export interface DriftMonitorInput {
  name: string;
  connectionId: string;
  /** Defaults to the saved connection's own schema. */
  schema?: string;
  baseline: DriftBaselineInput;
  schedule: DriftSchedule;
  /** Email addresses. Empty: alerts show in Fox only. */
  recipients: string[];
  enabled: boolean;
}

/**
 * `waiting`: never checked. `failed`: the last check could not finish, so
 * nobody knows whether the schema drifted; never shown as `ok`.
 */
export type DriftStatus = 'waiting' | 'ok' | 'drift' | 'failed';

/**
 * How an alert reached people. `none`: nobody is named. `not_configured`:
 * people are named but this install has no mail server. Everything but `sent`
 * and `none` is tried again at the next check while the alert still stands.
 */
export type DriftDelivery = 'pending' | 'sent' | 'failed' | 'not_configured' | 'none';

export interface DriftChange {
  status: 'ADDED' | 'MODIFIED' | 'REMOVED';
  objectType: string;
  name: string;
  /** What changed inside it, e.g. `column total: numeric(10,2) → numeric(12,2)`. */
  details: string[];
  /** False when an earlier alert already reported exactly this change. */
  isNew: boolean;
}

export interface DriftAlertSummary {
  id: string;
  monitorId: string;
  /** `drift`: the schema changed. `failed`: checks keep failing. */
  kind: 'drift' | 'failed';
  createdAt: string;
  changeCount: number;
  newCount: number;
  error?: string;
  delivery: DriftDelivery;
  deliveryError?: string;
}

export interface DriftAlertDetail extends DriftAlertSummary {
  monitorName: string;
  changes: DriftChange[];
  /** The changed objects as they were when Fox looked: source is live, target is the baseline. */
  tables: TableDiff[];
  liveDialect: string;
  baselineDialect: string;
  baselineLabel: string;
}

export interface DriftMonitor {
  id: string;
  name: string;
  connectionId: string;
  /** Absent when the saved connection was deleted. */
  connectionName?: string;
  schema?: string;
  baseline: DriftBaseline;
  baselineLabel: string;
  schedule: DriftSchedule;
  recipients: string[];
  enabled: boolean;
  status: DriftStatus;
  checking: boolean;
  /** Changes standing at the last check that finished; kept while checks fail. */
  openChanges: number;
  lastCheckedAt?: string;
  /** The last check that finished, whatever it found. */
  lastSuccessAt?: string;
  lastError?: string;
  nextRunAt?: string;
  lastAlert?: DriftAlertSummary;
}

export interface DriftOverview {
  monitors: DriftMonitor[];
  /** Whether this install can send email at all. */
  mailConfigured: boolean;
  /** Whether alert emails can carry a link (the public URL is set). */
  linkConfigured: boolean;
}

/** The fragment an alert email links to: `#drift=<workspace>.<alert>`. */
export function driftLinkFragment(workspaceId: string, alertId: string): string {
  return `#drift=${encodeURIComponent(workspaceId)}.${encodeURIComponent(alertId)}`;
}
