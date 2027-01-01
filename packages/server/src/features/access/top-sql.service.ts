/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Slow Query / Top-SQL Profiler probe for POST /api/schema/top-sql.
 *
 * Strictly read-only, bounded by LIMIT / FETCH FIRST / TOP (1..100), and every
 * returned SQL digest is passed through redactSqlText() before leaving the API.
 */
import { ConnectionFactory, type ConnectionOptions } from '@foxschema/db';
import { redactSqlText, TRACE_MAX_TEXT_CHARS } from '@foxschema/features';
import { quoteSqlIdentifier } from '@foxschema/sql';
import { redactCredentials } from '../../platform/http/redact';

export const TOP_SQL_SORT_OPTIONS = ['totalTime', 'meanTime', 'calls', 'rows'] as const;
export type TopSqlSortBy = (typeof TOP_SQL_SORT_OPTIONS)[number];

export const TOP_SQL_DEFAULT_LIMIT = 50;
export const TOP_SQL_MIN_LIMIT = 1;
export const TOP_SQL_MAX_LIMIT = 100;

export interface TopSqlRow {
  id: string;
  query: string;
  calls: number;
  totalTimeMs: number;
  meanTimeMs: number;
  rows: number | null;
  sharedBlksRead: number | null;
  tempBlksWritten: number | null;
}

export interface TopSqlProbeValue {
  dialect: string;
  supported: boolean;
  available: boolean;
  hint?: string;
  sortBy: TopSqlSortBy;
  limit: number;
  rows: TopSqlRow[];
}

export interface TopSqlProbeFailure {
  status: number;
  error: string;
}

export type TopSqlProbeResult =
  | { ok: true; value: TopSqlProbeValue }
  | { ok: false; failure: TopSqlProbeFailure };

type TopSqlQueryPlan =
  | {
      supported: true;
      family: 'postgres' | 'mysql' | 'tidb' | 'sqlserver' | 'oracle' | 'db2' | 'clickhouse';
      sql: string;
      fallbackSql?: string;
    }
  | {
      supported: false;
      hint: string;
    };

export function isTopSqlSortBy(value: unknown): value is TopSqlSortBy {
  return typeof value === 'string' && (TOP_SQL_SORT_OPTIONS as readonly string[]).includes(value);
}

/** Clamp limit strictly to 1..100, defaulting to 50 for missing or non-finite values. */
export function clampTopSqlLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return TOP_SQL_DEFAULT_LIMIT;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return TOP_SQL_DEFAULT_LIMIT;
  return Math.max(TOP_SQL_MIN_LIMIT, Math.min(TOP_SQL_MAX_LIMIT, Math.trunc(parsed)));
}

const PG_ORDER_MODERN: Record<TopSqlSortBy, string> = {
  totalTime: 'total_exec_time',
  meanTime: 'mean_exec_time',
  calls: 'calls',
  rows: 'rows',
};

const PG_ORDER_LEGACY: Record<TopSqlSortBy, string> = {
  totalTime: 'total_time',
  meanTime: 'mean_time',
  calls: 'calls',
  rows: 'rows',
};

const MYSQL_ORDER: Record<TopSqlSortBy, string> = {
  totalTime: 'SUM_TIMER_WAIT',
  meanTime: 'AVG_TIMER_WAIT',
  calls: 'COUNT_STAR',
  rows: '(SUM_ROWS_SENT + SUM_ROWS_EXAMINED)',
};

/**
 * TiDB's STATEMENTS_SUMMARY keeps per-execution averages, not MySQL's SUM_*
 * row counters (there is no SUM_AFFECTED_ROWS). Rows processed is the
 * MySQL-family "examined + written" total: keys the coprocessor processed plus
 * rows affected, times executions.
 */
const TIDB_ROWS = 'ROUND((AVG_PROCESSED_KEYS + AVG_AFFECTED_ROWS) * EXEC_COUNT)';

const TIDB_ORDER: Record<TopSqlSortBy, string> = {
  totalTime: 'SUM_LATENCY',
  meanTime: 'AVG_LATENCY',
  calls: 'EXEC_COUNT',
  rows: TIDB_ROWS,
};

const MSSQL_ORDER: Record<TopSqlSortBy, string> = {
  totalTime: 'qs.total_elapsed_time',
  meanTime: '(qs.total_elapsed_time / NULLIF(qs.execution_count, 0))',
  calls: 'qs.execution_count',
  rows: 'qs.total_rows',
};

const ORACLE_ORDER: Record<TopSqlSortBy, string> = {
  totalTime: 'ELAPSED_TIME',
  meanTime: '(ELAPSED_TIME / NULLIF(EXECUTIONS, 0))',
  calls: 'EXECUTIONS',
  rows: 'ROWS_PROCESSED',
};

const DB2_ORDER: Record<TopSqlSortBy, string> = {
  totalTime: 'TOTAL_ACT_TIME',
  meanTime: 'CASE WHEN NUM_EXECUTIONS > 0 THEN DOUBLE(TOTAL_ACT_TIME) / NUM_EXECUTIONS ELSE 0 END',
  calls: 'NUM_EXECUTIONS',
  rows: 'ROWS_READ',
};

const CLICKHOUSE_ORDER: Record<TopSqlSortBy, string> = {
  totalTime: 'total_time_ms',
  meanTime: 'mean_time_ms',
  calls: 'calls',
  rows: 'rows_processed',
};

/** The schema pg_stat_statements was created in. No row: not in this database. */
const PG_STAT_STATEMENTS_SCHEMA_SQL = `SELECT n.nspname AS schema_name
FROM pg_catalog.pg_extension e
JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
WHERE e.extname = 'pg_stat_statements'`;

const PG_STAT_STATEMENTS_HINT =
  "Enable the pg_stat_statements extension (shared_preload_libraries = 'pg_stat_statements' and CREATE EXTENSION pg_stat_statements) to view historical query digests.";

/**
 * Build a strictly read-only, bounded Top-SQL query for the given dialect.
 *
 * `pgStatSchema` is where pg_stat_statements lives. The view is always
 * qualified: a pooled connection keeps the search_path the SQL editor or a
 * migration last set on it, so the bare name may not resolve.
 */
export function buildTopSqlQuery(
  dialect: string,
  sortBy: TopSqlSortBy,
  rawLimit: number,
  pgStatSchema = 'public',
): TopSqlQueryPlan {
  const limit = clampTopSqlLimit(rawLimit);
  const d = (dialect || '').trim().toLowerCase();

  switch (d) {
    case 'postgres':
    case 'postgresql':
    case 'pg':
    case 'yugabytedb': {
      const modernOrder = PG_ORDER_MODERN[sortBy];
      const legacyOrder = PG_ORDER_LEGACY[sortBy];
      const view = `${quoteSqlIdentifier(pgStatSchema, d)}.pg_stat_statements`;
      return {
        supported: true,
        family: 'postgres',
        sql: `SELECT
  query,
  calls,
  total_exec_time AS total_time_ms,
  mean_exec_time AS mean_time_ms,
  rows AS rows_processed,
  shared_blks_read,
  temp_blks_written
FROM ${view}
WHERE query IS NOT NULL
ORDER BY ${modernOrder} DESC
LIMIT ${limit}`,
        fallbackSql: `SELECT
  query,
  calls,
  total_time AS total_time_ms,
  mean_time AS mean_time_ms,
  rows AS rows_processed,
  shared_blks_read,
  temp_blks_written
FROM ${view}
WHERE query IS NOT NULL
ORDER BY ${legacyOrder} DESC
LIMIT ${limit}`,
      };
    }

    case 'mysql':
    case 'mariadb': {
      const order = MYSQL_ORDER[sortBy];
      return {
        supported: true,
        family: 'mysql',
        sql: `SELECT
  DIGEST_TEXT AS query,
  COUNT_STAR AS calls,
  ROUND(SUM_TIMER_WAIT / 1000000000, 3) AS total_time_ms,
  ROUND(AVG_TIMER_WAIT / 1000000000, 3) AS mean_time_ms,
  (SUM_ROWS_SENT + SUM_ROWS_EXAMINED) AS rows_processed,
  NULL AS shared_blks_read,
  SUM_CREATED_TMP_DISK_TABLES AS temp_blks_written
FROM performance_schema.events_statements_summary_by_digest
WHERE DIGEST_TEXT IS NOT NULL
ORDER BY ${order} DESC
LIMIT ${limit}`,
      };
    }

    case 'tidb': {
      const order = TIDB_ORDER[sortBy];
      return {
        supported: true,
        family: 'tidb',
        sql: `SELECT
  DIGEST_TEXT AS query,
  EXEC_COUNT AS calls,
  ROUND(SUM_LATENCY / 1000000, 3) AS total_time_ms,
  ROUND(AVG_LATENCY / 1000000, 3) AS mean_time_ms,
  ${TIDB_ROWS} AS rows_processed,
  NULL AS shared_blks_read,
  NULL AS temp_blks_written
FROM INFORMATION_SCHEMA.STATEMENTS_SUMMARY
WHERE DIGEST_TEXT IS NOT NULL
ORDER BY ${order} DESC
LIMIT ${limit}`,
      };
    }

    case 'sqlserver':
    case 'mssql':
    case 'azuresql': {
      const order = MSSQL_ORDER[sortBy];
      return {
        supported: true,
        family: 'sqlserver',
        sql: `SELECT TOP (${limit})
  SUBSTRING(
    st.text,
    CASE WHEN qs.statement_start_offset >= 0 THEN (qs.statement_start_offset / 2) + 1 ELSE 1 END,
    CASE
      WHEN qs.statement_end_offset = -1
        OR qs.statement_start_offset < 0
        OR qs.statement_end_offset < qs.statement_start_offset
      THEN (DATALENGTH(st.text) / 2) + 1
      ELSE ((qs.statement_end_offset - qs.statement_start_offset) / 2) + 1
    END
  ) AS query,
  qs.execution_count AS calls,
  CAST(qs.total_elapsed_time / 1000.0 AS FLOAT) AS total_time_ms,
  CAST((qs.total_elapsed_time / NULLIF(qs.execution_count, 0)) / 1000.0 AS FLOAT) AS mean_time_ms,
  qs.total_rows AS rows_processed,
  qs.total_logical_reads AS shared_blks_read,
  NULL AS temp_blks_written
FROM sys.dm_exec_query_stats AS qs
CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) AS st
WHERE st.text IS NOT NULL
ORDER BY ${order} DESC`,
      };
    }

    case 'oracle': {
      const order = ORACLE_ORDER[sortBy];
      return {
        supported: true,
        family: 'oracle',
        sql: `SELECT * FROM (
  SELECT
    SQL_TEXT AS query,
    EXECUTIONS AS calls,
    ROUND(ELAPSED_TIME / 1000.0, 3) AS total_time_ms,
    ROUND(ELAPSED_TIME / NULLIF(EXECUTIONS, 0) / 1000.0, 3) AS mean_time_ms,
    ROWS_PROCESSED AS rows_processed,
    BUFFER_GETS AS shared_blks_read,
    NULL AS temp_blks_written
  FROM V$SQLSTATS
  WHERE SQL_TEXT IS NOT NULL
  ORDER BY ${order} DESC NULLS LAST
)
FETCH FIRST ${limit} ROWS ONLY`,
      };
    }

    case 'db2': {
      const order = DB2_ORDER[sortBy];
      return {
        supported: true,
        family: 'db2',
        sql: `SELECT
  STMT_TEXT AS query,
  NUM_EXECUTIONS AS calls,
  TOTAL_ACT_TIME AS total_time_ms,
  CASE WHEN NUM_EXECUTIONS > 0 THEN DOUBLE(TOTAL_ACT_TIME) / NUM_EXECUTIONS ELSE 0 END AS mean_time_ms,
  ROWS_READ AS rows_processed,
  NULL AS shared_blks_read,
  NULL AS temp_blks_written
FROM TABLE(MON_GET_PKG_CACHE_STMT(NULL, NULL, NULL, -2)) AS t
WHERE STMT_TEXT IS NOT NULL
ORDER BY ${order} DESC
FETCH FIRST ${limit} ROWS ONLY`,
      };
    }

    case 'clickhouse': {
      const order = CLICKHOUSE_ORDER[sortBy];
      return {
        supported: true,
        family: 'clickhouse',
        sql: `SELECT
  toString(normalized_query_hash) AS digest_id,
  any(query) AS query,
  count() AS calls,
  sum(query_duration_ms) AS total_time_ms,
  avg(query_duration_ms) AS mean_time_ms,
  sum(read_rows) AS rows_processed,
  NULL AS shared_blks_read,
  NULL AS temp_blks_written
FROM system.query_log
WHERE type = 'QueryFinish'
GROUP BY normalized_query_hash
ORDER BY ${order} DESC
LIMIT ${limit}`,
      };
    }

    case 'sqlite':
    case 'duckdb':
      return {
        supported: false,
        hint: 'Embedded engines (SQLite, DuckDB) do not maintain a server-side query digest cache. Use SQL Tracer (Fox activity) to inspect statements executed from FoxSchema.',
      };

    case 'cockroachdb':
      return {
        supported: false,
        hint: 'CockroachDB historical statement digests are not yet supported in Top-SQL Profiler.',
      };

    case 'redshift':
      return {
        supported: false,
        hint: 'Amazon Redshift historical query digests are not yet supported in Top-SQL Profiler.',
      };

    case 'redis':
    case 'mongodb':
      return {
        supported: false,
        hint: 'NoSQL engines (Redis, MongoDB) do not expose SQL statement digest views.',
      };

    default:
      return {
        supported: false,
        hint: `Top-SQL Profiler is not supported for dialect "${dialect || 'unknown'}".`,
      };
  }
}

function getColumn(row: Record<string, unknown>, name: string): unknown {
  if (name in row) return row[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(row)) {
    if (key.toLowerCase() === lower) return row[key];
  }
  return undefined;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = toFiniteNumber(value, Number.NaN);
  return Number.isFinite(n) ? n : null;
}

function sanitizeDigest(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim();
  const redacted = redactSqlText(text);
  return redacted.length > TRACE_MAX_TEXT_CHARS
    ? `${redacted.slice(0, TRACE_MAX_TEXT_CHARS)}…`
    : redacted;
}

/** Normalize raw driver rows and redact any secrets from SQL text. */
export function normalizeTopSqlRows(rawRows: Record<string, unknown>[]): TopSqlRow[] {
  const rows: TopSqlRow[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i]!;
    const query = sanitizeDigest(getColumn(r, 'query'));
    if (!query) continue;
    const digestId = getColumn(r, 'digest_id');
    const id =
      typeof digestId === 'string' && digestId.trim()
        ? digestId.trim()
        : `q-${i + 1}`;
    const calls = Math.max(0, Math.round(toFiniteNumber(getColumn(r, 'calls'), 0)));
    const totalTimeMs = Math.max(0, toFiniteNumber(getColumn(r, 'total_time_ms'), 0));
    const meanRaw = toNullableNumber(getColumn(r, 'mean_time_ms'));
    const meanTimeMs =
      meanRaw !== null
        ? Math.max(0, meanRaw)
        : calls > 0
          ? totalTimeMs / calls
          : 0;
    const rowsProcessed = toNullableNumber(getColumn(r, 'rows_processed'));
    const sharedBlksRead = toNullableNumber(getColumn(r, 'shared_blks_read'));
    const tempBlksWritten = toNullableNumber(getColumn(r, 'temp_blks_written'));

    rows.push({
      id,
      query,
      calls,
      totalTimeMs,
      meanTimeMs,
      rows: rowsProcessed,
      sharedBlksRead,
      tempBlksWritten,
    });
  }
  return rows;
}

function unavailableHintForError(
  family: 'postgres' | 'mysql' | 'tidb' | 'sqlserver' | 'oracle' | 'db2' | 'clickhouse',
  rawMessage: string,
): string | null {
  if (family === 'postgres') {
    if (
      /pg_stat_statements/i.test(rawMessage) &&
      (/does not exist|shared_preload_libraries|must be loaded|42P01|55000/i.test(rawMessage))
    ) {
      return PG_STAT_STATEMENTS_HINT;
    }
    if (/permission denied|42501/i.test(rawMessage)) {
      return 'Grant pg_read_all_stats (GRANT pg_read_all_stats TO <user>;) to view pg_stat_statements query digests.';
    }
  }

  if (family === 'mysql') {
    if (
      /performance_schema|events_statements_summary_by_digest|SELECT command denied|doesn't exist|Unknown database|Access denied/i.test(
        rawMessage,
      )
    ) {
      return 'Enable performance_schema (performance_schema = ON) and grant SELECT on performance_schema.events_statements_summary_by_digest to view query digests.';
    }
  }

  if (family === 'tidb') {
    if (
      /STATEMENTS_SUMMARY|tidb_enable_stmt_summary|SELECT command denied|doesn't exist|Unknown table|Access denied/i.test(
        rawMessage,
      )
    ) {
      return 'Enable TiDB Statement Summary (SET GLOBAL tidb_enable_stmt_summary = ON;) and grant PROCESS / SELECT on INFORMATION_SCHEMA.STATEMENTS_SUMMARY to view query digests.';
    }
  }

  if (family === 'sqlserver') {
    if (/VIEW SERVER STATE|VIEW DATABASE PERFORMANCE STATE|permission was denied/i.test(rawMessage)) {
      return 'Grant VIEW SERVER STATE (or VIEW DATABASE PERFORMANCE STATE on Azure SQL) to inspect sys.dm_exec_query_stats.';
    }
  }

  if (family === 'oracle') {
    if (/ORA-00942|table or view does not exist|ORA-01031|insufficient privileges/i.test(rawMessage)) {
      return 'Grant SELECT ON V_$SQLSTATS (or SELECT_CATALOG_ROLE) to inspect Oracle SQL statistics.';
    }
  }

  if (family === 'db2') {
    if (/SQL0551N|SQL0552N|not authorized|privilege/i.test(rawMessage)) {
      return 'Grant EXECUTE on MON_GET_PKG_CACHE_STMT (or SYSMON / DATAACCESS authority) to inspect Db2 package cache digests.';
    }
  }

  if (family === 'clickhouse') {
    if (/UNKNOWN_TABLE|query_log|ACCESS_DENIED|Not enough privileges/i.test(rawMessage)) {
      return 'Enable system.query_log and grant SELECT on system.query_log to inspect ClickHouse query digests.';
    }
  }

  return null;
}

export const MYSQL_DIGEST_STATE_SQL =
  "SELECT @@performance_schema AS ps, (SELECT ENABLED FROM performance_schema.setup_consumers WHERE NAME = 'statements_digest') AS digest";

/**
 * Why a MySQL / MariaDB digest table is empty, as a hint naming what to turn
 * on, or null when recording is on (the server simply has no digests yet).
 */
async function mysqlDigestOffHint(dialect: string, option: ConnectionOptions): Promise<string | null> {
  let state: Record<string, unknown> | undefined;
  try {
    [state] = await ConnectionFactory.executeQuery<Record<string, unknown>>(
      dialect,
      option,
      MYSQL_DIGEST_STATE_SQL,
      [],
    );
  } catch {
    return null;
  }
  if (!state) return null;
  const engine = dialect.trim().toLowerCase() === 'mariadb' ? 'MariaDB' : 'MySQL';
  const ps = String(getColumn(state, 'ps') ?? '').trim().toLowerCase();
  if (ps === '0' || ps === 'off') {
    return `performance_schema is OFF on this ${engine} server${engine === 'MariaDB' ? ' (the MariaDB default)' : ''}, so no statement digests are recorded. Add performance_schema = ON under [mysqld] in the server config and restart ${engine} — it cannot be turned on at runtime.`;
  }
  const digest = String(getColumn(state, 'digest') ?? '').trim().toUpperCase();
  if (digest === 'NO') {
    return "The statements_digest consumer is disabled, so no statement digests are recorded. Enable it with UPDATE performance_schema.setup_consumers SET ENABLED = 'YES' WHERE NAME = 'statements_digest';";
  }
  return null;
}

export async function probeTopSql(opts: {
  dialect: string;
  option: ConnectionOptions;
  sortBy?: TopSqlSortBy;
  limit?: number;
}): Promise<TopSqlProbeResult> {
  const sortBy: TopSqlSortBy = isTopSqlSortBy(opts.sortBy) ? opts.sortBy : 'totalTime';
  const limit = clampTopSqlLimit(opts.limit);
  const plan = buildTopSqlQuery(opts.dialect, sortBy, limit);

  if (!plan.supported) {
    return {
      ok: true,
      value: {
        dialect: opts.dialect,
        supported: false,
        available: false,
        hint: plan.hint,
        sortBy,
        limit,
        rows: [],
      },
    };
  }

  try {
    let query: { sql: string; fallbackSql?: string } = plan;
    if (plan.family === 'postgres') {
      const [extension] = await ConnectionFactory.executeQuery<Record<string, unknown>>(
        opts.dialect,
        opts.option,
        PG_STAT_STATEMENTS_SCHEMA_SQL,
        [],
      );
      const schema = extension && getColumn(extension, 'schema_name');
      if (!schema) {
        return {
          ok: true,
          value: {
            dialect: opts.dialect,
            supported: true,
            available: false,
            hint: PG_STAT_STATEMENTS_HINT,
            sortBy,
            limit,
            rows: [],
          },
        };
      }
      const located = buildTopSqlQuery(opts.dialect, sortBy, limit, String(schema));
      if (located.supported) query = located;
    }

    let raw: Record<string, unknown>[];
    try {
      raw = await ConnectionFactory.executeQuery<Record<string, unknown>>(
        opts.dialect,
        opts.option,
        query.sql,
        [],
      );
    } catch (firstError: unknown) {
      const firstMsg = firstError instanceof Error ? firstError.message : String(firstError);
      if (
        query.fallbackSql &&
        /column\s+["']?(?:total|mean)_exec_time["']?\s+does not exist/i.test(firstMsg)
      ) {
        raw = await ConnectionFactory.executeQuery<Record<string, unknown>>(
          opts.dialect,
          opts.option,
          query.fallbackSql,
          [],
        );
      } else {
        throw firstError;
      }
    }

    const rows = normalizeTopSqlRows(raw);
    // An empty digest table is not "no queries yet" when nothing is recording:
    // MariaDB ships with performance_schema OFF, and the table is still there,
    // just empty — so the panel said nothing about why it was blank.
    const offHint =
      plan.family === 'mysql' && rows.length === 0
        ? await mysqlDigestOffHint(opts.dialect, opts.option)
        : null;
    if (offHint) {
      return {
        ok: true,
        value: {
          dialect: opts.dialect,
          supported: true,
          available: false,
          hint: offHint,
          sortBy,
          limit,
          rows: [],
        },
      };
    }

    return {
      ok: true,
      value: {
        dialect: opts.dialect,
        supported: true,
        available: true,
        sortBy,
        limit,
        rows,
      },
    };
  } catch (error: unknown) {
    const rawMessage = error instanceof Error ? error.message : 'Top-SQL probe failed';
    const hint = unavailableHintForError(plan.family, rawMessage);
    if (hint) {
      return {
        ok: true,
        value: {
          dialect: opts.dialect,
          supported: true,
          available: false,
          hint,
          sortBy,
          limit,
          rows: [],
        },
      };
    }
    return {
      ok: false,
      failure: {
        status: 500,
        error: redactCredentials(rawMessage),
      },
    };
  }
}
