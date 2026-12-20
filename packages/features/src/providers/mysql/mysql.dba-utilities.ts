/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * MySQL DBA probes. TiDB reuses them with a different status table; MariaDB
 * has its own file because two of these probes are wrong on it.
 */
import {
  noProbe,
  probeSupport,
  type DbaProbeOptions,
  type DbaUtilityDialect,
  type DbaUtilityKind,
  type DbaUtilityQuery,
  type DbaUtilitySupport,
} from '../../modules/utilities/dba-utilities.types.js';

const HINTS: Record<DbaUtilityKind, string> = {
  system: 'MySQL: version, uptime, buffer pool size and schema storage. MySQL does not report host CPU or RAM.',
  pool: 'MySQL: max_connections, Threads_connected, Threads_running.',
  sessions: 'MySQL: information_schema.PROCESSLIST.',
  sizes: 'MySQL: information_schema.TABLES DATA_LENGTH / INDEX_LENGTH.',
};

/**
 * MySQL and MariaDB. PROCESSLIST shows a connection idle inside an open
 * transaction as plain `Sleep`, so the "Idle in transaction" filter and the
 * Health Scorecard always counted 0. INNODB_TRX names the thread that holds a
 * transaction; a sleeping thread with one is idle in transaction.
 */
export const MYSQL_SESSIONS_SQL = `
SELECT
  CAST(p.ID AS CHAR) AS session_id,
  p.USER AS user_name,
  p.HOST AS client_host,
  p.DB AS database_name,
  CASE WHEN p.COMMAND = 'Sleep' AND t.trx_id IS NOT NULL THEN 'idle in transaction' ELSE p.COMMAND END AS state,
  p.STATE AS wait_event,
  LEFT(p.INFO, 500) AS query_text,
  NULL AS connected_at,
  NULL AS application_name
FROM information_schema.PROCESSLIST p
LEFT JOIN information_schema.INNODB_TRX t ON t.trx_mysql_thread_id = p.ID
ORDER BY p.ID
LIMIT 500
`.trim();

/** TiDB has no INNODB_TRX; TIDB_TRX holds its transactions, keyed by session. */
const TIDB_SESSIONS_SQL = `
SELECT
  CAST(p.ID AS CHAR) AS session_id,
  p.USER AS user_name,
  p.HOST AS client_host,
  p.DB AS database_name,
  CASE WHEN p.COMMAND = 'Sleep' AND t.ID IS NOT NULL THEN 'idle in transaction' ELSE p.COMMAND END AS state,
  p.STATE AS wait_event,
  LEFT(p.INFO, 500) AS query_text,
  NULL AS connected_at,
  NULL AS application_name
FROM information_schema.PROCESSLIST p
LEFT JOIN information_schema.TIDB_TRX t ON t.SESSION_ID = p.ID
ORDER BY p.ID
LIMIT 500
`.trim();

/** Shared by the whole family — information_schema.TABLES is the same. */
export const MYSQL_SIZES_SQL = `
SELECT
  TABLE_SCHEMA AS schema_name,
  TABLE_NAME AS object_name,
  'table' AS object_type,
  TABLE_NAME AS table_name,
  (DATA_LENGTH + INDEX_LENGTH) AS total_bytes,
  DATA_LENGTH AS data_bytes,
  INDEX_LENGTH AS index_bytes,
  TABLE_ROWS AS row_count
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_TYPE = 'BASE TABLE'
ORDER BY (DATA_LENGTH + INDEX_LENGTH) DESC
LIMIT 1000
`.trim();

/**
 * The pool and system figures, each under the label it really is. These used
 * to fill the cards with neighbours: Threads_cached (idle threads kept for
 * reuse) as "Available", refused connections as "Waiting", buffer pool
 * instances as "CPU cores" and the buffer pool size as "RAM total". MySQL has
 * no connection queue, no CPU count and no host RAM figure, so those cards are
 * left empty and "Available" is the headroom under max_connections.
 */
export function mysqlPoolSql(statusTable: string): string {
  return `
SELECT
  CAST(@@max_connections AS SIGNED) AS max_connections,
  (SELECT VARIABLE_VALUE FROM ${statusTable} WHERE VARIABLE_NAME = 'Threads_connected' LIMIT 1) AS current_connections,
  (SELECT VARIABLE_VALUE FROM ${statusTable} WHERE VARIABLE_NAME = 'Threads_running' LIMIT 1) AS active_connections,
  NULL AS wait_count,
  (SELECT VARIABLE_VALUE FROM ${statusTable} WHERE VARIABLE_NAME = 'Threads_cached' LIMIT 1) AS threads_cached,
  (SELECT VARIABLE_VALUE FROM ${statusTable} WHERE VARIABLE_NAME = 'Connection_errors_max_connections' LIMIT 1) AS refused_at_limit
`.trim();
}

/** `extra` adds engine-only detail columns (MySQL still has buffer pool instances). */
export function mysqlSystemSql(statusTable: string, extra = ''): string {
  return `
SELECT
  NULL AS cpu_count,
  NULL AS cpu_usage_percent,
  NULL AS memory_total_bytes,
  NULL AS memory_used_bytes,
  NULL AS memory_available_bytes,
  NULL AS storage_total_bytes,
  (SELECT SUM(DATA_LENGTH + INDEX_LENGTH) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()) AS storage_used_bytes,
  NULL AS storage_available_bytes,
  (SELECT VARIABLE_VALUE FROM ${statusTable} WHERE VARIABLE_NAME = 'Uptime' LIMIT 1) AS uptime_seconds,
  VERSION() AS server_version,
  CAST(@@innodb_buffer_pool_size AS SIGNED) AS innodb_buffer_pool_bytes${extra}
`.trim();
}

/**
 * TiDB keeps no thread or uptime counters in a table: information_schema
 * GLOBAL_STATUS exists but is empty, so both tabs came back blank. Connections
 * are counted from this instance's PROCESSLIST; max_connections 0 means no
 * limit, reported as an empty Max rather than a limit of zero.
 */
const TIDB_POOL_SQL = `
SELECT
  NULLIF(CAST(@@max_connections AS SIGNED), 0) AS max_connections,
  (SELECT COUNT(*) FROM information_schema.PROCESSLIST) AS current_connections,
  (SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE COMMAND <> 'Sleep') AS active_connections,
  NULL AS wait_count,
  CASE WHEN @@max_connections = 0 THEN 'unlimited' ELSE CAST(@@max_connections AS CHAR) END AS connection_limit
`.trim();

const TIDB_HINTS: Record<DbaUtilityKind, string> = {
  system: 'TiDB: version, memory limit and schema storage. Uptime is only in SHOW STATUS; host CPU/RAM are not reported.',
  pool: 'TiDB: max_connections (0 = unlimited) and this instance\'s PROCESSLIST.',
  sessions: 'TiDB: information_schema.PROCESSLIST (this instance).',
  sizes: 'TiDB: information_schema.TABLES DATA_LENGTH / INDEX_LENGTH (estimates).',
};

/** Uptime is only in SHOW STATUS on TiDB, which a SELECT cannot read. */
const TIDB_SYSTEM_SQL = `
SELECT
  NULL AS cpu_count,
  NULL AS cpu_usage_percent,
  NULL AS memory_total_bytes,
  NULL AS memory_used_bytes,
  NULL AS memory_available_bytes,
  NULL AS storage_total_bytes,
  (SELECT SUM(DATA_LENGTH + INDEX_LENGTH) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()) AS storage_used_bytes,
  NULL AS storage_available_bytes,
  NULL AS uptime_seconds,
  VERSION() AS server_version,
  @@tidb_server_memory_limit AS tidb_server_mem_limit
`.trim();

export interface MysqlDbaVariant {
  id: string;
  /** Replaces "MySQL" in every hint. */
  label?: string;
  /**
   * Where status variables live. TiDB keeps them in information_schema, not
   * performance_schema — reading the latter fails outright with "SELECT
   * command denied ... for table 'global_status'".
   */
  statusTable?: string;
  mode?: 'native' | 'estimated';
  /** TiDB: count PROCESSLIST instead of reading empty status tables. */
  tidb?: boolean;
}

export function makeMysqlDbaUtilities(variant: MysqlDbaVariant): DbaUtilityDialect {
  const statusTable = variant.statusTable ?? 'performance_schema.global_status';
  const base = probeSupport(HINTS);
  const support = (kind: DbaUtilityKind): DbaUtilitySupport => {
    const s = base(kind);
    return {
      mode: variant.mode ?? s.mode,
      query: s.query,
      hint: variant.tidb
        ? TIDB_HINTS[kind]
        : variant.label
          ? s.hint.split('MySQL').join(variant.label)
          : s.hint,
    };
  };
  return {
    id: variant.id,
    support,
    build(kind, opts: DbaProbeOptions): DbaUtilityQuery | { error: string } {
      switch (kind) {
        case 'pool':
          return { mode: opts.mode, params: [], sql: variant.tidb ? TIDB_POOL_SQL : mysqlPoolSql(statusTable) };
        case 'sessions':
          return { mode: opts.mode, params: [], sql: variant.tidb ? TIDB_SESSIONS_SQL : MYSQL_SESSIONS_SQL };
        case 'system':
          return {
            mode: opts.mode,
            params: [],
            sql: variant.tidb
              ? TIDB_SYSTEM_SQL
              : mysqlSystemSql(statusTable, ',\n  CAST(@@innodb_buffer_pool_instances AS SIGNED) AS innodb_buffer_pool_instances'),
          };
        case 'sizes':
          return { mode: opts.mode, params: [], sql: MYSQL_SIZES_SQL };
        default:
          return noProbe(kind);
      }
    },
  };
}

export const mysqlDbaUtilities = makeMysqlDbaUtilities({ id: 'mysql' });
