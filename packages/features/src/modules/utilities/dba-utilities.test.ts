/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  buildDbaUtilityQuery,
  dialectSupportsDbaUtility,
  filterTableSizeGroups,
  formatBytes,
  formatPct,
  formatRowCount,
  groupObjectSizes,
  lookupIndexSizeRow,
  indexTableSizeGroups,
  lookupTableSizeGroup,
  normalizeConnectionPoolRows,
  normalizeObjectSizeRows,
  normalizeSystemInfoRows,
  normalizeUserSessionRows,
  type ObjectSizeRow,
} from './dba-utilities.js';

describe('dialect-dba-utilities', () => {
  /**
   * Postgres reports `pg_class.reltuples` as -1 until a relation has been
   * ANALYZEd. It is a sentinel for "never counted", and it used to reach the
   * screen verbatim: a freshly created table read "-1 rows" in the schema
   * explorer and in Index Management. `formatRowCount` already prints null as
   * an em dash, so the sentinel belongs on the null side of the boundary.
   */
  it('reads a negative row count as unknown, not as a count', () => {
    const [neverAnalyzed] = normalizeObjectSizeRows([
      { schema_name: 'public', object_name: 'fresh', object_type: 'table', row_count: -1 },
    ]);
    expect(neverAnalyzed!.rowCount).toBeNull();
    expect(formatRowCount(neverAnalyzed!.rowCount)).toBe('—');

    // A real count, including a legitimately empty table, still comes through.
    const [empty] = normalizeObjectSizeRows([
      { schema_name: 'public', object_name: 'empty', object_type: 'table', row_count: 0 },
    ]);
    expect(empty!.rowCount).toBe(0);
    expect(formatRowCount(empty!.rowCount)).toBe('0');
  });

  it('reports support for major dialects and kinds', () => {
    expect(dialectSupportsDbaUtility('postgres', 'pool').query).toBe(true);
    expect(dialectSupportsDbaUtility('mysql', 'sessions').query).toBe(true);
    expect(dialectSupportsDbaUtility('sqlserver', 'system').query).toBe(true);
    expect(dialectSupportsDbaUtility('sqlite', 'sizes').query).toBe(true);
    expect(dialectSupportsDbaUtility('sqlite', 'pool').query).toBe(false);
    expect(dialectSupportsDbaUtility('duckdb', 'sessions').query).toBe(false);
  });

  it('builds pool / sessions / system / sizes queries', () => {
    for (const dialect of ['postgres', 'mysql', 'sqlserver', 'sqlite'] as const) {
      for (const kind of ['pool', 'sessions', 'system', 'sizes'] as const) {
        const support = dialectSupportsDbaUtility(dialect, kind);
        const q = buildDbaUtilityQuery({ dialect, kind, schema: 'public' });
        if (!support.query) {
          expect('error' in q).toBe(true);
        } else {
          expect('sql' in q).toBe(true);
          if ('sql' in q) expect(q.sql.length).toBeGreaterThan(20);
        }
      }
    }
  });

  it('normalizes pool / sessions / system / sizes rows', () => {
    expect(
      normalizeConnectionPoolRows([
        { max_connections: 100, current_connections: 12, active_connections: 3 },
      ])
    ).toMatchObject({
      maxConnections: 100,
      currentConnections: 12,
      activeConnections: 3,
      availableConnections: 88,
    });

    expect(
      normalizeUserSessionRows([{ session_id: '1', user_name: 'alice', state: 'active' }])
    ).toEqual([
      expect.objectContaining({ sessionId: '1', userName: 'alice', state: 'active' }),
    ]);

    expect(
      normalizeSystemInfoRows([
        {
          cpu_count: 8,
          memory_total_bytes: 16_000_000_000,
          memory_available_bytes: 4_000_000_000,
          storage_used_bytes: 1_000,
          server_version: 'PostgreSQL 16',
        },
      ])
    ).toMatchObject({
      cpuCount: 8,
      memoryUsedBytes: 12_000_000_000,
      serverVersion: 'PostgreSQL 16',
    });

    expect(
      normalizeObjectSizeRows([
        {
          schema_name: 'public',
          object_name: 'users',
          object_type: 'table',
          total_bytes: 4096,
          row_count: 10,
        },
      ])
    ).toEqual([
      expect.objectContaining({
        schemaName: 'public',
        objectName: 'users',
        objectType: 'table',
        totalBytes: 4096,
        rowCount: 10,
      }),
    ]);
  });

  it('formats bytes', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('formats row counts', () => {
    expect(formatRowCount(null)).toBe('—');
    expect(formatRowCount(12_345)).toBe('12,345');
  });

  it('groups size rows under tables and sums index bytes when the table row has none', () => {
    const rows: ObjectSizeRow[] = [
      {
        schemaName: 'public',
        objectName: 'PK_ORDERS',
        objectType: 'table',
        tableName: 'ORDERS',
        totalBytes: 8_192,
        dataBytes: 8_192,
        indexBytes: 0,
        rowCount: 100,
      },
      {
        schemaName: 'public',
        objectName: 'IX_ORDERS_EMAIL',
        objectType: 'index',
        tableName: 'ORDERS',
        totalBytes: 2_048,
        dataBytes: null,
        indexBytes: 2_048,
        rowCount: 100,
      },
      {
        schemaName: 'public',
        objectName: 'customers',
        objectType: 'table',
        tableName: 'customers',
        totalBytes: 16_384,
        dataBytes: 12_000,
        indexBytes: 4_384,
        rowCount: 50,
      },
    ];
    const groups = groupObjectSizes(rows);
    expect(groups.map((g) => g.tableName)).toEqual(['customers', 'ORDERS']);
    const orders = lookupTableSizeGroup(groups, 'ORDERS', 'public');
    expect(orders).toMatchObject({
      rowCount: 100,
      dataBytes: 8_192,
      indexBytes: 2_048,
    });
    expect(lookupIndexSizeRow(orders, 'IX_ORDERS_EMAIL')?.totalBytes).toBe(2_048);
    const customers = lookupTableSizeGroup(groups, 'CUSTOMERS');
    expect(customers?.indexBytes).toBe(4_384);

    const filtered = filterTableSizeGroups(groups, 'email');
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.tableName).toBe('ORDERS');
    expect(filtered[0]?.indexes).toHaveLength(1);
  });

  it('indexes size groups once with the same matching as a single lookup', () => {
    const group = (schemaName: string | null, tableName: string, rowCount: number) => ({
      schemaName,
      tableName,
      rowCount,
      dataBytes: 0,
      indexBytes: 0,
      totalBytes: 0,
      indexes: [],
    });
    const groups = [group('sales', 'Orders', 1), group('public', 'ORDERS', 2), group(null, 'items', 3)];
    const sizeOf = indexTableSizeGroups(groups);
    // An exact schema match wins over the first table of that name, in any case.
    expect(sizeOf('orders', 'PUBLIC')?.rowCount).toBe(2);
    // No schema, or a schema with no match: the first table of that name.
    expect(sizeOf('orders')?.rowCount).toBe(1);
    expect(sizeOf('orders', 'archive')?.rowCount).toBe(1);
    expect(sizeOf('ITEMS', 'public')?.rowCount).toBe(3);
    expect(sizeOf('missing')).toBeUndefined();
    for (const [t, s] of [['orders', 'PUBLIC'], ['orders', undefined], ['items', 'x'], ['nope', null]] as const) {
      expect(sizeOf(t, s)).toBe(lookupTableSizeGroup(groups, t, s));
    }
  });

  it('builds DB2 sizes with total >= data and index rows', () => {
    const q = buildDbaUtilityQuery({ dialect: 'db2', kind: 'sizes', schema: 'CARTER' });
    expect('sql' in q).toBe(true);
    if (!('sql' in q)) return;
    expect(q.sql).toMatch(/FPAGES/);
    expect(q.sql).toMatch(/NLEAF/);
    expect(q.sql).toMatch(/PAGESIZE/);
    expect(q.sql).toMatch(/'index'/);
    expect(q.params).toEqual(['CARTER', 'CARTER']);
  });
});

describe('DB2 session query columns', () => {
  it('does not select SESSION_DB_PARTITION_NUM', () => {
    // MON_GET_CONNECTION has no such column. DB2 answers SQL0206N, so the
    // Sessions utility failed for every DB2 user until this was corrected.
    const built = buildDbaUtilityQuery({ dialect: 'db2', kind: 'sessions' });
    expect('error' in built).toBe(false);
    const sql = (built as { sql: string }).sql;
    expect(sql).not.toContain('SESSION_DB_PARTITION_NUM');
    // Verified live on DB2 11.5: this returns the database, which is what the
    // column claims to be — a partition number was wrong for it regardless.
    expect(sql).toContain('CURRENT SERVER AS database_name');
  });
});

describe('MariaDB is not a MySQL alias for these probes', () => {
  /**
   * Both bugs verified against MariaDB 11.8:
   *
   *   SELECT @@innodb_buffer_pool_instances;
   *     ERROR 1193 (HY000): Unknown system variable
   *   SELECT VARIABLE_VALUE FROM performance_schema.global_status WHERE ...
   *     (empty — performance_schema is off by default)
   *   SELECT VARIABLE_VALUE FROM information_schema.GLOBAL_STATUS WHERE ...
   *     245412
   *
   * The first killed System info outright. The second was worse: no error, a
   * blank connection count in the pool panel.
   */
  const sqlFor = (kind: 'pool' | 'sessions' | 'system' | 'sizes') => {
    const q = buildDbaUtilityQuery({ dialect: 'mariadb', kind, schema: 'foxdb' });
    if ('error' in q) throw new Error(`${kind}: ${q.error}`);
    return q.sql;
  };

  it('does not reference a system variable MariaDB removed in 10.5', () => {
    expect(sqlFor('system')).not.toMatch(/innodb_buffer_pool_instances/);
  });

  it('reads status from information_schema, which MariaDB populates by default', () => {
    for (const kind of ['pool', 'system'] as const) {
      expect(sqlFor(kind), kind).toMatch(/information_schema\.GLOBAL_STATUS/i);
      expect(sqlFor(kind), kind).not.toMatch(/performance_schema\.global_status/i);
    }
  });

  it('still answers every utility kind rather than erroring on an unknown family', () => {
    // Splitting mariadb out of the mysql family is what would break these.
    for (const kind of ['pool', 'sessions', 'system', 'sizes'] as const) {
      expect(sqlFor(kind).length, kind).toBeGreaterThan(0);
    }
  });

  it('keeps buffer pool size and uptime, which MariaDB does have', () => {
    const sql = sqlFor('system');
    expect(sql).toMatch(/innodb_buffer_pool_size/);
    expect(sql).toMatch(/'Uptime'/);
  });

  it('leaves MySQL itself on the performance_schema path', () => {
    const q = buildDbaUtilityQuery({ dialect: 'mysql', kind: 'pool' });
    if ('error' in q) throw new Error(q.error);
    expect(q.sql).toMatch(/performance_schema\.global_status/i);
  });
});

describe('Server Insights probes the engines actually accept', () => {
  /**
   * Every failure quoted below was reproduced against a live server. All four
   * probes now run clean on postgres, mysql, mariadb, sqlserver, oracle, db2,
   * cockroachdb, yugabytedb, clickhouse and tidb.
   *
   * Redshift is deliberately absent: the local stand-in is Postgres, which has
   * no stv_/svv_ views, so those queries cannot be validated here either way.
   */
  const sqlFor = (dialect: string, kind: 'pool' | 'sessions' | 'system' | 'sizes') => {
    const q = buildDbaUtilityQuery({ dialect, kind, schema: 'demo_a' });
    if ('error' in q) throw new Error(`${dialect}/${kind}: ${q.error}`);
    // Comments explain the fixes and name the wrong functions on purpose, so
    // assertions have to look at the statement, not the prose around it.
    return q.sql
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
  };

  it('CockroachDB does not call pg_postmaster_start_time', () => {
    // "unknown function: pg_postmaster_start_time()" killed the whole System
    // tab; Cockroach answers everything else in that query.
    const sql = sqlFor('cockroachdb', 'system');
    expect(sql).not.toMatch(/pg_postmaster_start_time/);
    expect(sql).toMatch(/NULL::bigint AS uptime_seconds/);
    // Real Postgres keeps it.
    expect(sqlFor('postgres', 'system')).toMatch(/pg_postmaster_start_time/);
  });

  it('TiDB reads neither status table: both are empty or refused there', () => {
    // "SELECT command denied to user ... for table 'global_status'" for
    // performance_schema, and information_schema.global_status has no rows on
    // TiDB 8.5 (live), so pool and system came back blank. PROCESSLIST counts.
    for (const kind of ['pool', 'system'] as const) {
      const sql = sqlFor('tidb', kind);
      expect(sql).not.toMatch(/global_status/i);
    }
    expect(sqlFor('tidb', 'pool')).toMatch(/information_schema\.PROCESSLIST/);
    // MySQL 8 is the other way round and must keep performance_schema.
    expect(sqlFor('mysql', 'pool')).toMatch(/performance_schema\.global_status/);
  });

  it('P2: MySQL-family pool and system figures sit under the right labels', () => {
    for (const dialect of ['mysql', 'mariadb'] as const) {
      const pool = sqlFor(dialect, 'pool');
      // Threads_cached is idle threads kept for reuse, not free connection slots.
      expect(pool, dialect).not.toMatch(/'Threads_cached'[^,]*AS available_connections/);
      expect(pool, dialect).toMatch(/AS threads_cached/);
      // Refused connections are not a wait queue.
      expect(pool, dialect).not.toMatch(/'Connection_errors_max_connections'[^,]*AS wait_count/);
      const system = sqlFor(dialect, 'system');
      expect(system, dialect).not.toMatch(/innodb_buffer_pool_instances AS SIGNED\) AS cpu_count/);
      expect(system, dialect).not.toMatch(/innodb_buffer_pool_size AS SIGNED\) AS memory_total_bytes/);
      expect(system, dialect).toMatch(/AS innodb_buffer_pool_bytes/);
    }
    // Same mislabel on PostgreSQL: shared_buffers is the buffer cache, not RAM.
    expect(sqlFor('postgres', 'system')).toMatch(/NULL::bigint AS memory_total_bytes/);
    expect(sqlFor('postgres', 'system')).toMatch(/AS shared_buffers_bytes/);
    // Free slots are derived from max - current when the probe names none.
    const pool = normalizeConnectionPoolRows([
      { max_connections: 151, current_connections: 3, active_connections: 1, wait_count: null, threads_cached: 8 },
    ]);
    expect(pool.availableConnections).toBe(148);
    expect(pool.waitCount).toBeNull();
    expect(pool.details).toContainEqual({ key: 'threads_cached', value: '8' });
  });

  it('P2: CockroachDB sessions and pool read cluster_sessions, not the always-empty pg_stat_activity', () => {
    for (const kind of ['pool', 'sessions'] as const) {
      const sql = sqlFor('cockroachdb', kind);
      expect(sql, kind).not.toMatch(/pg_stat_activity/);
      expect(sql, kind).toMatch(/crdb_internal\.cluster_sessions/);
    }
    // Idle in a transaction: IDLE, but holding a KV transaction (checked live).
    expect(sqlFor('cockroachdb', 'sessions')).toMatch(/WHEN kv_txn IS NOT NULL THEN 'idle in transaction'/);
    // Hints name CockroachDB's own sources, not PostgreSQL's.
    for (const kind of ['pool', 'sessions', 'system', 'sizes'] as const) {
      expect(dialectSupportsDbaUtility('cockroachdb', kind).hint, kind).not.toMatch(/PostgreSQL|pg_stat/);
    }
    // Postgres itself keeps pg_stat_activity.
    expect(sqlFor('postgres', 'sessions')).toMatch(/pg_stat_activity/);
  });

  it('P2: sessions report "idle in transaction" on MySQL, MariaDB, TiDB and SQL Server', () => {
    // PROCESSLIST says "Sleep" and dm_exec_sessions says "sleeping" for a
    // connection idle inside an open transaction, so the filter counted 0.
    for (const dialect of ['mysql', 'mariadb'] as const) {
      const sql = sqlFor(dialect, 'sessions');
      expect(sql, dialect).toMatch(/LEFT JOIN information_schema\.INNODB_TRX t ON t\.trx_mysql_thread_id = p\.ID/);
      expect(sql, dialect).toMatch(/'idle in transaction'/);
    }
    expect(sqlFor('tidb', 'sessions')).toMatch(/information_schema\.TIDB_TRX/);
    expect(sqlFor('tidb', 'sessions')).not.toMatch(/INNODB_TRX/);
    expect(sqlFor('sqlserver', 'sessions')).toMatch(
      /WHEN s\.status = 'sleeping' AND s\.open_transaction_count > 0 THEN 'idle in transaction'/,
    );
    // The normalised state is what the filter and the scorecard match.
    const rows = normalizeUserSessionRows([{ session_id: '7', state: 'idle in transaction' }]);
    expect(rows[0]!.state).toBe('idle in transaction');
  });

  it('P2: TiDB pool counts its PROCESSLIST and treats max_connections 0 as unlimited', () => {
    const sql = sqlFor('tidb', 'pool');
    expect(sql).toMatch(/NULLIF\(CAST\(@@max_connections AS SIGNED\), 0\) AS max_connections/);
    expect(sql).toMatch(/AS current_connections/);
    expect(sqlFor('tidb', 'system')).toMatch(/tidb_server_memory_limit AS tidb_server_mem_limit/);
  });

  it('ClickHouse casts numeric metrics instead of parsing them as strings', () => {
    // "Illegal type Float64 of first argument of function toInt64OrNull" —
    // asynchronous_metrics.value is Float64, and the *OrNull family takes a
    // String. The whole System tab failed on it.
    const sql = sqlFor('clickhouse', 'system');
    expect(sql).not.toMatch(/toInt64OrNull|toFloat64OrNull/);
    expect(sql).toMatch(/Nullable\(Int64\)/);
    expect(sql).toMatch(/Nullable\(Float64\)/);
  });

  it('ClickHouse keeps toInt64OrNull where the column really is a String', () => {
    // system.settings.value is a String, so the pool probe was always correct —
    // the fix must not be applied indiscriminately.
    expect(sqlFor('clickhouse', 'pool')).toMatch(/toInt64OrNull/);
  });
});

describe('formatPct', () => {
  it('keeps one decimal under 10 and rounds above', () => {
    expect(formatPct(null)).toBe('—');
    expect(formatPct(Number.NaN)).toBe('—');
    expect(formatPct(3.14159)).toBe('3.1%');
    expect(formatPct(42.6)).toBe('43%');
  });
});

describe('DuckDB probes', () => {
  it('answers System from its own threads, memory and block storage', () => {
    expect(dialectSupportsDbaUtility('duckdb', 'system').query).toBe(true);
    const built = buildDbaUtilityQuery({ dialect: 'duckdb', kind: 'system' });
    expect('sql' in built && built.sql).toMatch(/pragma_database_size\(\)/);
    expect('sql' in built && built.sql).toMatch(/AS server_version/);
  });

  it('reports estimated_size as rows, never as bytes', () => {
    // duckdb_tables().estimated_size is a row estimate; it was once shown as
    // total/data bytes too.
    const built = buildDbaUtilityQuery({ dialect: 'duckdb', kind: 'sizes' });
    const sql = 'sql' in built ? built.sql : '';
    expect(sql).toMatch(/estimated_size AS row_count/);
    expect(sql).not.toMatch(/estimated_size AS (total|data)_bytes/);
  });

  it('does not duplicate version in system info details', () => {
    const info = normalizeSystemInfoRows([
      { cpu_count: 8, version: 'PostgreSQL 16.4', uptime_seconds: 1200, os_name: 'Linux' },
    ]);
    expect(info.serverVersion).toBe('PostgreSQL 16.4');
    expect(info.details).toEqual([{ key: 'os_name', value: 'Linux' }]);
  });
});

describe('User sessions: other sessions’ SQL is redacted (security audit 2026-12, P3)', () => {
  it('masks passwords in a session’s current statement', () => {
    const rows = normalizeUserSessionRows([
      { session_id: '7', user_name: 'dba', query: "ALTER LOGIN app WITH PASSWORD = 'topsecret'" },
      { session_id: '8', info: "SET PASSWORD FOR 'x'@'%' = 'topsecret'" },
    ]);
    for (const row of rows) expect(row.queryText).not.toContain('topsecret');
    expect(normalizeUserSessionRows([{ session_id: '9', query: 'SELECT * FROM t' }])[0]!.queryText).toBe('SELECT * FROM t');
  });
});
