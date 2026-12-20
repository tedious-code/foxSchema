/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionFactory } from '@foxschema/db';
import {
  buildServerConfigQuery,
  classifyConfigCategory,
  configValuesEqual,
  isSensitiveConfigParamName,
  normalizeServerConfigRows,
  probeServerConfig,
  REDACTED_VALUE,
  SERVER_CONFIG_CATEGORIES,
  SQLITE_CONFIG_PRAGMAS,
} from './server-config.service';

describe('server-config.service', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('isSensitiveConfigParamName', () => {
    it.each([
      'ssl_key_file',
      'ssl_passphrase_command',
      'archive_command',
      'restore_command',
      'keyring_file_data',
      'master_key_id',
      'pgpass_file',
      'passfile',
      'primary_conninfo',
      'ldap_bind_password',
      'oauth_token',
      'external_api_key',
      'encryption_key',
      'ssl_cert_file',
      'private_key_path',
      'auth_key',
      'db_credential',
      'client_secret',
    ])('flags sensitive parameter %s for redaction', (name) => {
      expect(isSensitiveConfigParamName(name)).toBe(true);
    });

    it.each([
      'shared_buffers',
      'max_connections',
      'work_mem',
      'journal_mode',
      'innodb_buffer_pool_size',
      'random_page_cost',
    ])('does not flag ordinary parameter %s', (name) => {
      expect(isSensitiveConfigParamName(name)).toBe(false);
    });
  });

  describe('classifyConfigCategory', () => {
    it('classifies representative parameters across DBA categories', () => {
      expect(classifyConfigCategory('shared_buffers')).toBe('Memory');
      expect(classifyConfigCategory('max_connections')).toBe('Connections');
      expect(classifyConfigCategory('wal_level')).toBe('WAL & Replication');
      expect(classifyConfigCategory('journal_mode')).toBe('WAL & Replication');
      expect(classifyConfigCategory('ssl_min_protocol_version')).toBe('Security & TLS');
      expect(classifyConfigCategory('autovacuum_naptime')).toBe('Maintenance');
      expect(classifyConfigCategory('log_min_duration_statement')).toBe('Logging & Audit');
      expect(classifyConfigCategory('random_page_cost')).toBe('Query & Planner');
      expect(classifyConfigCategory('timezone')).toBe('Other');
    });
  });

  describe('buildServerConfigQuery', () => {
    it.each([
      ['postgres', 'pg_settings', 'LIMIT 2000'],
      ['yugabytedb', 'pg_settings', 'LIMIT 2000'],
      ['cockroachdb', 'pg_settings', 'LIMIT 2000'],
      ['mysql', 'performance_schema.variables_info', 'LIMIT 2000'],
      ['mariadb', 'information_schema.SYSTEM_VARIABLES', 'LIMIT 2000'],
      ['tidb', 'SHOW GLOBAL VARIABLES', 'SHOW GLOBAL VARIABLES'],
      ['sqlserver', 'sys.configurations', 'TOP (2000)'],
      ['azuresql', 'sys.configurations', 'TOP (2000)'],
      ['oracle', 'V$PARAMETER', 'FETCH FIRST 2000 ROWS ONLY'],
      ['db2', 'SYSIBMADM.DBCFG', 'FETCH FIRST 2000 ROWS ONLY'],
      ['clickhouse', 'system.settings', 'LIMIT 2000'],
    ])('builds a read-only bounded query for %s', (dialect, expectedSource, expectedBound) => {
      const plan = buildServerConfigQuery(dialect);
      expect(plan.supported).toBe(true);
      if (!plan.supported || plan.family === 'sqlite') return;
      expect(plan.sql).toContain(expectedSource);
      expect(plan.sql).toContain(expectedBound);
    });

    it('uses the hardcoded PRAGMA allowlist for SQLite', () => {
      const plan = buildServerConfigQuery('sqlite');
      expect(plan.supported).toBe(true);
      if (!plan.supported || plan.family !== 'sqlite') return;
      expect(plan.pragmas).toEqual(SQLITE_CONFIG_PRAGMAS);
    });
  });

  describe('normalizeServerConfigRows', () => {
    it('normalizes PostgreSQL rows including nonDefault, pendingRestart, and redaction', () => {
      const rows = normalizeServerConfigRows('postgres', [
        {
          name: 'shared_buffers',
          setting: '262144',
          unit: '8kB',
          category: 'Resource Usage / Memory',
          boot_val: '16384',
          source: 'configuration file',
          pending_restart: true,
        },
        {
          name: 'work_mem',
          setting: '4096',
          unit: 'kB',
          category: 'Resource Usage / Memory',
          boot_val: '4096',
          source: 'default',
          pending_restart: false,
        },
        {
          name: 'archive_command',
          setting: 'aws s3 cp %p s3://bucket/wal/%f --key=supersecret',
          unit: null,
          category: 'Write-Ahead Log / Archiving',
          boot_val: 'disabled',
          source: 'configuration file',
          pending_restart: false,
        },
        {
          name: 'primary_conninfo',
          setting: 'postgres://repl:topSecretPw@10.0.0.2:5432/postgres',
          unit: null,
          category: 'Replication / Standby Servers',
          boot_val: '',
          source: 'configuration file',
          pending_restart: false,
        },
      ]);

      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('shared_buffers')).toMatchObject({
        value: '262144',
        defaultValue: '16384',
        unit: '8kB',
        category: 'Memory',
        nonDefault: true,
        pendingRestart: true,
        redacted: false,
      });
      expect(byName.get('work_mem')).toMatchObject({
        value: '4096',
        nonDefault: false,
        pendingRestart: false,
        redacted: false,
      });
      expect(byName.get('archive_command')).toMatchObject({
        value: REDACTED_VALUE,
        defaultValue: REDACTED_VALUE,
        redacted: true,
      });
      expect(byName.get('primary_conninfo')).toMatchObject({
        value: REDACTED_VALUE,
        defaultValue: REDACTED_VALUE,
        redacted: true,
      });
    });

    it('redacts PostgreSQL primary_conninfo with single- and double-quoted libpq password values and scrubs sensitive descriptions', () => {
      const rows = normalizeServerConfigRows('postgres', [
        {
          name: 'primary_conninfo',
          setting: "host=10.0.0.2 port=5432 user=repl password='my_secret'",
          unit: null,
          category: 'Replication / Standby Servers',
          boot_val: '',
          source: 'configuration file',
          description: "Connection string containing password='my_secret'",
          pending_restart: false,
        },
        {
          name: 'custom_dsn',
          setting: 'host=db.internal user=app password="quoted_secret"',
          unit: null,
          category: 'Other',
          boot_val: null,
          source: 'configuration file',
          description: 'Uses postgres://admin:descSecret@10.0.0.3:5432/db',
          pending_restart: false,
        },
        {
          name: 'ordinary_param',
          setting: 'on',
          unit: null,
          category: 'Other',
          boot_val: 'off',
          source: 'configuration file',
          description: 'Default fallback is postgres://svc:leakedDescPw@db.local:5432/app',
          pending_restart: false,
        },
      ]);

      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('primary_conninfo')).toMatchObject({
        value: REDACTED_VALUE,
        defaultValue: REDACTED_VALUE,
        description: REDACTED_VALUE,
        redacted: true,
      });
      expect(byName.get('custom_dsn')).toMatchObject({
        value: REDACTED_VALUE,
        description: REDACTED_VALUE,
        redacted: true,
      });
      expect(byName.get('ordinary_param')).toMatchObject({
        value: 'on',
        description: REDACTED_VALUE,
        redacted: false,
      });
    });

    it('normalizes MySQL SHOW GLOBAL VARIABLES rows and redacts sensitive names/URIs', () => {
      const rows = normalizeServerConfigRows('mysql', [
        { Variable_name: 'max_connections', Value: '250' },
        { Variable_name: 'ssl_key', Value: '/etc/mysql/server-key.pem' },
        { Variable_name: 'report_host', Value: 'mysql://admin:pw123@db.internal:3306' },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('max_connections')).toMatchObject({
        value: '250',
        category: 'Connections',
        redacted: false,
      });
      expect(byName.get('ssl_key')).toMatchObject({
        value: REDACTED_VALUE,
        redacted: true,
      });
      expect(byName.get('report_host')).toMatchObject({
        value: REDACTED_VALUE,
        redacted: true,
      });
    });

    it('normalizes SQL Server sys.configurations and marks static changed values as pendingRestart', () => {
      const rows = normalizeServerConfigRows('sqlserver', [
        {
          name: 'max server memory (MB)',
          value_in_use: 8192,
          value: 8192,
          description: 'Maximum size of server memory (MB)',
          is_dynamic: 1,
        },
        {
          name: 'locks',
          value_in_use: 0,
          value: 5000,
          description: 'Number of locks for open objects',
          is_dynamic: 0,
        },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('max server memory (MB)')).toMatchObject({
        value: '8192',
        pendingRestart: false,
        nonDefault: false,
        source: 'dynamic',
      });
      expect(byName.get('locks')).toMatchObject({
        value: '0',
        pendingRestart: true,
        nonDefault: true,
        source: 'static',
      });
    });

    it('normalizes Oracle V$PARAMETER rows with ISDEFAULT flag', () => {
      const rows = normalizeServerConfigRows('oracle', [
        {
          NAME: 'sga_target',
          VALUE: '2147483648',
          DISPLAY_VALUE: '2G',
          ISDEFAULT: 'FALSE',
          DESCRIPTION: 'Target size of SGA',
        },
        {
          NAME: 'open_cursors',
          VALUE: '300',
          DISPLAY_VALUE: '300',
          ISDEFAULT: 'TRUE',
          DESCRIPTION: 'max # cursors per session',
        },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('sga_target')).toMatchObject({
        value: '2G',
        nonDefault: true,
        category: 'Memory',
      });
      expect(byName.get('open_cursors')).toMatchObject({
        value: '300',
        nonDefault: false,
      });
    });

    it('normalizes Db2 SYSIBMADM.DBCFG rows with DEFERRED_VALUE pendingRestart detection', () => {
      const rows = normalizeServerConfigRows('db2', [
        { NAME: 'logfilsiz', VALUE: '4096', VALUE_FLAGS: 'NONE', DEFERRED_VALUE: '8192' },
        { NAME: 'locktimeout', VALUE: '30', VALUE_FLAGS: 'AUTOMATIC', DEFERRED_VALUE: '30' },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('logfilsiz')).toMatchObject({
        value: '4096',
        pendingRestart: true,
        nonDefault: true,
      });
      expect(byName.get('locktimeout')).toMatchObject({
        value: '30',
        pendingRestart: false,
      });
    });

    it('normalizes ClickHouse system.settings rows with changed flag', () => {
      const rows = normalizeServerConfigRows('clickhouse', [
        { name: 'max_threads', value: '16', changed: 1, description: 'Max query threads' },
        { name: 'max_memory_usage', value: '10000000000', changed: 0, description: 'Memory limit' },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('max_threads')).toMatchObject({
        value: '16',
        nonDefault: true,
        category: 'Query & Planner',
      });
      expect(byName.get('max_memory_usage')).toMatchObject({
        value: '10000000000',
        nonDefault: false,
        category: 'Memory',
      });
    });
  });

  describe('P2 server-config wording', () => {
    it('names the maintenance category for no single engine (no "Autovacuum" on MySQL, SQL Server, Db2)', () => {
      expect(SERVER_CONFIG_CATEGORIES.some((c) => /vacuum/i.test(c))).toBe(false);
      expect(classifyConfigCategory('innodb_purge_threads')).toBe('Maintenance');
    });
  });

  describe('P2 server-config defaults (unit-aware, MySQL family)', () => {
    it('reads CockroachDB unit formats as equal to their defaults (0 ms vs 0s, 2 vs 2ms)', () => {
      expect(configValuesEqual('0', '0s', 'ms')).toBe(true);
      expect(configValuesEqual('2', '2ms', null)).toBe(true);
      expect(configValuesEqual('16384', '16384', '8kB')).toBe(true);
      expect(configValuesEqual('1024', '8MB', '8kB')).toBe(true);
      expect(configValuesEqual('30000', '30s', 'ms')).toBe(true);
      expect(configValuesEqual('5000', '0s', 'ms')).toBe(false);
      expect(configValuesEqual('on', 'off')).toBe(false);
    });

    it('does not flag CockroachDB pg_settings rows whose only difference is the unit format', () => {
      const rows = normalizeServerConfigRows('postgres', [
        { name: 'statement_timeout', setting: '0', unit: 'ms', boot_val: '0s', source: null },
        { name: 'initial_retry_backoff_for_read_committed', setting: '2', unit: null, boot_val: '2ms', source: null },
        { name: 'lock_timeout', setting: '5000', unit: 'ms', boot_val: '0s', source: null },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('statement_timeout')!.nonDefault).toBe(false);
      expect(byName.get('initial_retry_backoff_for_read_committed')!.nonDefault).toBe(false);
      expect(byName.get('lock_timeout')!.nonDefault).toBe(true);
    });

    it('shows the MySQL default for COMPILED variables and flags only changed ones', () => {
      const rows = normalizeServerConfigRows('mysql', [
        { Variable_name: 'back_log', Value: '151', source: 'COMPILED' },
        { Variable_name: 'skip_name_resolve', Value: 'ON', source: 'GLOBAL' },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('back_log')).toMatchObject({ defaultValue: '151', nonDefault: false });
      expect(byName.get('skip_name_resolve')).toMatchObject({ nonDefault: true, source: 'global' });
    });

    it('P2 second pass: a runtime SET to the built-in value is not a MySQL non-default', () => {
      const rows = normalizeServerConfigRows('mysql', [
        { Variable_name: 'autocommit', Value: 'ON', source: 'DYNAMIC' },
        { Variable_name: 'foreign_key_checks', Value: 'ON', source: 'DYNAMIC' },
        { Variable_name: 'transaction_read_only', Value: 'OFF', source: 'DYNAMIC' },
        { Variable_name: 'cte_max_recursion_depth', Value: '1000', source: 'DYNAMIC' },
        // Real changes stay flagged.
        { Variable_name: 'max_connections', Value: '500', source: 'DYNAMIC' },
        { Variable_name: 'skip_name_resolve', Value: 'ON', source: 'GLOBAL' },
        { Variable_name: 'datadir', Value: '/var/lib/mysql/', source: 'GLOBAL' },
        // Runtime SET of a variable with no known default: no claim either way.
        { Variable_name: 'some_unlisted_var', Value: '7', source: 'DYNAMIC' },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      for (const n of ['autocommit', 'foreign_key_checks', 'transaction_read_only', 'cte_max_recursion_depth']) {
        expect(byName.get(n)!.nonDefault, n).toBe(false);
        expect(byName.get(n)!.defaultValue, n).not.toBeNull();
      }
      expect(byName.get('max_connections')).toMatchObject({ nonDefault: true, defaultValue: '151' });
      expect(byName.get('skip_name_resolve')).toMatchObject({ nonDefault: true, defaultValue: 'OFF' });
      expect(byName.get('datadir')!.nonDefault).toBe(true);
      expect(byName.get('some_unlisted_var')!.nonDefault).toBe(false);
    });

    it('shows MariaDB DEFAULT_VALUE and flags CONFIG origins, not COMPILE-TIME or AUTO', () => {
      const rows = normalizeServerConfigRows('mysql', [
        { Variable_name: 'host_cache_size', Value: '0', default_value: '128', source: 'CONFIG' },
        { Variable_name: 'back_log', Value: '80', default_value: '150', source: 'AUTO' },
        { Variable_name: 'max_connections', Value: '151', default_value: '151', source: 'COMPILE-TIME' },
      ]);
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(byName.get('host_cache_size')).toMatchObject({ defaultValue: '128', nonDefault: true });
      expect(byName.get('back_log')).toMatchObject({ defaultValue: '150', nonDefault: false });
      expect(byName.get('max_connections')).toMatchObject({ defaultValue: '151', nonDefault: false });
    });

    it('merges TiDB defaults from variables_info into SHOW GLOBAL VARIABLES', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockImplementation(async (_d, _o, sql) => {
        if (/variables_info/.test(sql)) {
          return [
            { name: 'tidb_mem_quota_query', default_value: '1073741824' },
            { name: 'collation_connection', default_value: 'utf8mb4_bin' },
            { name: 'tidb_stmt_summary_file_max_days', default_value: '' },
          ];
        }
        return [
          { Variable_name: 'tidb_mem_quota_query', Value: '1073741824' },
          { Variable_name: 'collation_connection', Value: 'utf8mb4_general_ci' },
          { Variable_name: 'tidb_stmt_summary_file_max_days', Value: '3' },
        ];
      });
      const res = await probeServerConfig({ dialect: 'tidb', option: {} });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const byName = new Map(res.value.parameters.map((p) => [p.name, p]));
      expect(byName.get('tidb_mem_quota_query')).toMatchObject({ defaultValue: '1073741824', nonDefault: false });
      expect(byName.get('collation_connection')).toMatchObject({ defaultValue: 'utf8mb4_bin', nonDefault: true });
      // An empty TiDB default is unknown, not a change.
      expect(byName.get('tidb_stmt_summary_file_max_days')).toMatchObject({ defaultValue: null, nonDefault: false });
    });

    it('falls back to SHOW GLOBAL VARIABLES when the MySQL catalog read is refused', async () => {
      const execSpy = vi
        .spyOn(ConnectionFactory, 'executeQuery')
        .mockRejectedValueOnce(new Error("Table 'performance_schema.variables_info' doesn't exist"))
        .mockResolvedValueOnce([{ Variable_name: 'max_connections', Value: '151' }]);
      const res = await probeServerConfig({ dialect: 'mysql', option: {} });
      expect(execSpy.mock.calls[1]![2]).toBe('SHOW GLOBAL VARIABLES');
      expect(res.ok && res.value.parameters[0]!.name).toBe('max_connections');
    });
  });

  describe('probeServerConfig', () => {
    it.each(['duckdb', 'redshift', 'redis', 'mongodb'])(
      'returns supported: false cleanly for unsupported dialect %s',
      async (dialect) => {
        const execSpy = vi.spyOn(ConnectionFactory, 'executeQuery');
        const res = await probeServerConfig({ dialect, option: {} });
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.value.supported).toBe(false);
        expect(res.value.available).toBe(false);
        expect(res.value.parameters).toEqual([]);
        expect(res.value.hint).toBeTruthy();
        expect(execSpy).not.toHaveBeenCalled();
      },
    );

    it('executes the safe SQLite PRAGMA allowlist and returns normalized parameters', async () => {
      const pragmaValues: Record<string, unknown> = {
        journal_mode: 'wal',
        synchronous: 1,
        cache_size: -2000,
        temp_store: 0,
        foreign_keys: 1,
        busy_timeout: 5000,
        page_size: 4096,
        auto_vacuum: 0,
        wal_autocheckpoint: 1000,
      };
      const execSpy = vi
        .spyOn(ConnectionFactory, 'executeQuery')
        .mockImplementation(async (_dialect, _opt, sql) => {
          const match = /^PRAGMA\s+(\w+)$/.exec(sql);
          const name = match?.[1] ?? '';
          return [{ [name]: pragmaValues[name] }];
        });

      const res = await probeServerConfig({ dialect: 'sqlite', option: { database: '/tmp/a.db' } });
      expect(execSpy).toHaveBeenCalledTimes(SQLITE_CONFIG_PRAGMAS.length);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.supported).toBe(true);
      expect(res.value.available).toBe(true);
      expect(res.value.parameters).toHaveLength(SQLITE_CONFIG_PRAGMAS.length);
      const journal = res.value.parameters.find((p) => p.name === 'journal_mode');
      expect(journal).toMatchObject({
        value: 'wal',
        category: 'WAL & Replication',
        source: 'pragma',
        redacted: false,
      });
    });

    it('falls back to SHOW ALL on CockroachDB when pg_settings columns differ', async () => {
      const execSpy = vi
        .spyOn(ConnectionFactory, 'executeQuery')
        .mockRejectedValueOnce(new Error('column "boot_val" does not exist'))
        .mockResolvedValueOnce([
          { variable: 'application_name', value: 'foxschema' },
          { variable: 'max_connections', value: '500' },
        ]);

      const res = await probeServerConfig({ dialect: 'cockroachdb', option: {} });
      expect(execSpy).toHaveBeenCalledTimes(2);
      expect(execSpy.mock.calls[1]![2]).toBe('SHOW ALL');
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.available).toBe(true);
      expect(res.value.parameters.map((p) => p.name)).toEqual([
        'application_name',
        'max_connections',
      ]);
    });

    it('scrubs credentials from unexpected connection errors', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockRejectedValue(
        new Error('connect ECONNREFUSED postgres://dba:ultraSecret@10.0.0.9:5432/prod'),
      );

      const res = await probeServerConfig({ dialect: 'postgres', option: {} });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.failure.status).toBe(500);
      expect(res.failure.error).not.toContain('ultraSecret');
      expect(res.failure.error).toContain('postgres://dba:***@10.0.0.9:5432/prod');
    });
  });
});
