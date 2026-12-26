/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drift monitors: what people do with them, and what a check does.
 *
 * Three promises are kept here:
 *  - no change, no message: a check that finds nothing new writes only its time;
 *  - the same drift is announced once: `known` holds what was reported, and
 *    only a change that is not in it raises an alert;
 *  - a check that could not finish is `failed`, never `ok`, and what was
 *    known before stays known.
 */
import type {
  DriftAlertDetail,
  DriftAlertSummary,
  DriftBaseline,
  DriftChange,
  DriftMonitor,
  DriftMonitorInput,
  DriftOverview,
} from '@foxschema/shared';
import type { ConnectionStore } from '../../platform/connections/connection-store.service';
import { ServiceError } from '../../platform/contracts/actor';
import type { WorkspaceScope } from '../../platform/http/scope';
import { getLogger } from '../../platform/logger/logger';
import type { FoundChange } from './drift-changes';
import type { DriftMailer } from './drift-mail';
import { checkErrorMessage, type Comparison, type DriftReader } from './drift-reader.service';
import { nextDriftRun } from './drift-schedule';
import { CLAIM_STALE_MS, type DriftStore, type KnownChanges, type MonitorConfig, type MonitorRecord } from './drift-store.service';

/** Longest one check may take. Shorter than a stale claim, so a live check never loses its claim. */
const CHECK_TIMEOUT_MS = 5 * 60_000;
/** A first failure is tried again this soon, so a restart or a blip does not send an email. */
export const RETRY_AFTER_MS = 5 * 60_000;
/** Failures in a row before people are told by email. The screen shows the first. */
export const FAILURES_BEFORE_EMAIL = 2;
/** Maximum drift monitors a single workspace may hold. */
export const MAX_MONITORS_PER_WORKSPACE = 50;

export interface DriftServiceDeps {
  store: DriftStore;
  reader: DriftReader;
  mailer: DriftMailer;
  connections: Pick<ConnectionStore, 'list'>;
  now?: () => Date;
  timeoutMs?: number;
}

const notFound = (): ServiceError => new ServiceError('not_found', 'Drift monitor not found');
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const scopeOfMonitor = (m: MonitorRecord): WorkspaceScope => ({ userId: m.createdBy, workspaceId: m.workspaceId });

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The check did not finish in ${Math.round(ms / 60_000)} minutes.`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

export class DriftService {
  private readonly now: () => Date;

  constructor(private readonly deps: DriftServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  // --- What people do -------------------------------------------------------

  async overview(scope: WorkspaceScope): Promise<DriftOverview> {
    const [monitors, connections, alerts, mailConfigured, linkConfigured] = await Promise.all([
      this.deps.store.list(scope),
      this.deps.connections.list(scope),
      this.deps.store.alerts(scope),
      this.deps.mailer.configured(),
      this.deps.mailer.linkConfigured(),
    ]);
    const names = new Map(connections.map((c) => [c.id, c.name || c.dialect]));
    const last = new Map<string, DriftAlertSummary>();
    for (const alert of alerts) if (!last.has(alert.monitorId)) last.set(alert.monitorId, alert);
    return { monitors: monitors.map((m) => this.publish(m, names, last.get(m.id))), mailConfigured, linkConfigured };
  }

  private async view(scope: WorkspaceScope, id: string): Promise<DriftMonitor> {
    const found = (await this.overview(scope)).monitors.find((m) => m.id === id);
    if (!found) throw notFound();
    return found;
  }

  private publish(m: MonitorRecord, names: ReadonlyMap<string, string>, lastAlert?: DriftAlertSummary): DriftMonitor {
    const claimed = m.claimedAt ? this.now().getTime() - Date.parse(m.claimedAt) < CLAIM_STALE_MS : false;
    return {
      id: m.id,
      name: m.name,
      connectionId: m.connectionId,
      connectionName: names.get(m.connectionId),
      schema: m.schema,
      baseline: m.baseline,
      baselineLabel: this.baselineName(m, names),
      schedule: m.schedule,
      recipients: m.recipients,
      enabled: m.enabled,
      status: m.status,
      checking: claimed,
      openChanges: Object.keys(m.known).length,
      lastCheckedAt: m.lastCheckedAt,
      lastSuccessAt: m.lastSuccessAt,
      lastError: m.lastError,
      nextRunAt: m.enabled ? m.nextRunAt : undefined,
      lastAlert,
    };
  }

  /** A snapshot's name is kept with the monitor; a connection's is looked up, so a rename shows. */
  private baselineName(m: MonitorRecord, names: ReadonlyMap<string, string>): string {
    if (m.baseline.kind === 'snapshot') return `snapshot ${m.baselineLabel}`;
    const name = names.get(m.baseline.connectionId) ?? 'a deleted connection';
    return m.baselineLabel ? `${name} / ${m.baselineLabel}` : name;
  }

  private async configFrom(scope: WorkspaceScope, input: DriftMonitorInput): Promise<MonitorConfig> {
    const watched = { connectionId: input.connectionId, schema: input.schema };
    let baseline: DriftBaseline;
    let baselineLabel: string;
    if (input.baseline.kind === 'now') {
      const captured = await this.deps.reader.captureNow(scope, watched);
      baseline = { kind: 'snapshot', databaseId: captured.databaseId, versionId: captured.versionId };
      baselineLabel = captured.label;
    } else {
      baseline = input.baseline;
      baselineLabel = await this.deps.reader.describeBaseline(scope, watched, baseline);
    }
    return {
      name: input.name,
      connectionId: input.connectionId,
      schema: input.schema,
      baseline,
      baselineLabel,
      schedule: input.schedule,
      recipients: input.recipients,
      enabled: input.enabled,
      nextRunAt: input.enabled ? nextDriftRun(input.schedule, this.now()) : null,
    };
  }

  async create(scope: WorkspaceScope, input: DriftMonitorInput): Promise<DriftMonitor> {
    const existing = await this.deps.store.list(scope);
    if (existing.length >= MAX_MONITORS_PER_WORKSPACE) {
      throw new ServiceError(
        'invalid_input',
        `A workspace can have at most ${MAX_MONITORS_PER_WORKSPACE} drift monitors. Remove an unused monitor before creating another.`
      );
    }
    const id = await this.deps.store.create(scope, await this.configFrom(scope, input));
    return this.view(scope, id);
  }

  async update(scope: WorkspaceScope, id: string, input: DriftMonitorInput): Promise<DriftMonitor> {
    const existing = await this.deps.store.get(scope, id);
    if (!existing) throw notFound();
    const config = await this.configFrom(scope, input);
    const reset =
      existing.connectionId !== config.connectionId ||
      (existing.schema ?? '') !== (config.schema ?? '') ||
      !sameJson(existing.baseline, config.baseline);
    if (!(await this.deps.store.update(scope, id, config, reset))) throw notFound();
    return this.view(scope, id);
  }

  async setEnabled(scope: WorkspaceScope, id: string, enabled: boolean): Promise<DriftMonitor> {
    // Not through `configFrom`: pausing must work while the database is down.
    const existing = await this.deps.store.get(scope, id);
    if (!existing) throw notFound();
    const config: MonitorConfig = {
      ...existing,
      enabled,
      nextRunAt: enabled ? nextDriftRun(existing.schedule, this.now()) : null,
    };
    if (!(await this.deps.store.update(scope, id, config, false))) throw notFound();
    return this.view(scope, id);
  }

  async remove(scope: WorkspaceScope, id: string): Promise<void> {
    if (!(await this.deps.store.remove(scope, id))) throw notFound();
  }

  async alerts(scope: WorkspaceScope, monitorId: string): Promise<DriftAlertSummary[]> {
    if (!(await this.deps.store.get(scope, monitorId))) throw notFound();
    return this.deps.store.alerts(scope, monitorId);
  }

  async alert(scope: WorkspaceScope, id: string): Promise<DriftAlertDetail> {
    const found = await this.deps.store.alert(scope, id);
    const monitor = found ? await this.deps.store.get(scope, found.monitorId) : null;
    if (!found || !monitor) throw new ServiceError('not_found', 'Drift alert not found');
    const { evidence, workspaceId: _workspace, ...summary } = found;
    return { ...summary, monitorName: monitor.name, ...evidence };
  }

  async checkNow(scope: WorkspaceScope, id: string): Promise<DriftMonitor> {
    const monitor = await this.deps.store.get(scope, id);
    if (!monitor) throw notFound();
    // The next scheduled check stays where it was.
    if (!(await this.runCheck(monitor, monitor.nextRunAt ?? null, false))) throw this.busy();
    return this.view(scope, id);
  }

  private busy(): ServiceError {
    return new ServiceError('conflict', 'This monitor is being checked right now. Try again in a moment.');
  }

  /**
   * Make the schema as it is now the new baseline.
   *
   * What gets accepted is what was reported. If the schema moved again since
   * the last alert, that is recorded as new drift and nothing is accepted:
   * otherwise a change nobody has seen would become the baseline in silence.
   */
  async accept(scope: WorkspaceScope, id: string): Promise<DriftMonitor> {
    const monitor = await this.deps.store.get(scope, id);
    if (!monitor) throw notFound();
    const { baseline } = monitor;
    if (baseline.kind !== 'snapshot') {
      throw new ServiceError(
        'invalid_input',
        'This monitor compares with another connection, so there is no snapshot to replace. Bring the two databases together, or edit the monitor and choose a snapshot.'
      );
    }
    const token = await this.deps.store.claim(monitor, this.now(), monitor.nextRunAt ?? null);
    if (!token) throw this.busy();
    try {
      const captured = await this.deps.reader.captureNow(scope, monitor);
      const comparison = await this.deps.reader.compareVersions(scope, captured, baseline);
      if (this.fresh(monitor.known, comparison.found).length > 0) {
        await this.recordFindings(monitor, token, comparison);
        throw new ServiceError('conflict', 'The schema has changed since the last alert, so nothing was accepted. Review the new changes, then accept again.');
      }
      const saved = await this.deps.store.update(
        scope,
        id,
        {
          ...monitor,
          baseline: { kind: 'snapshot', databaseId: captured.databaseId, versionId: captured.versionId },
          baselineLabel: captured.label,
          nextRunAt: monitor.nextRunAt ?? null,
        },
        true
      );
      if (!saved) throw notFound();
    } finally {
      await this.deps.store.release(id, token);
    }
    // Confirms the new baseline reads back as equal, so the screen says "No drift" because it is.
    return this.checkNow(scope, id);
  }

  // --- What a check does ----------------------------------------------------

  /** Run one scheduled check. Never throws for a check that failed: that is a result. */
  async runScheduled(monitor: MonitorRecord): Promise<void> {
    await this.runCheck(monitor, nextDriftRun(monitor.schedule, this.now()), true);
  }

  /** False when another check holds the monitor. */
  private async runCheck(monitor: MonitorRecord, nextRunAt: string | null, scheduled: boolean): Promise<boolean> {
    const token = await this.deps.store.claim(monitor, this.now(), nextRunAt);
    if (!token) return false;
    try {
      let comparison: Comparison;
      try {
        comparison = await withTimeout(
          this.deps.reader.compare(scopeOfMonitor(monitor), monitor, monitor.baseline),
          this.deps.timeoutMs ?? CHECK_TIMEOUT_MS
        );
      } catch (error: unknown) {
        await this.recordFailure(monitor, token, checkErrorMessage(error), nextRunAt, scheduled);
        return true;
      }
      await this.recordFindings(monitor, token, comparison);
      return true;
    } finally {
      await this.deps.store.release(monitor.id, token);
    }
  }

  private fresh(known: KnownChanges, found: readonly FoundChange[]): FoundChange[] {
    return found.filter((f) => known[f.key] !== f.hash);
  }

  private async recordFindings(monitor: MonitorRecord, token: string, comparison: Comparison): Promise<void> {
    const { found } = comparison;
    const fresh = new Set(this.fresh(monitor.known, found));
    const checkedAt = this.now().toISOString();

    // The alert first, then what is known: a crash in between raises it again
    // at the next check, where the other order would lose it for good.
    let alertId: string | null = null;
    if (fresh.size > 0) {
      const changes: DriftChange[] = found.map((f) => ({ ...f.change, isNew: fresh.has(f) }));
      alertId = await this.deps.store.addAlert(monitor, {
        kind: 'drift',
        changes,
        evidence: {
          tables: comparison.tables,
          liveDialect: comparison.liveDialect,
          baselineDialect: comparison.baselineDialect,
          baselineLabel: await this.baselineNameFor(monitor),
        },
        delivery: monitor.recipients.length ? 'pending' : 'none',
        createdAt: checkedAt,
      });
    }
    const recorded = await this.deps.store.record(monitor, token, {
      status: found.length > 0 ? 'drift' : 'ok',
      // Only what stands now: a change that was undone and comes back is news.
      known: Object.fromEntries(found.map((f) => [f.key, f.hash])),
      lastError: null,
      consecutiveFailures: 0,
      checkedAt,
      succeeded: true,
    });
    if (!recorded) {
      if (alertId) await this.deps.store.removeAlert(alertId);
      return;
    }
    if (alertId) await this.deps.store.pruneAlerts(monitor.id);
    if (found.length > 0) await this.deliver(monitor, 'drift');
  }

  private async recordFailure(
    monitor: MonitorRecord,
    token: string,
    message: string,
    nextRunAt: string | null,
    scheduled: boolean
  ): Promise<void> {
    const now = this.now();
    // Someone pressing Check now is looking at the result; only scheduled
    // failures add up to an email.
    const failures = scheduled ? monitor.consecutiveFailures + 1 : Math.max(1, monitor.consecutiveFailures);
    const retryAt = new Date(now.getTime() + RETRY_AFTER_MS).toISOString();
    const retry = scheduled && failures === 1 && (!nextRunAt || retryAt < nextRunAt);

    let alertId: string | null = null;
    if (scheduled && failures === FAILURES_BEFORE_EMAIL) {
      alertId = await this.deps.store.addAlert(monitor, {
        kind: 'failed',
        changes: [],
        evidence: { tables: [], liveDialect: '', baselineDialect: '', baselineLabel: await this.baselineNameFor(monitor) },
        error: message,
        delivery: monitor.recipients.length ? 'pending' : 'none',
        createdAt: now.toISOString(),
      });
    }
    const recorded = await this.deps.store.record(monitor, token, {
      status: 'failed',
      known: monitor.known,
      lastError: message,
      consecutiveFailures: failures,
      checkedAt: now.toISOString(),
      succeeded: false,
      ...(retry ? { nextRunAt: retryAt } : {}),
    });
    if (!recorded) {
      if (alertId) await this.deps.store.removeAlert(alertId);
      return;
    }
    if (alertId) await this.deps.store.pruneAlerts(monitor.id);
    if (scheduled && failures >= FAILURES_BEFORE_EMAIL) await this.deliver(monitor, 'failed');
  }

  private async connectionNames(monitor: MonitorRecord): Promise<Map<string, string>> {
    const connections = await this.deps.connections.list(scopeOfMonitor(monitor));
    return new Map(connections.map((c) => [c.id, c.name || c.dialect]));
  }

  private async baselineNameFor(monitor: MonitorRecord): Promise<string> {
    return this.baselineName(monitor, await this.connectionNames(monitor));
  }

  /**
   * Email the standing alert unless it already went out. Called at every check
   * while the problem stands, so an alert the mail server refused, or raised
   * before there was one, still arrives.
   */
  private async deliver(monitor: MonitorRecord, kind: 'drift' | 'failed'): Promise<void> {
    if (monitor.recipients.length === 0) return;
    const alert = await this.deps.store.latestAlert(monitor, kind);
    if (!alert || alert.delivery === 'sent') return;
    const name = (await this.connectionNames(monitor)).get(monitor.connectionId) ?? 'A deleted connection';
    try {
      const sent = await this.deps.mailer.send(monitor.recipients, {
        kind,
        alertId: alert.id,
        workspaceId: monitor.workspaceId,
        monitorName: monitor.name,
        watched: monitor.schema ? `${name} / ${monitor.schema}` : name,
        baselineLabel: alert.evidence.baselineLabel,
        changes: alert.changes,
        error: alert.error,
      });
      await this.deps.store.setDelivery(alert.id, sent ? 'sent' : 'not_configured');
    } catch (error: unknown) {
      const message = checkErrorMessage(error);
      getLogger().warn({ component: 'drift', monitorId: monitor.id, reason: message }, 'drift alert email not sent');
      await this.deps.store.setDelivery(alert.id, 'failed', message);
    }
  }
}
