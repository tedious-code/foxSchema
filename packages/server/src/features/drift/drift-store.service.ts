/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Persistence for monitors and their alerts.
 *
 * Everything a person asks for takes a WorkspaceScope. The scheduler acts for
 * no one, so its two reads (`due`, and the claim) work across workspaces and
 * hand back rows that carry their own.
 */
import { randomUUID } from 'node:crypto';
import type { TableDiff } from '@foxschema/sql';
import type {
  DriftAlertSummary,
  DriftBaseline,
  DriftChange,
  DriftDelivery,
  DriftSchedule,
  DriftStatus,
} from '@foxschema/shared';
import { getStore } from '../../database/store';
import type { MetadataStore, SqlParam } from '../../database/stores/types';
import type { WorkspaceScope } from '../../platform/http/scope';

/** Alerts kept per monitor; older ones are deleted. */
const KEPT_ALERTS = 50;
/** A claim older than this belongs to a process that died. Longer than any check may take. */
export const CLAIM_STALE_MS = 15 * 60_000;

/** Change key to content hash: what alerts have already reported. */
export type KnownChanges = Record<string, string>;

export interface MonitorRecord {
  id: string;
  workspaceId: string;
  createdBy: string;
  name: string;
  connectionId: string;
  schema?: string;
  baseline: DriftBaseline;
  baselineLabel: string;
  schedule: DriftSchedule;
  recipients: string[];
  enabled: boolean;
  revision: number;
  status: DriftStatus;
  known: KnownChanges;
  lastError?: string;
  consecutiveFailures: number;
  lastCheckedAt?: string;
  lastSuccessAt?: string;
  nextRunAt?: string;
  claimedAt?: string;
}

/** What a person chooses; the rest is what checks find out. */
export type MonitorConfig = Pick<
  MonitorRecord,
  'name' | 'connectionId' | 'schema' | 'baseline' | 'baselineLabel' | 'schedule' | 'recipients' | 'enabled'
> & { nextRunAt: string | null };

export interface CheckResult {
  status: DriftStatus;
  known: KnownChanges;
  lastError: string | null;
  consecutiveFailures: number;
  checkedAt: string;
  succeeded: boolean;
  /** Overrides the next scheduled check, for an early retry. */
  nextRunAt?: string;
}

export interface AlertRecord extends DriftAlertSummary {
  workspaceId: string;
  changes: DriftChange[];
  evidence: AlertEvidence;
}

export interface AlertEvidence {
  tables: TableDiff[];
  liveDialect: string;
  baselineDialect: string;
  baselineLabel: string;
}

interface MonitorRow {
  id: string;
  workspace_id: string;
  created_by: string;
  name: string;
  connection_id: string;
  schema_name: string | null;
  baseline: string;
  baseline_label: string;
  schedule: string;
  recipients: string;
  enabled: number;
  revision: number;
  status: DriftStatus;
  known_changes: string;
  last_error: string | null;
  consecutive_failures: number;
  last_checked_at: string | null;
  last_success_at: string | null;
  next_run_at: string | null;
  claimed_at: string | null;
}

interface AlertRow {
  id: string;
  monitor_id: string;
  workspace_id: string;
  kind: 'drift' | 'failed';
  change_count: number;
  new_count: number;
  changes_json: string;
  diff_json: string;
  error_text: string | null;
  delivery: DriftDelivery;
  delivery_error: string | null;
  created_at: string;
}

const SUMMARY_COLUMNS =
  'id, monitor_id, workspace_id, kind, change_count, new_count, error_text, delivery, delivery_error, created_at';

function toMonitor(row: MonitorRow): MonitorRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    createdBy: row.created_by,
    name: row.name,
    connectionId: row.connection_id,
    schema: row.schema_name ?? undefined,
    baseline: JSON.parse(row.baseline) as DriftBaseline,
    baselineLabel: row.baseline_label,
    schedule: JSON.parse(row.schedule) as DriftSchedule,
    recipients: JSON.parse(row.recipients) as string[],
    enabled: Number(row.enabled) === 1,
    revision: Number(row.revision),
    status: row.status,
    known: JSON.parse(row.known_changes) as KnownChanges,
    lastError: row.last_error ?? undefined,
    consecutiveFailures: Number(row.consecutive_failures),
    lastCheckedAt: row.last_checked_at ?? undefined,
    lastSuccessAt: row.last_success_at ?? undefined,
    nextRunAt: row.next_run_at ?? undefined,
    claimedAt: row.claimed_at ?? undefined,
  };
}

function toSummary(row: Omit<AlertRow, 'changes_json' | 'diff_json'>): DriftAlertSummary {
  return {
    id: row.id,
    monitorId: row.monitor_id,
    kind: row.kind,
    createdAt: row.created_at,
    changeCount: Number(row.change_count),
    newCount: Number(row.new_count),
    ...(row.error_text ? { error: row.error_text } : {}),
    delivery: row.delivery,
    ...(row.delivery_error ? { deliveryError: row.delivery_error } : {}),
  };
}

function toAlert(row: AlertRow): AlertRecord {
  return {
    ...toSummary(row),
    workspaceId: row.workspace_id,
    changes: JSON.parse(row.changes_json) as DriftChange[],
    evidence: JSON.parse(row.diff_json) as AlertEvidence,
  };
}

const configParams = (c: MonitorConfig): SqlParam[] => [
  c.name,
  c.connectionId,
  c.schema ?? null,
  JSON.stringify(c.baseline),
  c.baselineLabel.slice(0, 255),
  JSON.stringify(c.schedule),
  JSON.stringify(c.recipients),
  c.enabled ? 1 : 0,
  c.nextRunAt,
];

const staleBefore = (now: Date): string => new Date(now.getTime() - CLAIM_STALE_MS).toISOString();

export class DriftStore {
  /** Injectable so tests can run against an in-memory SQLite metadata store. */
  constructor(private readonly resolveStore: () => Promise<MetadataStore> = getStore) {}

  async list(scope: WorkspaceScope): Promise<MonitorRecord[]> {
    const store = await this.resolveStore();
    const rows = await store.all<MonitorRow>('SELECT * FROM drift_monitors WHERE workspace_id = ? ORDER BY created_at', [
      scope.workspaceId,
    ]);
    return rows.map(toMonitor);
  }

  async get(scope: Pick<WorkspaceScope, 'workspaceId'>, id: string): Promise<MonitorRecord | null> {
    const store = await this.resolveStore();
    const row = await store.get<MonitorRow>('SELECT * FROM drift_monitors WHERE id = ? AND workspace_id = ?', [
      id,
      scope.workspaceId,
    ]);
    return row ? toMonitor(row) : null;
  }

  async create(scope: WorkspaceScope, config: MonitorConfig): Promise<string> {
    const store = await this.resolveStore();
    const id = randomUUID();
    const now = new Date().toISOString();
    await store.run(
      `INSERT INTO drift_monitors
         (name, connection_id, schema_name, baseline, baseline_label, schedule, recipients, enabled, next_run_at,
          id, workspace_id, created_by, revision, status, known_changes, consecutive_failures, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'waiting', '{}', 0, ?, ?)`,
      [...configParams(config), id, scope.workspaceId, scope.userId, now, now]
    );
    return id;
  }

  /**
   * Save an edit. `resetStatus` when it changes what is compared: what earlier
   * checks found says nothing about the new pair.
   */
  async update(scope: WorkspaceScope, id: string, config: MonitorConfig, resetStatus: boolean): Promise<boolean> {
    const store = await this.resolveStore();
    const reset = resetStatus
      ? `, status = 'waiting', known_changes = '{}', last_error = NULL, consecutive_failures = 0,
           last_checked_at = NULL, last_success_at = NULL`
      : '';
    const { changes } = await store.run(
      `UPDATE drift_monitors
          SET name = ?, connection_id = ?, schema_name = ?, baseline = ?, baseline_label = ?, schedule = ?,
              recipients = ?, enabled = ?, next_run_at = ?, revision = revision + 1, updated_at = ?${reset}
        WHERE id = ? AND workspace_id = ?`,
      [...configParams(config), new Date().toISOString(), id, scope.workspaceId]
    );
    return changes > 0;
  }

  async remove(scope: WorkspaceScope, id: string): Promise<boolean> {
    const store = await this.resolveStore();
    const { changes } = await store.run('DELETE FROM drift_monitors WHERE id = ? AND workspace_id = ?', [id, scope.workspaceId]);
    if (changes > 0) {
      await store.run('DELETE FROM drift_alerts WHERE monitor_id = ? AND workspace_id = ?', [id, scope.workspaceId]);
    }
    return changes > 0;
  }

  /** Monitors whose time has come, in workspaces still in use. */
  async due(now: Date, limit: number): Promise<MonitorRecord[]> {
    const store = await this.resolveStore();
    const rows = await store.all<MonitorRow>(
      `SELECT m.* FROM drift_monitors m JOIN workspaces w ON w.id = m.workspace_id
        WHERE m.enabled = 1 AND m.next_run_at <= ? AND w.archived_at IS NULL
          AND (m.claimed_at IS NULL OR m.claimed_at < ?)
        ORDER BY m.next_run_at LIMIT ${Math.trunc(limit)}`,
      [now.toISOString(), staleBefore(now)]
    );
    return rows.map(toMonitor);
  }

  /**
   * Take the right to check a monitor, across processes that share this
   * metadata database. Null when another check holds it, or when the row
   * moved since it was read.
   */
  async claim(monitor: MonitorRecord, now: Date, nextRunAt: string | null): Promise<string | null> {
    const store = await this.resolveStore();
    const token = randomUUID();
    const { changes } = await store.run(
      `UPDATE drift_monitors SET claim_id = ?, claimed_at = ?, next_run_at = ?
        WHERE id = ? AND revision = ? AND (claimed_at IS NULL OR claimed_at < ?)
          AND ${monitor.nextRunAt ? 'next_run_at = ?' : 'next_run_at IS NULL'}`,
      [
        token,
        now.toISOString(),
        nextRunAt,
        monitor.id,
        monitor.revision,
        staleBefore(now),
        ...(monitor.nextRunAt ? [monitor.nextRunAt] : []),
      ]
    );
    return changes > 0 ? token : null;
  }

  async release(id: string, token: string): Promise<void> {
    const store = await this.resolveStore();
    await store.run('UPDATE drift_monitors SET claim_id = NULL, claimed_at = NULL WHERE id = ? AND claim_id = ?', [id, token]);
  }

  /** Record a check. False when the monitor was edited, deleted or re-claimed meanwhile: the result is void. */
  async record(monitor: MonitorRecord, token: string, result: CheckResult): Promise<boolean> {
    const store = await this.resolveStore();
    const { changes } = await store.run(
      `UPDATE drift_monitors
          SET status = ?, known_changes = ?, last_error = ?, consecutive_failures = ?, last_checked_at = ?
              ${result.succeeded ? ', last_success_at = ?' : ''}${result.nextRunAt ? ', next_run_at = ?' : ''}
        WHERE id = ? AND revision = ? AND claim_id = ?`,
      [
        result.status,
        JSON.stringify(result.known),
        result.lastError,
        result.consecutiveFailures,
        result.checkedAt,
        ...(result.succeeded ? [result.checkedAt] : []),
        ...(result.nextRunAt ? [result.nextRunAt] : []),
        monitor.id,
        monitor.revision,
        token,
      ]
    );
    return changes > 0;
  }

  async addAlert(
    monitor: MonitorRecord,
    alert: { kind: 'drift' | 'failed'; changes: DriftChange[]; evidence: AlertEvidence; error?: string; delivery: DriftDelivery; createdAt: string }
  ): Promise<string> {
    const store = await this.resolveStore();
    const id = randomUUID();
    await store.run(
      `INSERT INTO drift_alerts
         (id, monitor_id, workspace_id, kind, change_count, new_count, changes_json, diff_json, error_text, delivery, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        monitor.id,
        monitor.workspaceId,
        alert.kind,
        alert.changes.length,
        alert.changes.filter((c) => c.isNew).length,
        JSON.stringify(alert.changes),
        JSON.stringify(alert.evidence),
        alert.error ?? null,
        alert.delivery,
        alert.createdAt,
      ]
    );
    return id;
  }

  async removeAlert(id: string): Promise<void> {
    const store = await this.resolveStore();
    await store.run('DELETE FROM drift_alerts WHERE id = ?', [id]);
  }

  async setDelivery(id: string, delivery: DriftDelivery, error?: string): Promise<void> {
    const store = await this.resolveStore();
    await store.run('UPDATE drift_alerts SET delivery = ?, delivery_error = ? WHERE id = ?', [delivery, error ?? null, id]);
  }

  /** The newest alert of a kind, for a delivery that still has to happen. */
  async latestAlert(monitor: MonitorRecord, kind: 'drift' | 'failed'): Promise<AlertRecord | null> {
    const store = await this.resolveStore();
    const row = await store.get<AlertRow>(
      'SELECT * FROM drift_alerts WHERE monitor_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1',
      [monitor.id, kind]
    );
    return row ? toAlert(row) : null;
  }

  async pruneAlerts(monitorId: string): Promise<void> {
    const store = await this.resolveStore();
    const oldest = await store.get<{ created_at: string }>(
      `SELECT created_at FROM drift_alerts WHERE monitor_id = ? ORDER BY created_at DESC LIMIT 1 OFFSET ${KEPT_ALERTS - 1}`,
      [monitorId]
    );
    if (oldest) await store.run('DELETE FROM drift_alerts WHERE monitor_id = ? AND created_at < ?', [monitorId, oldest.created_at]);
  }

  /** Every alert kept in the workspace, or for one monitor, newest first, without the diffs. */
  async alerts(scope: WorkspaceScope, monitorId?: string): Promise<DriftAlertSummary[]> {
    const store = await this.resolveStore();
    const rows = await store.all<Omit<AlertRow, 'changes_json' | 'diff_json'>>(
      `SELECT ${SUMMARY_COLUMNS} FROM drift_alerts
        WHERE workspace_id = ?${monitorId ? ' AND monitor_id = ?' : ''} ORDER BY created_at DESC`,
      monitorId ? [scope.workspaceId, monitorId] : [scope.workspaceId]
    );
    return rows.map(toSummary);
  }

  async alert(scope: WorkspaceScope, id: string): Promise<AlertRecord | null> {
    const store = await this.resolveStore();
    const row = await store.get<AlertRow>('SELECT * FROM drift_alerts WHERE id = ? AND workspace_id = ?', [id, scope.workspaceId]);
    return row ? toAlert(row) : null;
  }
}
