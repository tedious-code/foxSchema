/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server Configuration Inspector probe for POST /api/schema/server-config.
 *
 * Strictly read-only, bounded to SERVER_CONFIG_MAX_ROWS (2000), and every
 * sensitive parameter name or credential-bearing value is redacted server-side
 * before leaving the API.
 */
import { ConnectionFactory, type ConnectionOptions } from '@foxschema/db';
import { redactCredentials } from '../../platform/http/redact';

export const SERVER_CONFIG_MAX_ROWS = 2000;

export const SERVER_CONFIG_CATEGORIES = [
  'Memory',
  'Connections',
  'WAL & Replication',
  'Security & TLS',
  'Maintenance',
  'Logging & Audit',
  'Query & Planner',
  'Other',
] as const;

export type ServerConfigCategory = (typeof SERVER_CONFIG_CATEGORIES)[number];

/** Safe hardcoded allowlist of read-only SQLite PRAGMAs. */
export const SQLITE_CONFIG_PRAGMAS = [
  'journal_mode',
  'synchronous',
  'cache_size',
  'temp_store',
  'foreign_keys',
  'busy_timeout',
  'page_size',
  'auto_vacuum',
  'wal_autocheckpoint',
] as const;

type SqliteConfigPragma = (typeof SQLITE_CONFIG_PRAGMAS)[number];

const SQLITE_PRAGMA_META: Record<
  SqliteConfigPragma,
  { unit: string | null; description: string }
> = {
  journal_mode: { unit: null, description: 'SQLite transaction journal mode (e.g. delete, wal, memory).' },
  synchronous: { unit: null, description: 'Disk sync durability level (0=OFF, 1=NORMAL, 2=FULL, 3=EXTRA).' },
  cache_size: { unit: 'pages/KiB', description: 'Maximum database pages (positive) or KiB (negative) in memory cache.' },
  temp_store: { unit: null, description: 'Location for temporary tables and indices (0=DEFAULT, 1=FILE, 2=MEMORY).' },
  foreign_keys: { unit: null, description: 'Enforce foreign key constraints (0=OFF, 1=ON).' },
  busy_timeout: { unit: 'ms', description: 'Milliseconds to wait when a table is locked before returning SQLITE_BUSY.' },
  page_size: { unit: 'B', description: 'Database page size in bytes.' },
  auto_vacuum: { unit: null, description: 'Auto-vacuum mode (0=NONE, 1=FULL, 2=INCREMENTAL).' },
  wal_autocheckpoint: { unit: 'pages', description: 'WAL frame threshold for automatic checkpoints.' },
};

export interface ServerConfigParameter {
  name: string;
  value: string;
  defaultValue: string | null;
  unit: string | null;
  category: ServerConfigCategory;
  source: string | null;
  description: string | null;
  nonDefault: boolean;
  pendingRestart: boolean;
  redacted: boolean;
}

export interface ServerConfigProbeValue {
  dialect: string;
  supported: boolean;
  available: boolean;
  hint?: string;
  parameters: ServerConfigParameter[];
}

export interface ServerConfigProbeFailure {
  status: number;
  error: string;
}

export type ServerConfigProbeResult =
  | { ok: true; value: ServerConfigProbeValue }
  | { ok: false; failure: ServerConfigProbeFailure };

type ConfigDialectFamily =
  | 'postgres'
  | 'mysql'
  | 'sqlserver'
  | 'oracle'
  | 'db2'
  | 'clickhouse'
  | 'sqlite';

type ServerConfigQueryPlan =
  | {
      supported: true;
      family: Exclude<ConfigDialectFamily, 'sqlite'>;
      sql: string;
      fallbackSql?: string;
      /** Errors from `sql` that switch to `fallbackSql`; any error when absent. */
      fallbackOn?: RegExp;
      /**
       * A second read for the defaults `sql` cannot join to (TiDB: SHOW GLOBAL
       * VARIABLES has no default column). Optional: its failure leaves the
       * defaults unknown, it never fails the probe.
       */
      defaultsSql?: string;
    }
  | {
      supported: true;
      family: 'sqlite';
      pragmas: readonly SqliteConfigPragma[];
    }
  | {
      supported: false;
      hint: string;
    };

export const REDACTED_VALUE = '[REDACTED]';

const SENSITIVE_NAME_PATTERNS: readonly RegExp[] = [
  /password/i,
  /passwd/i,
  /secret/i,
  /token/i,
  /api_?key/i,
  /private_?key/i,
  /ssl_?key/i,
  /ssl_?passphrase/i,
  /encryption_?key/i,
  /keyring/i,
  /credential/i,
  /auth_?key/i,
  /master_?key/i,
  /cert_?file/i,
  /key_?file/i,
  /pgpass/i,
  /passfile/i,
  /primary_conninfo/i,
  /archive_command/i,
  /restore_command/i,
];

const URI_CREDENTIALS_RE = /[a-z][a-z0-9+.-]*:\/\/[^:/?#\s@]+:[^@\s]+@/i;
const INLINE_PASSWORD_KV_RE = /\b(?:password|passwd|pwd)\s*=\s*(?:'[^']*'|"[^"]*"|[^;,&\s"')]+)/i;

/** Returns true if the parameter name may contain credentials, keys, or secrets. */
export function isSensitiveConfigParamName(name: string): boolean {
  return SENSITIVE_NAME_PATTERNS.some((re) => re.test(name));
}

/** Returns true if a parameter value contains URI credentials or inline password assignments. */
export function containsSensitiveConfigValue(value: string | null | undefined): boolean {
  if (!value) return false;
  return URI_CREDENTIALS_RE.test(value) || INLINE_PASSWORD_KV_RE.test(value);
}

/** Classify a parameter into a clean DBA category using name and optional engine category. */
export function classifyConfigCategory(
  name: string,
  rawCategory?: string | null,
): ServerConfigCategory {
  const n = name.toLowerCase();
  const c = (rawCategory ?? '').toLowerCase();

  // Security & TLS first so sensitive/auth/ssl parameters are grouped cleanly
  if (
    /(?:^|_)(?:ssl|tls|password|passwd|auth|krb|ldap|scram|md5|encrypt|cipher|cert|key|secret|token|credential|keyring|pgpass|fips|hba|row_security|secure_transport|trust|clr_strict_security)/.test(
      n,
    ) ||
    /authentication|ssl|security/.test(c)
  ) {
    return 'Security & TLS';
  }

  // WAL & Replication
  if (
    /(?:^|_)(?:wal|checkpoint|archive|restore|synchronous|hot_standby|standby|replication|binlog|gtid|relay_log|sync_binlog|journal_mode|recovery|log_arch|max_slot|logical_decoding)/.test(
      n,
    ) ||
    /write-ahead log|replication/.test(c)
  ) {
    return 'WAL & Replication';
  }

  // Maintenance (vacuum, purge, statistics) — named for no single engine
  if (
    /(?:^|_)(?:autovacuum|vacuum|auto_vacuum|analyze|bgwriter|fillfactor|innodb_purge|innodb_flush|foreign_keys|maintenance|reorg|compact|auto_create_statistics|auto_update_statistics)/.test(
      n,
    ) ||
    /autovacuum|vacuum/.test(c)
  ) {
    return 'Maintenance';
  }

  // Logging & Audit
  if (
    /(?:^|_)(?:log_|logging|syslog|audit|slow_query|general_log|long_query_time|error_log|trace|debug|track_|stats_|performance_schema)/.test(
      n,
    ) ||
    /^log\b/.test(n) ||
    /reporting and logging|statistics/.test(c)
  ) {
    return 'Logging & Audit';
  }

  // Connections
  if (
    /(?:^|_)(?:max_connections|connection|connections|listen_addresses|port|tcp_keepalive|idle_in_transaction|wait_timeout|interactive_timeout|connect_timeout|thread_cache|busy_timeout|session|client_|remote_access|superuser_reserved|max_user_connections|net_)/.test(
      n,
    ) ||
    /connections and authentication|client connection/.test(c)
  ) {
    return 'Connections';
  }

  // Memory
  if (
    /(?:^|_)(?:mem|memory|buffer|buffers|cache|page_size|temp_store|sga_|pga_|heap|sort_buffer|tmp_table_size|work_mem|shared_buffers|effective_cache|min_server_memory|max_server_memory|innodb_buffer_pool)/.test(
      n,
    ) ||
    /memory|resource usage/.test(c)
  ) {
    return 'Memory';
  }

  // Query & Planner
  if (
    /(?:^|_)(?:enable_|random_page_cost|seq_page_cost|cpu_|join_|jit|parallel|statement_timeout|lock_timeout|optimizer|query_|cost_threshold|max_degree_of_parallelism|planner|cursor|default_statistics_target|max_execution_time|max_threads)/.test(
      n,
    ) ||
    /query tuning|planner/.test(c)
  ) {
    return 'Query & Planner';
  }

  return 'Other';
}

/** Build a strictly read-only, bounded server-config query plan for the given dialect. */
export function buildServerConfigQuery(dialect: string): ServerConfigQueryPlan {
  const d = (dialect || '').trim().toLowerCase();

  switch (d) {
    case 'postgres':
    case 'postgresql':
    case 'pg':
    case 'yugabytedb':
    case 'cockroachdb':
      return {
        supported: true,
        family: 'postgres',
        sql: `SELECT name, setting, unit, category, boot_val, source, pending_restart FROM pg_settings ORDER BY name LIMIT ${SERVER_CONFIG_MAX_ROWS}`,
        fallbackSql: 'SHOW ALL',
        fallbackOn: PG_SETTINGS_SHAPE_ERROR,
      };

    // SHOW GLOBAL VARIABLES has values only, so every default read "—" and no
    // row could be flagged. Each engine keeps the origin or default elsewhere;
    // SHOW GLOBAL VARIABLES stays as the fallback when that catalog is refused.
    case 'mysql':
      // variables_info.VARIABLE_SOURCE: COMPILED is the built-in default. MySQL
      // does not expose the compiled default of a changed variable.
      return {
        supported: true,
        family: 'mysql',
        sql: `SELECT g.VARIABLE_NAME AS Variable_name, g.VARIABLE_VALUE AS Value, i.VARIABLE_SOURCE AS source FROM performance_schema.global_variables g LEFT JOIN performance_schema.variables_info i ON i.VARIABLE_NAME = g.VARIABLE_NAME ORDER BY g.VARIABLE_NAME LIMIT ${SERVER_CONFIG_MAX_ROWS}`,
        fallbackSql: 'SHOW GLOBAL VARIABLES',
      };

    case 'mariadb':
      // SYSTEM_VARIABLES has the default and where the value came from;
      // performance_schema is off by default on MariaDB, so it is not used.
      return {
        supported: true,
        family: 'mysql',
        sql: `SELECT LOWER(VARIABLE_NAME) AS Variable_name, GLOBAL_VALUE AS Value, DEFAULT_VALUE AS default_value, GLOBAL_VALUE_ORIGIN AS source, VARIABLE_COMMENT AS description FROM information_schema.SYSTEM_VARIABLES WHERE VARIABLE_SCOPE <> 'SESSION ONLY' ORDER BY VARIABLE_NAME LIMIT ${SERVER_CONFIG_MAX_ROWS}`,
        fallbackSql: 'SHOW GLOBAL VARIABLES',
      };

    case 'tidb':
      return {
        supported: true,
        family: 'mysql',
        sql: 'SHOW GLOBAL VARIABLES',
        defaultsSql: 'SELECT VARIABLE_NAME AS name, DEFAULT_VALUE AS default_value FROM information_schema.variables_info',
      };

    case 'sqlserver':
    case 'mssql':
    case 'azuresql':
      return {
        supported: true,
        family: 'sqlserver',
        sql: `SELECT TOP (${SERVER_CONFIG_MAX_ROWS}) name, value_in_use, value, minimum, maximum, description, is_dynamic FROM sys.configurations ORDER BY name`,
      };

    case 'oracle':
      return {
        supported: true,
        family: 'oracle',
        sql: `SELECT NAME, VALUE, DISPLAY_VALUE, ISDEFAULT, DESCRIPTION FROM V$PARAMETER ORDER BY NAME FETCH FIRST ${SERVER_CONFIG_MAX_ROWS} ROWS ONLY`,
      };

    case 'db2':
      return {
        supported: true,
        family: 'db2',
        sql: `SELECT NAME, VALUE, VALUE_FLAGS, DEFERRED_VALUE FROM SYSIBMADM.DBCFG ORDER BY NAME FETCH FIRST ${SERVER_CONFIG_MAX_ROWS} ROWS ONLY`,
      };

    case 'clickhouse':
      return {
        supported: true,
        family: 'clickhouse',
        sql: `SELECT name, value, changed, description FROM system.settings ORDER BY name LIMIT ${SERVER_CONFIG_MAX_ROWS}`,
      };

    case 'sqlite':
      return {
        supported: true,
        family: 'sqlite',
        pragmas: SQLITE_CONFIG_PRAGMAS,
      };

    case 'duckdb':
      return {
        supported: false,
        hint: 'DuckDB server configuration inspection is not yet supported in Server Config Inspector.',
      };

    case 'redshift':
      return {
        supported: false,
        hint: 'Amazon Redshift server parameter inspection is not yet supported in Server Config Inspector.',
      };

    case 'redis':
    case 'mongodb':
      return {
        supported: false,
        hint: 'NoSQL engines (Redis, MongoDB) do not expose SQL server configuration catalogs in Server Config Inspector.',
      };

    default:
      return {
        supported: false,
        hint: `Server Configuration Inspector is not supported for dialect "${dialect || 'unknown'}".`,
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

function toStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function toBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v === 'true' || v === 't' || v === '1' || v === 'yes' || v === 'on';
  }
  return false;
}

const PG_SETTINGS_SHAPE_ERROR =
  /(?:column|relation|table)\s+["']?[\w.]+["']?\s+does not exist|pg_settings|boot_val|pending_restart/i;

/** Factor to a base unit (microseconds, bytes) for each unit pg_settings and CockroachDB print. */
const CONFIG_UNIT_FACTORS: Record<string, { dim: 'time' | 'bytes'; factor: number }> = {
  us: { dim: 'time', factor: 1 },
  ms: { dim: 'time', factor: 1_000 },
  s: { dim: 'time', factor: 1_000_000 },
  min: { dim: 'time', factor: 60_000_000 },
  h: { dim: 'time', factor: 3_600_000_000 },
  d: { dim: 'time', factor: 86_400_000_000 },
  b: { dim: 'bytes', factor: 1 },
  kb: { dim: 'bytes', factor: 1024 },
  mb: { dim: 'bytes', factor: 1024 ** 2 },
  gb: { dim: 'bytes', factor: 1024 ** 3 },
  tb: { dim: 'bytes', factor: 1024 ** 4 },
};

/**
 * Split `"-12.5 ms"` into `["-12.5", "ms"]` by scanning, not by a regex (the
 * security lint rejects the nested-quantifier pattern this needs). Null when
 * the text is not a number optionally followed by letters.
 */
function splitNumberAndUnit(text: string): [string, string] | null {
  const t = text.trim();
  let i = 0;
  if (t[i] === '-') i += 1;
  const digitsStart = i;
  while (i < t.length && t[i]! >= '0' && t[i]! <= '9') i += 1;
  if (i === digitsStart) return null;
  if (t[i] === '.') {
    const fracStart = ++i;
    while (i < t.length && t[i]! >= '0' && t[i]! <= '9') i += 1;
    if (i === fracStart) return null;
  }
  const num = t.slice(0, i);
  const rest = t.slice(i).trim();
  for (const ch of rest) {
    const c = ch.toLowerCase();
    if (c < 'a' || c > 'z') return null;
  }
  return [num, rest];
}

/** Parse a unit column such as `ms`, `kB` or `8kB` into a dimension and factor. */
function parseConfigUnit(unit: string | null | undefined): { dim: 'time' | 'bytes'; factor: number } | null {
  if (!unit) return null;
  // `8kB`: an optional whole multiplier, then the unit name.
  const parts = /^\d/.test(unit.trim()) ? splitNumberAndUnit(unit) : [null, unit.trim()];
  if (!parts || !parts[1] || (parts[0] !== null && parts[0].includes('.'))) return null;
  const base = CONFIG_UNIT_FACTORS[parts[1].toLowerCase()];
  if (!base) return null;
  return { dim: base.dim, factor: base.factor * (parts[0] ? Number(parts[0]) : 1) };
}

/** A value as a number in its base unit, or null when it is not a quantity. */
function configQuantity(
  value: string,
  unit: string | null | undefined,
): { dim: 'time' | 'bytes' | 'none'; amount: number; raw: number } | null {
  const m = splitNumberAndUnit(value);
  if (!m) return null;
  const n = Number(m[0]);
  if (!Number.isFinite(n)) return null;
  const own = m[1] ? parseConfigUnit(m[1]) : null;
  if (m[1] && !own) return null;
  const u = own ?? parseConfigUnit(unit);
  return u ? { dim: u.dim, amount: n * u.factor, raw: n } : { dim: 'none', amount: n, raw: n };
}

/**
 * Whether a setting equals its default, reading units: CockroachDB reports
 * `statement_timeout` as `0` with unit `ms` and its default as `0s`, which a
 * string compare called a change on every install.
 */
export function configValuesEqual(
  value: string,
  defaultValue: string,
  unit?: string | null,
): boolean {
  if (value === defaultValue) return true;
  const a = configQuantity(value, unit);
  const b = configQuantity(defaultValue, unit);
  if (!a || !b) return value.trim().toLowerCase() === defaultValue.trim().toLowerCase();
  if (a.dim === b.dim) return a.amount === b.amount;
  // A unitless setting against a default that names its unit (`2` vs `2ms`).
  if (a.dim === 'none' || b.dim === 'none') return a.raw === b.raw;
  return false;
}

/** Apply server-side secret redaction to a normalized parameter. */
export function redactServerConfigParameter(param: ServerConfigParameter): ServerConfigParameter {
  const descriptionSensitive = containsSensitiveConfigValue(param.description);
  const shouldRedact =
    param.redacted ||
    isSensitiveConfigParamName(param.name) ||
    containsSensitiveConfigValue(param.value) ||
    containsSensitiveConfigValue(param.defaultValue);

  if (!shouldRedact) {
    if (descriptionSensitive) {
      return {
        ...param,
        description: REDACTED_VALUE,
      };
    }
    return param.description !== null
      ? { ...param, description: redactCredentials(param.description) }
      : param;
  }

  return {
    ...param,
    value: REDACTED_VALUE,
    defaultValue: param.defaultValue !== null ? REDACTED_VALUE : null,
    description: param.description !== null ? REDACTED_VALUE : null,
    redacted: true,
  };
}

/**
 * Origins that mean "not set by anyone": MySQL's COMPILED, MariaDB's
 * COMPILE-TIME and AUTO (sized by the server at startup, e.g. back_log).
 */
const MYSQL_DEFAULT_ORIGINS = new Set(['COMPILED', 'COMPILE-TIME', 'AUTO']);

/**
 * Origins that only say "SET at runtime" (MySQL DYNAMIC, MariaDB SQL): a
 * session or the image often sets a variable to the value it already had
 * (autocommit=ON, foreign_key_checks=ON), so the origin alone is no change.
 */
const MYSQL_RUNTIME_ORIGINS = new Set(['DYNAMIC', 'SQL']);

/**
 * MySQL 8.4 built-in defaults for commonly set variables. MySQL exposes the
 * compiled default only while a variable is untouched (VARIABLE_SOURCE
 * COMPILED); once anything SETs it, this is the only way to tell.
 */
const MYSQL_BUILTIN_DEFAULTS: Record<string, string> = {
  autocommit: 'ON',
  foreign_key_checks: 'ON',
  unique_checks: 'ON',
  transaction_read_only: 'OFF',
  transaction_isolation: 'REPEATABLE-READ',
  cte_max_recursion_depth: '1000',
  max_connections: '151',
  max_execution_time: '0',
  max_allowed_packet: '67108864',
  wait_timeout: '28800',
  interactive_timeout: '28800',
  sql_safe_updates: 'OFF',
  sql_require_primary_key: 'OFF',
  sql_mode:
    'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION',
  time_zone: 'SYSTEM',
  skip_name_resolve: 'OFF',
  local_infile: 'OFF',
  read_only: 'OFF',
  super_read_only: 'OFF',
  event_scheduler: 'ON',
  general_log: 'OFF',
  slow_query_log: 'OFF',
  long_query_time: '10.000000',
  innodb_buffer_pool_size: '134217728',
  innodb_flush_log_at_trx_commit: '1',
  sync_binlog: '1',
  character_set_server: 'utf8mb4',
  collation_server: 'utf8mb4_0900_ai_ci',
  default_storage_engine: 'InnoDB',
};

/**
 * Non-default only on evidence: a known default the value differs from, or a
 * value placed by server config (my.cnf, command line, SET PERSIST) where no
 * default is known. A runtime SET with no known default is not flagged.
 */
function mysqlNonDefault(
  origin: string | null,
  builtIn: boolean,
  value: string,
  defaultValue: string | null,
): boolean {
  if (builtIn) return false;
  if (defaultValue !== null) return !configValuesEqual(value, defaultValue);
  if (origin === null) return false;
  return !MYSQL_RUNTIME_ORIGINS.has(origin.toUpperCase());
}

/** Normalize raw driver rows into sorted, bounded, redacted ServerConfigParameter entries. */
export function normalizeServerConfigRows(
  family: Exclude<ConfigDialectFamily, 'sqlite'>,
  rawRows: Record<string, unknown>[],
): ServerConfigParameter[] {
  const out: ServerConfigParameter[] = [];

  for (const r of rawRows) {
    if (out.length >= SERVER_CONFIG_MAX_ROWS) break;

    if (family === 'postgres') {
      const name = toStringOrNull(getColumn(r, 'name') ?? getColumn(r, 'variable'))?.trim();
      if (!name) continue;
      const value = toStringOrNull(getColumn(r, 'setting') ?? getColumn(r, 'value')) ?? '';
      const defaultValue = toStringOrNull(getColumn(r, 'boot_val'));
      const unit = toStringOrNull(getColumn(r, 'unit'));
      const rawCategory = toStringOrNull(getColumn(r, 'category'));
      const source = toStringOrNull(getColumn(r, 'source'));
      const description = toStringOrNull(getColumn(r, 'description'));
      const pendingRestart = toBoolean(getColumn(r, 'pending_restart'));
      const unitText = unit && unit.trim() ? unit.trim() : null;
      const differsFromDefault =
        defaultValue === null || !configValuesEqual(value, defaultValue, unitText);
      const nonDefault =
        source !== null
          ? source.toLowerCase() !== 'default' && differsFromDefault
          : defaultValue !== null && differsFromDefault;

      out.push(
        redactServerConfigParameter({
          name,
          value,
          defaultValue,
          unit: unitText,
          category: classifyConfigCategory(name, rawCategory),
          source,
          description,
          nonDefault,
          pendingRestart,
          redacted: false,
        }),
      );
      continue;
    }

    if (family === 'mysql') {
      const name = toStringOrNull(getColumn(r, 'Variable_name') ?? getColumn(r, 'name'))?.trim();
      if (!name) continue;
      const value = toStringOrNull(getColumn(r, 'Value') ?? getColumn(r, 'value')) ?? '';
      const origin = toStringOrNull(getColumn(r, 'source'))?.trim() || null;
      const reportedDefault = toStringOrNull(getColumn(r, 'default_value'));
      const description = toStringOrNull(getColumn(r, 'description'));
      const builtIn = origin !== null && MYSQL_DEFAULT_ORIGINS.has(origin.toUpperCase());
      // MySQL names only the origin: a COMPILED value is the default itself;
      // for a variable someone set, the built-in default comes from the table.
      const documentedDefault = MYSQL_BUILTIN_DEFAULTS[name.toLowerCase()] ?? null;
      const defaultValue = reportedDefault ?? (builtIn ? value : documentedDefault);
      const nonDefault = mysqlNonDefault(origin, builtIn, value, defaultValue);

      out.push(
        redactServerConfigParameter({
          name,
          value,
          defaultValue,
          unit: null,
          category: classifyConfigCategory(name),
          source: origin ? origin.toLowerCase() : 'global',
          description,
          nonDefault,
          pendingRestart: false,
          redacted: false,
        }),
      );
      continue;
    }

    if (family === 'sqlserver') {
      const name = toStringOrNull(getColumn(r, 'name'))?.trim();
      if (!name) continue;
      const inUse = toStringOrNull(getColumn(r, 'value_in_use'));
      const configured = toStringOrNull(getColumn(r, 'value'));
      const value = inUse ?? configured ?? '';
      const isDynamic = toBoolean(getColumn(r, 'is_dynamic'));
      const pendingRestart =
        inUse !== null && configured !== null && inUse !== configured && !isDynamic;
      const description = toStringOrNull(getColumn(r, 'description'));

      out.push(
        redactServerConfigParameter({
          name,
          value,
          defaultValue: null,
          unit: null,
          category: classifyConfigCategory(name),
          source: isDynamic ? 'dynamic' : 'static',
          description,
          nonDefault: inUse !== null && configured !== null && inUse !== configured,
          pendingRestart,
          redacted: false,
        }),
      );
      continue;
    }

    if (family === 'oracle') {
      const name = toStringOrNull(getColumn(r, 'NAME'))?.trim();
      if (!name) continue;
      const displayVal = toStringOrNull(getColumn(r, 'DISPLAY_VALUE'));
      const rawVal = toStringOrNull(getColumn(r, 'VALUE'));
      const value = displayVal ?? rawVal ?? '';
      const isDefaultRaw = toStringOrNull(getColumn(r, 'ISDEFAULT'));
      const nonDefault = isDefaultRaw !== null && isDefaultRaw.toUpperCase() === 'FALSE';
      const description = toStringOrNull(getColumn(r, 'DESCRIPTION'));

      out.push(
        redactServerConfigParameter({
          name,
          value,
          defaultValue: null,
          unit: null,
          category: classifyConfigCategory(name),
          source: isDefaultRaw ? (nonDefault ? 'modified' : 'default') : null,
          description,
          nonDefault,
          pendingRestart: false,
          redacted: false,
        }),
      );
      continue;
    }

    if (family === 'db2') {
      const name = toStringOrNull(getColumn(r, 'NAME'))?.trim();
      if (!name) continue;
      const value = toStringOrNull(getColumn(r, 'VALUE')) ?? '';
      const deferred = toStringOrNull(getColumn(r, 'DEFERRED_VALUE'));
      const flags = toStringOrNull(getColumn(r, 'VALUE_FLAGS'));
      const pendingRestart =
        deferred !== null && deferred.trim() !== '' && deferred !== value;

      out.push(
        redactServerConfigParameter({
          name,
          value,
          defaultValue: null,
          unit: null,
          category: classifyConfigCategory(name),
          source: flags && flags.trim() ? flags.trim() : null,
          description: null,
          nonDefault: pendingRestart,
          pendingRestart,
          redacted: false,
        }),
      );
      continue;
    }

    if (family === 'clickhouse') {
      const name = toStringOrNull(getColumn(r, 'name'))?.trim();
      if (!name) continue;
      const value = toStringOrNull(getColumn(r, 'value')) ?? '';
      const changed = toBoolean(getColumn(r, 'changed'));
      const description = toStringOrNull(getColumn(r, 'description'));

      out.push(
        redactServerConfigParameter({
          name,
          value,
          defaultValue: null,
          unit: null,
          category: classifyConfigCategory(name),
          source: changed ? 'changed' : 'default',
          description,
          nonDefault: changed,
          pendingRestart: false,
          redacted: false,
        }),
      );
    }
  }

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out.slice(0, SERVER_CONFIG_MAX_ROWS);
}

function unavailableHintForError(
  family: ConfigDialectFamily,
  rawMessage: string,
): string | null {
  if (family === 'postgres') {
    if (/permission denied|42501/i.test(rawMessage)) {
      return 'Grant SELECT on pg_settings (or pg_read_all_settings role) to inspect PostgreSQL server configuration.';
    }
  }

  if (family === 'mysql') {
    if (/Access denied|SELECT command denied|privilege/i.test(rawMessage)) {
      return 'Grant SHOW GLOBAL VARIABLES access to inspect MySQL / MariaDB / TiDB server configuration.';
    }
  }

  if (family === 'sqlserver') {
    if (/VIEW SERVER STATE|permission was denied|sys\.configurations/i.test(rawMessage)) {
      return 'Grant VIEW SERVER STATE (or SELECT on sys.configurations) to inspect SQL Server configuration.';
    }
  }

  if (family === 'oracle') {
    if (/ORA-00942|table or view does not exist|ORA-01031|insufficient privileges/i.test(rawMessage)) {
      return 'Grant SELECT ON V_$PARAMETER (or SELECT_CATALOG_ROLE) to inspect Oracle server parameters.';
    }
  }

  if (family === 'db2') {
    if (/SQL0551N|SQL0552N|not authorized|privilege/i.test(rawMessage)) {
      return 'Grant SELECT on SYSIBMADM.DBCFG (or SYSMON / DATAACCESS authority) to inspect Db2 database configuration.';
    }
  }

  if (family === 'clickhouse') {
    if (/UNKNOWN_TABLE|ACCESS_DENIED|Not enough privileges/i.test(rawMessage)) {
      return 'Grant SELECT on system.settings to inspect ClickHouse server configuration.';
    }
  }

  return null;
}

/**
 * Attach `default_value` to each row from a separate defaults read. TiDB
 * reports an empty default for instance-scoped variables it sets from its
 * config file, so an empty default is unknown there, not "empty".
 */
async function withReportedDefaults(
  opts: { dialect: string; option: ConnectionOptions },
  sql: string,
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  let defaults: Record<string, unknown>[];
  try {
    defaults = await ConnectionFactory.executeQuery<Record<string, unknown>>(
      opts.dialect,
      opts.option,
      sql,
      [],
    );
  } catch {
    return rows;
  }
  const byName = new Map<string, string>();
  for (const d of defaults) {
    const name = toStringOrNull(getColumn(d, 'name'))?.trim().toLowerCase();
    const value = toStringOrNull(getColumn(d, 'default_value'));
    if (name && value !== null && value !== '') byName.set(name, value);
  }
  return rows.map((r) => {
    const name = toStringOrNull(getColumn(r, 'Variable_name') ?? getColumn(r, 'name'))
      ?.trim()
      .toLowerCase();
    const def = name ? byName.get(name) : undefined;
    return def === undefined ? r : { ...r, default_value: def };
  });
}

export async function probeServerConfig(opts: {
  dialect: string;
  option: ConnectionOptions;
}): Promise<ServerConfigProbeResult> {
  const plan = buildServerConfigQuery(opts.dialect);

  if (!plan.supported) {
    return {
      ok: true,
      value: {
        dialect: opts.dialect,
        supported: false,
        available: false,
        hint: plan.hint,
        parameters: [],
      },
    };
  }

  try {
    if (plan.family === 'sqlite') {
      const parameters: ServerConfigParameter[] = [];
      for (const pragma of plan.pragmas) {
        const rows = await ConnectionFactory.executeQuery<Record<string, unknown>>(
          opts.dialect,
          opts.option,
          `PRAGMA ${pragma}`,
          [],
        );
        const first = rows[0];
        if (!first) continue;
        const rawVal = getColumn(first, pragma) ?? Object.values(first)[0];
        const value = toStringOrNull(rawVal) ?? '';
        const meta = SQLITE_PRAGMA_META[pragma];
        parameters.push(
          redactServerConfigParameter({
            name: pragma,
            value,
            defaultValue: null,
            unit: meta.unit,
            category: classifyConfigCategory(pragma),
            source: 'pragma',
            description: meta.description,
            nonDefault: false,
            pendingRestart: false,
            redacted: false,
          }),
        );
      }
      parameters.sort((a, b) => a.name.localeCompare(b.name));
      return {
        ok: true,
        value: {
          dialect: opts.dialect,
          supported: true,
          available: true,
          parameters,
        },
      };
    }

    let raw: Record<string, unknown>[];
    try {
      raw = await ConnectionFactory.executeQuery<Record<string, unknown>>(
        opts.dialect,
        opts.option,
        plan.sql,
        [],
      );
    } catch (firstError: unknown) {
      const firstMsg = firstError instanceof Error ? firstError.message : String(firstError);
      if (plan.fallbackSql && (!plan.fallbackOn || plan.fallbackOn.test(firstMsg))) {
        raw = await ConnectionFactory.executeQuery<Record<string, unknown>>(
          opts.dialect,
          opts.option,
          plan.fallbackSql,
          [],
        );
      } else {
        throw firstError;
      }
    }

    if (plan.defaultsSql) {
      raw = await withReportedDefaults(opts, plan.defaultsSql, raw);
    }

    return {
      ok: true,
      value: {
        dialect: opts.dialect,
        supported: true,
        available: true,
        parameters: normalizeServerConfigRows(plan.family, raw),
      },
    };
  } catch (error: unknown) {
    const rawMessage =
      error instanceof Error ? error.message : 'Server configuration probe failed';
    const hint = unavailableHintForError(plan.family, rawMessage);
    if (hint) {
      return {
        ok: true,
        value: {
          dialect: opts.dialect,
          supported: true,
          available: false,
          hint,
          parameters: [],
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
