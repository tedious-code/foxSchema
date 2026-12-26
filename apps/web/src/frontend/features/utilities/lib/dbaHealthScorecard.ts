/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure DBA Health Scorecard scoring & export module.
 *
 * Strictly read-only and secret-free: never includes credentials, passwords,
 * hostnames, ports, or connection strings in reports or exported artifacts.
 */
import type {
  DbaUtilityResponse,
  IndexFragmentationBatchResponse,
  SessionLocksResponse,
  TableHealthResponse,
} from '@/shared/api/schemaApi';
import { matchIndexFragmentationRow } from '@/shared/api/schemaApi';
import type { TableSchema } from '@/shared/lib/types';
import type { EarlyWarningCheckId, EarlyWarningReport } from '@foxschema/ui-shared';
import { EARLY_WARNING_WEIGHT, evaluateEarlyWarnings } from './earlyWarningChecks';

export type ScorecardSeverity = 'critical' | 'warning' | 'healthy' | 'skipped';

/** `unscored`: every check was skipped, so there is nothing to score. */
export type ScorecardGrade = 'healthy' | 'warning' | 'critical' | 'unscored';

export type ScorecardCheckId =
  | 'connection-pool'
  | 'blocking-locks'
  | 'idle-in-transaction'
  | 'table-bloat'
  | 'unused-indexes'
  | EarlyWarningCheckId;

export interface ScorecardCheckItem {
  id: ScorecardCheckId;
  title: string;
  severity: ScorecardSeverity;
  deduction: number;
  summary: string;
  details: string[];
  recommendation?: string;
}

export interface ScorecardIndexInput {
  tableName: string;
  indexName: string;
  isUnique?: boolean;
  isPrimary?: boolean;
  scanCount: number | null;
  sizeBytes?: number | null;
}

export interface ScorecardProbeInput {
  /** Display name only — never host/port/URL/credentials. */
  connectionLabel: string;
  dialect: string;
  generatedAt?: string;
  pool?: DbaUtilityResponse['pool'] | null;
  sessions?: DbaUtilityResponse['sessions'] | null;
  locks?: SessionLocksResponse | null;
  system?: DbaUtilityResponse['system'] | null;
  tableHealth?: TableHealthResponse | null;
  indexes?: ScorecardIndexInput[] | null;
  earlyWarnings?: EarlyWarningReport | null;
  /** Why `earlyWarnings` is missing, when the whole request failed. */
  earlyWarningsError?: string;
  /** Optional human-readable skip reasons keyed by check id. */
  skipReasons?: Partial<Record<ScorecardCheckId, string>>;
}

export interface ScorecardSystemSummary {
  serverVersion: string | null;
  cpuCount: number | null;
  memoryTotalBytes: number | null;
  uptimeSeconds: number | null;
}

export interface DbaHealthScorecardReport {
  connectionLabel: string;
  dialect: string;
  generatedAt: string;
  /**
   * 0–100 over the checks that ran (each weighs its largest deduction), or
   * null when none ran. Skipped checks are left out, never counted as passed:
   * an engine where four of five checks are unsupported used to score 100/100.
   */
  score: number | null;
  grade: ScorecardGrade;
  /** How many of the checks were scored, and the titles of those skipped. */
  scoredChecks: number;
  totalChecks: number;
  skippedTitles: string[];
  counts: Record<ScorecardSeverity, number>;
  systemSummary: ScorecardSystemSummary | null;
  checks: ScorecardCheckItem[];
}

const HUNDRED_MB = 100 * 1024 * 1024;

/** The most each check can take off: its weight in the score. */
const CHECK_WEIGHT: Record<ScorecardCheckId, number> = {
  'connection-pool': 25,
  'blocking-locks': 25,
  'idle-in-transaction': 15,
  'table-bloat': 15,
  'unused-indexes': 8,
  ...EARLY_WARNING_WEIGHT,
};

/**
 * Below this much weight a run is small, and its deductions count for more. It
 * is what the first five checks add up to, so their scores did not change when
 * the early-warning checks were added.
 */
const BASE_WEIGHT = 88;
/** Warnings alone never score as low as something critical. */
const LOWEST_SCORE_WITHOUT_CRITICAL = 50;

type EngineFamily = 'postgres' | 'mysql' | 'sqlserver' | 'other';

function engineFamily(dialect: string): EngineFamily {
  const d = (dialect || '').trim().toLowerCase();
  if (['postgres', 'postgresql', 'pg', 'yugabytedb', 'cockroachdb', 'redshift'].includes(d)) return 'postgres';
  if (['mysql', 'mariadb', 'tidb'].includes(d)) return 'mysql';
  if (['sqlserver', 'mssql', 'azuresql'].includes(d)) return 'sqlserver';
  return 'other';
}

/**
 * Engines whose Sessions probe can say "idle in transaction". Elsewhere no
 * session ever matches, so the check would pass on no evidence.
 */
const IDLE_TX_DIALECTS = new Set([
  'postgres', 'postgresql', 'pg', 'yugabytedb', 'cockroachdb',
  'mysql', 'mariadb', 'tidb', 'sqlserver', 'mssql', 'azuresql',
]);

/**
 * Engines that count dead rows. SQL Server's table-health figure is the
 * statistics modification counter, not dead tuples; Db2, Oracle and the MySQL
 * family report none, and every table then "passed" the bloat check.
 */
const DEAD_ROW_DIALECTS = new Set(['postgres', 'postgresql', 'pg', 'yugabytedb']);

function engineLabel(dialect: string): string {
  const d = (dialect || '').trim().toLowerCase();
  const names: Record<string, string> = {
    db2: 'Db2', oracle: 'Oracle', sqlserver: 'SQL Server', azuresql: 'Azure SQL', mysql: 'MySQL',
    mariadb: 'MariaDB', tidb: 'TiDB', clickhouse: 'ClickHouse', sqlite: 'SQLite', duckdb: 'DuckDB',
    redis: 'Redis', mongodb: 'MongoDB', redshift: 'Redshift', cockroachdb: 'CockroachDB',
  };
  return names[d] ?? (dialect || 'This engine');
}
const IDLE_IN_TX_RE = /idle[\s_]+in[\s_]+transaction/i;
const URI_CREDENTIALS_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi;

/** Strip any accidental URI / credential pattern from a display label or error message. */
function sanitizeUriText(raw: string | undefined): string | undefined {
  const trimmed = (raw || '').trim();
  if (!trimmed) return undefined;
  return trimmed.replace(URI_CREDENTIALS_RE, '[redacted-uri]');
}

function sanitizeDisplayLabel(raw: string): string {
  return sanitizeUriText(raw) || 'Database Connection';
}

function formatBytesSimple(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

function formatPctSimple(pct: number): string {
  return `${pct.toFixed(1)}%`;
}

/** Strict HTML entity escaping for every dynamic value rendered in exported HTML. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Combine catalog table metadata, batch index-fragmentation rows, and optional
 * object-size rows into normalized `ScorecardIndexInput[]` for scoring.
 */
export function collectScorecardIndexes(
  tables: ReadonlyArray<TableSchema>,
  batch: IndexFragmentationBatchResponse | null | undefined,
  sizes?: DbaUtilityResponse['sizes'] | null,
): ScorecardIndexInput[] | null {
  if (!batch) return null;
  const sizeByName = new Map<string, number>();
  for (const row of sizes ?? []) {
    if (row.objectType === 'index' && row.totalBytes != null && Number.isFinite(row.totalBytes)) {
      sizeByName.set(row.objectName.toLowerCase(), row.totalBytes);
    }
  }

  const batchByTable = new Map(
    batch.results.map((r) => [r.table.toLowerCase(), r.rows]),
  );

  const out: ScorecardIndexInput[] = [];
  for (const table of tables) {
    const fragRows = batchByTable.get(table.name.toLowerCase()) ?? [];
    for (const index of table.indices ?? []) {
      const matched = matchIndexFragmentationRow(index.name, fragRows);
      const isPrimary = /^pk_|_pkey$|^primary$/i.test(index.name);
      const isUnique = Boolean(index.unique || index.constraint || isPrimary);
      out.push({
        tableName: table.name,
        indexName: index.name,
        isUnique,
        isPrimary,
        scanCount: matched?.scanCount ?? null,
        sizeBytes: sizeByName.get(index.name.toLowerCase()) ?? null,
      });
    }
  }
  return out;
}

function poolRecommendation(dialect: string): string {
  switch (engineFamily(dialect)) {
    case 'postgres':
      return 'Introduce or tune connection pooling (e.g. PgBouncer) or raise max_connections.';
    case 'mysql':
      return 'Introduce or tune connection pooling (e.g. ProxySQL) or raise max_connections.';
    default:
      return 'Pool connections in the application or a proxy, or raise the server connection limit.';
  }
}

function evaluateConnectionPool(
  pool: DbaUtilityResponse['pool'] | null | undefined,
  skipReason: string | undefined,
  dialect: string,
): ScorecardCheckItem {
  if (
    !pool ||
    pool.maxConnections == null ||
    !Number.isFinite(pool.maxConnections) ||
    pool.maxConnections <= 0 ||
    pool.currentConnections == null ||
    !Number.isFinite(pool.currentConnections)
  ) {
    return {
      id: 'connection-pool',
      title: 'Connection Pool Utilization',
      severity: 'skipped',
      deduction: 0,
      summary:
        sanitizeUriText(skipReason) ||
        'Connection pool metrics are not available for this dialect.',
      details: [],
    };
  }

  const utilizationPct = (pool.currentConnections / pool.maxConnections) * 100;
  const details = [
    `Current connections: ${pool.currentConnections} / ${pool.maxConnections} (${formatPctSimple(utilizationPct)})`,
  ];
  if (pool.activeConnections != null) {
    details.push(`Active connections: ${pool.activeConnections}`);
  }
  if (pool.waitCount != null && pool.waitCount > 0) {
    details.push(`Waiting connections: ${pool.waitCount}`);
  }

  if (utilizationPct >= 85) {
    return {
      id: 'connection-pool',
      title: 'Connection Pool Utilization',
      severity: 'critical',
      deduction: 25,
      summary: `Pool is critically saturated at ${formatPctSimple(utilizationPct)} (${pool.currentConnections}/${pool.maxConnections}).`,
      details,
      recommendation: poolRecommendation(dialect),
    };
  }
  if (utilizationPct >= 70) {
    return {
      id: 'connection-pool',
      title: 'Connection Pool Utilization',
      severity: 'warning',
      deduction: 10,
      summary: `Pool utilization is elevated at ${formatPctSimple(utilizationPct)} (${pool.currentConnections}/${pool.maxConnections}).`,
      details,
      recommendation: 'Monitor peak connection growth and audit idle application pools.',
    };
  }
  return {
    id: 'connection-pool',
    title: 'Connection Pool Utilization',
    severity: 'healthy',
    deduction: 0,
    summary: `Pool utilization is healthy at ${formatPctSimple(utilizationPct)} (${pool.currentConnections}/${pool.maxConnections}).`,
    details,
  };
}

function evaluateBlockingLocks(
  locks: SessionLocksResponse | null | undefined,
  skipReason?: string,
): ScorecardCheckItem {
  if (!locks || locks.support?.supported === false) {
    return {
      id: 'blocking-locks',
      title: 'Active Blocking Locks',
      severity: 'skipped',
      deduction: 0,
      summary:
        sanitizeUriText(skipReason) ||
        sanitizeUriText(locks?.support?.hint) ||
        'Lock wait inspection is not supported on this dialect.',
      details: [],
    };
  }

  const lockRows = locks.locks ?? [];
  const chains = locks.chains ?? [];
  const totalActive = lockRows.length > 0 ? lockRows.length : chains.length;

  if (totalActive === 0) {
    return {
      id: 'blocking-locks',
      title: 'Active Blocking Locks',
      severity: 'healthy',
      deduction: 0,
      summary: 'No active blocking lock waits detected.',
      details: [],
    };
  }

  const maxLockWait = lockRows.reduce<number>(
    (acc, row) => Math.max(acc, row.waitSeconds ?? 0),
    0,
  );
  const maxChainWait = chains.reduce<number>(
    (acc, chain) => Math.max(acc, chain.maxWaitSeconds ?? 0),
    0,
  );
  const maxWaitSeconds = Math.max(maxLockWait, maxChainWait);

  const details = lockRows.slice(0, 8).map((row) => {
    const obj = row.lockedObject ? ` on ${row.lockedObject}` : '';
    const mode = row.lockMode ? ` [${row.lockMode}]` : '';
    const wait = row.waitSeconds != null ? ` (${Math.round(row.waitSeconds)}s wait)` : '';
    return `Session #${row.blockingSessionId} blocking #${row.blockedSessionId}${obj}${mode}${wait}`;
  });
  if (details.length === 0) {
    for (const chain of chains.slice(0, 8)) {
      const wait = chain.maxWaitSeconds != null ? ` (max wait ${Math.round(chain.maxWaitSeconds)}s)` : '';
      details.push(`Blocker #${chain.rootBlockerSessionId} blocking ${chain.blockedCount} session(s)${wait}`);
    }
  }

  if (maxWaitSeconds >= 10) {
    return {
      id: 'blocking-locks',
      title: 'Active Blocking Locks',
      severity: 'critical',
      deduction: 25,
      summary: `${totalActive} active lock wait(s) with max wait ${Math.round(maxWaitSeconds)}s (>= 10s).`,
      details,
      recommendation: 'Inspect the blocking lock tree in User Connections and resolve long-running transactions.',
    };
  }

  return {
    id: 'blocking-locks',
    title: 'Active Blocking Locks',
    severity: 'warning',
    deduction: 10,
    summary: `${totalActive} active blocking lock wait(s) detected (max wait ${Math.round(maxWaitSeconds)}s).`,
    details,
    recommendation: 'Watch for recurring lock contention on hot tables or missing indexes on foreign keys.',
  };
}

function idleTxTimeoutAdvice(dialect: string): string {
  const d = (dialect || '').trim().toLowerCase();
  if (engineFamily(dialect) === 'postgres' && d !== 'cockroachdb') {
    return 'Ensure application transactions commit/rollback promptly and configure idle_in_transaction_session_timeout.';
  }
  if (d === 'cockroachdb') {
    return 'Ensure application transactions commit/rollback promptly and set idle_in_transaction_session_timeout.';
  }
  if (d === 'mariadb') {
    return 'Ensure application transactions commit/rollback promptly and consider idle_transaction_timeout.';
  }
  return 'Ensure application transactions commit or roll back promptly.';
}

function evaluateIdleInTransaction(
  sessions: DbaUtilityResponse['sessions'] | null | undefined,
  skipReason: string | undefined,
  dialect: string,
): ScorecardCheckItem {
  if (sessions && !IDLE_TX_DIALECTS.has((dialect || '').trim().toLowerCase())) {
    return {
      id: 'idle-in-transaction',
      title: 'Idle-in-Transaction Sessions',
      severity: 'skipped',
      deduction: 0,
      summary: `${engineLabel(dialect)} sessions do not report whether they hold an open transaction.`,
      details: [],
    };
  }
  if (!sessions) {
    return {
      id: 'idle-in-transaction',
      title: 'Idle-in-Transaction Sessions',
      severity: 'skipped',
      deduction: 0,
      summary:
        sanitizeUriText(skipReason) ||
        'Session state inspection is not available for this dialect.',
      details: [],
    };
  }

  const idleTx = sessions.filter((s) => Boolean(s.state && IDLE_IN_TX_RE.test(s.state)));
  if (idleTx.length === 0) {
    return {
      id: 'idle-in-transaction',
      title: 'Idle-in-Transaction Sessions',
      severity: 'healthy',
      deduction: 0,
      summary: `No idle-in-transaction sessions across ${sessions.length} active session(s).`,
      details: [],
    };
  }

  const details = idleTx.slice(0, 8).map((s) => {
    const user = s.userName || 'unknown';
    const app = s.applicationName ? ` · ${s.applicationName}` : '';
    return `Session #${s.sessionId} (${user}${app}) — ${s.state}`;
  });

  if (idleTx.length >= 5) {
    return {
      id: 'idle-in-transaction',
      title: 'Idle-in-Transaction Sessions',
      severity: 'critical',
      deduction: 15,
      summary: `${idleTx.length} sessions are idle in transaction (>= 5 threshold).`,
      details,
      recommendation: idleTxTimeoutAdvice(dialect),
    };
  }

  return {
    id: 'idle-in-transaction',
    title: 'Idle-in-Transaction Sessions',
    severity: 'warning',
    deduction: 5,
    summary: `${idleTx.length} session${idleTx.length === 1 ? ' is' : 's are'} idle in transaction.`,
    details,
    recommendation:
      engineFamily(dialect) === 'postgres'
        ? 'Review open transactions that may hold locks or prevent vacuum cleanup.'
        : 'Review open transactions that may hold locks and block other sessions.',
  };
}

function computeDeadRatioPct(row: TableHealthResponse['tables'][number]): number | null {
  if (row.deadRatioPct != null && Number.isFinite(row.deadRatioPct)) {
    return row.deadRatioPct;
  }
  if (
    row.deadRows != null &&
    Number.isFinite(row.deadRows) &&
    row.liveRows != null &&
    Number.isFinite(row.liveRows)
  ) {
    const total = row.liveRows + row.deadRows;
    if (total > 0) return (row.deadRows / total) * 100;
  }
  return null;
}

function evaluateTableBloat(
  tableHealth: TableHealthResponse | null | undefined,
  skipReason: string | undefined,
  dialect: string,
): ScorecardCheckItem {
  if (tableHealth && tableHealth.support?.canInspectHealth !== false && !DEAD_ROW_DIALECTS.has((dialect || '').trim().toLowerCase())) {
    return {
      id: 'table-bloat',
      title: 'Table Dead-Tuple Ratio / Bloat',
      severity: 'skipped',
      deduction: 0,
      summary: `${engineLabel(dialect)} does not count dead rows; use Table Health for its statistics and space figures.`,
      details: [],
    };
  }
  if (!tableHealth || tableHealth.support?.canInspectHealth === false) {
    return {
      id: 'table-bloat',
      title: 'Table Dead-Tuple Ratio / Bloat',
      severity: 'skipped',
      deduction: 0,
      summary:
        sanitizeUriText(skipReason) ||
        sanitizeUriText(tableHealth?.support?.hint) ||
        'Table bloat inspection is not supported on this dialect.',
      details: [],
    };
  }

  const criticalTables: Array<{ name: string; pct: number }> = [];
  const warningTables: Array<{ name: string; pct: number }> = [];

  for (const row of tableHealth.tables ?? []) {
    const pct = computeDeadRatioPct(row);
    if (pct == null) continue;
    const name = row.schemaName ? `${row.schemaName}.${row.tableName}` : row.tableName;
    if (pct >= 40) criticalTables.push({ name, pct });
    else if (pct >= 20) warningTables.push({ name, pct });
  }

  criticalTables.sort((a, b) => b.pct - a.pct);
  warningTables.sort((a, b) => b.pct - a.pct);

  const measured = (tableHealth.tables ?? []).filter((row) => computeDeadRatioPct(row) != null).length;
  if (measured === 0 && (tableHealth.tables ?? []).length > 0) {
    return {
      id: 'table-bloat',
      title: 'Table Dead-Tuple Ratio / Bloat',
      severity: 'skipped',
      deduction: 0,
      summary: 'No table reported live and dead row counts, so dead-tuple bloat could not be measured.',
      details: [],
    };
  }

  if (criticalTables.length > 0) {
    const details = [...criticalTables, ...warningTables]
      .slice(0, 8)
      .map((t) => `${t.name}: ${formatPctSimple(t.pct)} dead tuples`);
    return {
      id: 'table-bloat',
      title: 'Table Dead-Tuple Ratio / Bloat',
      severity: 'critical',
      deduction: 15,
      summary: `${criticalTables.length} table(s) have >= 40% dead tuples (worst: ${criticalTables[0]!.name} at ${formatPctSimple(criticalTables[0]!.pct)}).`,
      details,
      recommendation: 'Run VACUUM / ANALYZE and tune autovacuum thresholds on high-churn tables.',
    };
  }

  if (warningTables.length > 0) {
    const details = warningTables
      .slice(0, 8)
      .map((t) => `${t.name}: ${formatPctSimple(t.pct)} dead tuples`);
    return {
      id: 'table-bloat',
      title: 'Table Dead-Tuple Ratio / Bloat',
      severity: 'warning',
      deduction: 8,
      summary: `${warningTables.length} table(s) have 20–39% dead tuples (worst: ${warningTables[0]!.name} at ${formatPctSimple(warningTables[0]!.pct)}).`,
      details,
      recommendation: 'Schedule routine VACUUM / ANALYZE in Table Health to keep planner statistics fresh.',
    };
  }

  return {
    id: 'table-bloat',
    title: 'Table Dead-Tuple Ratio / Bloat',
    severity: 'healthy',
    deduction: 0,
    summary: `All ${tableHealth.tables.length} inspected table(s) are below the 20% dead-tuple threshold.`,
    details: [],
  };
}

function evaluateUnusedIndexes(
  indexes: ScorecardIndexInput[] | null | undefined,
  skipReason?: string,
): ScorecardCheckItem {
  if (!indexes) {
    return {
      id: 'unused-indexes',
      title: 'Unused Indexes',
      severity: 'skipped',
      deduction: 0,
      summary:
        sanitizeUriText(skipReason) ||
        'Index usage statistics are not available for this dialect.',
      details: [],
    };
  }

  const eligible = indexes.filter((idx) => !idx.isUnique && !idx.isPrimary);
  const measured = eligible.filter((idx) => idx.scanCount != null && Number.isFinite(idx.scanCount));

  if (eligible.length > 0 && measured.length === 0) {
    return {
      id: 'unused-indexes',
      title: 'Unused Indexes',
      severity: 'skipped',
      deduction: 0,
      summary:
        sanitizeUriText(skipReason) ||
        'This dialect did not report index scan counts.',
      details: [],
    };
  }

  const unused = measured.filter((idx) => idx.scanCount === 0);
  if (unused.length === 0) {
    return {
      id: 'unused-indexes',
      title: 'Unused Indexes',
      severity: 'healthy',
      deduction: 0,
      summary: `No unused non-unique indexes detected across ${measured.length} measured index(es).`,
      details: [],
    };
  }

  const totalUnusedBytes = unused.reduce((sum, idx) => sum + (idx.sizeBytes ?? 0), 0);
  const details = unused
    .slice()
    .sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))
    .slice(0, 10)
    .map((idx) => {
      const sizeStr = idx.sizeBytes != null ? ` (${formatBytesSimple(idx.sizeBytes)})` : '';
      return `${idx.tableName}.${idx.indexName} — 0 scans${sizeStr}`;
    });

  if (unused.length >= 5 || totalUnusedBytes >= HUNDRED_MB) {
    const sizeNote = totalUnusedBytes > 0 ? `, ${formatBytesSimple(totalUnusedBytes)} total` : '';
    return {
      id: 'unused-indexes',
      title: 'Unused Indexes',
      severity: 'warning',
      deduction: 8,
      summary: `${unused.length} unused non-unique index(es) with 0 scans${sizeNote}.`,
      details,
      recommendation: 'Verify workload window since last stats reset, then review unused indexes in Index Management.',
    };
  }

  return {
    id: 'unused-indexes',
    title: 'Unused Indexes',
    severity: 'warning',
    deduction: 3,
    summary: `${unused.length} unused non-unique index${unused.length === 1 ? '' : 'es'} with 0 scans.`,
    details,
    recommendation: 'Confirm whether these indexes serve infrequent batch reports before considering removal.',
  };
}

/**
 * Compute a deterministic 0–100 DBA Health Scorecard report from read-only probe results.
 */
export function computeDbaHealthScorecard(input: ScorecardProbeInput): DbaHealthScorecardReport {
  const checks: ScorecardCheckItem[] = [
    evaluateConnectionPool(input.pool, input.skipReasons?.['connection-pool'], input.dialect),
    evaluateBlockingLocks(input.locks, input.skipReasons?.['blocking-locks']),
    evaluateIdleInTransaction(input.sessions, input.skipReasons?.['idle-in-transaction'], input.dialect),
    evaluateTableBloat(input.tableHealth, input.skipReasons?.['table-bloat'], input.dialect),
    evaluateUnusedIndexes(input.indexes, input.skipReasons?.['unused-indexes']),
    ...evaluateEarlyWarnings(
      input.earlyWarnings,
      sanitizeUriText(input.earlyWarningsError) || 'The early-warning checks were not run.',
    ),
  ];

  const ran = checks.filter((c) => c.severity !== 'skipped');
  const ranWeight = ran.reduce((sum, c) => sum + CHECK_WEIGHT[c.id], 0);
  const totalDeduction = ran.reduce((sum, c) => sum + c.deduction, 0);
  // The deductions come straight off 100. When only a few checks ran they are
  // scaled up, so a small run is judged on its own checks instead of being
  // topped up by the skipped ones.
  const lowest = ran.some((c) => c.severity === 'critical') ? 0 : LOWEST_SCORE_WITHOUT_CRITICAL;
  const score =
    ranWeight > 0
      ? Math.max(lowest, Math.round(100 - totalDeduction * Math.max(1, BASE_WEIGHT / ranWeight)))
      : null;
  const grade: ScorecardGrade =
    score === null ? 'unscored' : score >= 80 ? 'healthy' : score >= 50 ? 'warning' : 'critical';

  const counts: Record<ScorecardSeverity, number> = {
    critical: 0,
    warning: 0,
    healthy: 0,
    skipped: 0,
  };
  for (const check of checks) {
    counts[check.severity] += 1;
  }

  const systemSummary: ScorecardSystemSummary | null = input.system
    ? {
        serverVersion: input.system.serverVersion ?? null,
        cpuCount: input.system.cpuCount ?? null,
        memoryTotalBytes: input.system.memoryTotalBytes ?? null,
        uptimeSeconds: input.system.uptimeSeconds ?? null,
      }
    : null;

  return {
    connectionLabel: sanitizeDisplayLabel(input.connectionLabel),
    dialect: (input.dialect || 'unknown').trim(),
    generatedAt: input.generatedAt || new Date().toISOString(),
    score,
    grade,
    scoredChecks: ran.length,
    totalChecks: checks.length,
    skippedTitles: checks.filter((c) => c.severity === 'skipped').map((c) => c.title),
    counts,
    systemSummary,
    checks,
  };
}

/** "72 / 100 over 3 of 5 checks", or why there is no score. */
export function describeScoreBasis(report: DbaHealthScorecardReport): string {
  if (report.score === null) {
    return `Not scored: all ${report.totalChecks} checks were skipped on this engine.`;
  }
  const base = `${report.score} / 100 over ${report.scoredChecks} of ${report.totalChecks} checks`;
  return report.skippedTitles.length > 0
    ? `${base} (skipped, not counted: ${report.skippedTitles.join(', ')})`
    : base;
}

const SEVERITY_LABEL: Record<ScorecardSeverity, string> = {
  critical: 'CRITICAL',
  warning: 'WARNING',
  healthy: 'HEALTHY',
  skipped: 'SKIPPED',
};

/** Export scorecard as clean, secret-free Markdown. */
export function exportScorecardMarkdown(report: DbaHealthScorecardReport): string {
  const lines: string[] = [
    `# DBA Health Scorecard — ${report.connectionLabel}`,
    '',
    `- **Dialect:** ${report.dialect}`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **Health Score:** ${describeScoreBasis(report)} (${report.grade.toUpperCase()})`,
    `- **Summary:** ${report.counts.critical} Critical · ${report.counts.warning} Warning · ${report.counts.healthy} Healthy · ${report.counts.skipped} Skipped`,
  ];

  if (report.systemSummary?.serverVersion) {
    lines.push(`- **Server Version:** ${report.systemSummary.serverVersion}`);
  }

  lines.push('', '## Checks', '');

  for (const check of report.checks) {
    const deductionNote = check.deduction > 0 ? ` (-${check.deduction} pts)` : '';
    lines.push(`### [${SEVERITY_LABEL[check.severity]}] ${check.title}${deductionNote}`);
    lines.push('');
    lines.push(check.summary);
    if (check.details.length > 0) {
      lines.push('');
      for (const detail of check.details) {
        lines.push(`- ${detail}`);
      }
    }
    if (check.recommendation) {
      lines.push('');
      lines.push(`> **Recommendation:** ${check.recommendation}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

/** Export scorecard as deterministic, secret-free JSON. */
export function exportScorecardJson(report: DbaHealthScorecardReport): string {
  const safePayload: DbaHealthScorecardReport = {
    connectionLabel: report.connectionLabel,
    dialect: report.dialect,
    generatedAt: report.generatedAt,
    score: report.score,
    grade: report.grade,
    scoredChecks: report.scoredChecks,
    totalChecks: report.totalChecks,
    skippedTitles: [...report.skippedTitles],
    counts: { ...report.counts },
    systemSummary: report.systemSummary ? { ...report.systemSummary } : null,
    checks: report.checks.map((c) => ({
      id: c.id,
      title: c.title,
      severity: c.severity,
      deduction: c.deduction,
      summary: c.summary,
      details: [...c.details],
      ...(c.recommendation ? { recommendation: c.recommendation } : {}),
    })),
  };
  return JSON.stringify(safePayload, null, 2) + '\n';
}

/** Export scorecard as a standalone, XSS-safe HTML document with inline styles. */
export function exportScorecardHtml(report: DbaHealthScorecardReport): string {
  const scoreColor =
    report.score === null
      ? '#64748b'
      : report.score >= 80
        ? '#10b981'
        : report.score >= 50
          ? '#f59e0b'
          : '#f43f5e';

  const severityBadgeCss: Record<ScorecardSeverity, string> = {
    critical: 'background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;',
    warning: 'background:#fffbeb;color:#b45309;border:1px solid #fde68a;',
    healthy: 'background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;',
    skipped: 'background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;',
  };

  const checksHtml = report.checks
    .map((check) => {
      const detailsHtml =
        check.details.length > 0
          ? `<ul class="details">${check.details
              .map((d) => `<li><code>${escapeHtml(d)}</code></li>`)
              .join('')}</ul>`
          : '';
      const recHtml = check.recommendation
        ? `<p class="rec"><strong>Recommendation:</strong> ${escapeHtml(check.recommendation)}</p>`
        : '';
      const deductionHtml =
        check.deduction > 0 ? `<span class="deduction">-${check.deduction} pts</span>` : '';
      return `<section class="card">
  <div class="card-head">
    <h3>${escapeHtml(check.title)}</h3>
    <div class="badges">
      ${deductionHtml}
      <span class="badge" style="${severityBadgeCss[check.severity]}">${escapeHtml(SEVERITY_LABEL[check.severity])}</span>
    </div>
  </div>
  <p class="summary">${escapeHtml(check.summary)}</p>
  ${detailsHtml}
  ${recHtml}
</section>`;
    })
    .join('\n');

  const versionRow = report.systemSummary?.serverVersion
    ? `<div><span class="meta-label">Version</span><span class="meta-val">${escapeHtml(report.systemSummary.serverVersion)}</span></div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DBA Health Scorecard — ${escapeHtml(report.connectionLabel)}</title>
  <style>
    :root { color-scheme: light; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 32px 20px; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    .container { max-width: 860px; margin: 0 auto; }
    .header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px 24px; margin-bottom: 20px; }
    .title { margin: 0; font-size: 20px; }
    .meta { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 8px; font-size: 13px; color: #475569; }
    .meta-label { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #64748b; }
    .meta-val { font-weight: 600; color: #0f172a; }
    .score-box { text-align: center; min-width: 110px; padding: 12px 16px; border-radius: 10px; border: 2px solid ${scoreColor}; }
    .score-num { font-size: 32px; font-weight: 800; color: ${scoreColor}; line-height: 1.1; }
    .score-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: #475569; }
    .pills { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
    .pill { font-size: 12px; font-weight: 700; padding: 4px 10px; border-radius: 999px; }
    .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px 20px; margin-bottom: 12px; }
    .card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .card-head h3 { margin: 0; font-size: 15px; }
    .badges { display: flex; align-items: center; gap: 8px; }
    .badge { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; }
    .deduction { font-size: 12px; font-weight: 700; color: #b91c1c; }
    .summary { margin: 8px 0 0; font-size: 13px; color: #334155; }
    .details { margin: 10px 0 0; padding-left: 18px; font-size: 12px; color: #334155; }
    .details li { margin-bottom: 4px; }
    .details code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .rec { margin: 10px 0 0; padding: 8px 12px; background: #f8fafc; border-left: 3px solid #f59e0b; font-size: 12px; color: #334155; }
    .footer { margin-top: 24px; font-size: 11px; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <main class="container">
    <header class="header">
      <div>
        <h1 class="title">DBA Health Scorecard — ${escapeHtml(report.connectionLabel)}</h1>
        <div class="meta">
          <div><span class="meta-label">Dialect</span><span class="meta-val">${escapeHtml(report.dialect)}</span></div>
          <div><span class="meta-label">Generated</span><span class="meta-val">${escapeHtml(report.generatedAt)}</span></div>
          ${versionRow}
        </div>
      </div>
      <div class="score-box">
        <div class="score-num">${report.score === null ? '—' : report.score}</div>
        <div class="score-label">${escapeHtml(report.grade)}${report.score === null ? '' : ' / 100'}</div>
      </div>
    </header>
    <p class="summary">${escapeHtml(describeScoreBasis(report))}</p>
    <div class="pills">
      <span class="pill" style="${severityBadgeCss.critical}">Critical: ${report.counts.critical}</span>
      <span class="pill" style="${severityBadgeCss.warning}">Warning: ${report.counts.warning}</span>
      <span class="pill" style="${severityBadgeCss.healthy}">Healthy: ${report.counts.healthy}</span>
      <span class="pill" style="${severityBadgeCss.skipped}">Skipped: ${report.counts.skipped}</span>
    </div>
    ${checksHtml}
    <footer class="footer">Generated by FoxSchema DBA Health Scorecard (read-only audit · no credentials exported)</footer>
  </main>
</body>
</html>
`;
}
