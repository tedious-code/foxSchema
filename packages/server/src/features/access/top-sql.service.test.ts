/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionFactory } from '@foxschema/db';
import {
  buildTopSqlQuery,
  clampTopSqlLimit,
  isTopSqlSortBy,
  probeTopSql,
} from './top-sql.service';

/** Answer the extension lookup with `schema` and everything else with `answer`. */
function mockPostgres(schema: string | null, answer: (sql: string) => Promise<Record<string, unknown>[]>) {
  return vi.spyOn(ConnectionFactory, 'executeQuery').mockImplementation(async (_d, _o, sql) =>
    /pg_extension/.test(sql) ? (schema === null ? [] : [{ schema_name: schema }]) : answer(sql),
  );
}

describe('top-sql.service', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('clampTopSqlLimit', () => {
    it('defaults to 50 for missing or non-finite input and clamps strictly to 1..100', () => {
      expect(clampTopSqlLimit(undefined)).toBe(50);
      expect(clampTopSqlLimit(null)).toBe(50);
      expect(clampTopSqlLimit('')).toBe(50);
      expect(clampTopSqlLimit(Number.NaN)).toBe(50);
      expect(clampTopSqlLimit('not-a-number')).toBe(50);
      expect(clampTopSqlLimit(0)).toBe(1);
      expect(clampTopSqlLimit(-25)).toBe(1);
      expect(clampTopSqlLimit(1)).toBe(1);
      expect(clampTopSqlLimit(25.9)).toBe(25);
      expect(clampTopSqlLimit(100)).toBe(100);
      expect(clampTopSqlLimit(500)).toBe(100);
    });
  });

  describe('isTopSqlSortBy', () => {
    it('accepts only the explicit sortBy allowlist', () => {
      expect(isTopSqlSortBy('totalTime')).toBe(true);
      expect(isTopSqlSortBy('meanTime')).toBe(true);
      expect(isTopSqlSortBy('calls')).toBe(true);
      expect(isTopSqlSortBy('rows')).toBe(true);
      expect(isTopSqlSortBy('total_exec_time; DROP TABLE users;--')).toBe(false);
      expect(isTopSqlSortBy('')).toBe(false);
      expect(isTopSqlSortBy(123)).toBe(false);
    });
  });

  describe('buildTopSqlQuery', () => {
    it.each([
      ['postgres', 'LIMIT 25'],
      ['yugabytedb', 'LIMIT 25'],
      ['mysql', 'LIMIT 25'],
      ['mariadb', 'LIMIT 25'],
      ['tidb', 'LIMIT 25'],
      ['sqlserver', 'TOP (25)'],
      ['azuresql', 'TOP (25)'],
      ['oracle', 'FETCH FIRST 25 ROWS ONLY'],
      ['db2', 'FETCH FIRST 25 ROWS ONLY'],
      ['clickhouse', 'LIMIT 25'],
    ])('builds a bounded read-only SELECT query for %s', (dialect, expectedBound) => {
      const plan = buildTopSqlQuery(dialect, 'meanTime', 25);
      expect(plan.supported).toBe(true);
      if (!plan.supported) return;
      expect(plan.sql.trim().toUpperCase().startsWith('SELECT')).toBe(true);
      expect(plan.sql).toContain(expectedBound);
    });

    it('uses NULLS LAST for Oracle ORDER BY so NULL meanTime rows sort last', () => {
      const plan = buildTopSqlQuery('oracle', 'meanTime', 25);
      expect(plan.supported).toBe(true);
      if (!plan.supported) return;
      expect(plan.sql).toContain('DESC NULLS LAST');
    });

    it('guards SQL Server SUBSTRING offsets against negative or inverted bounds', () => {
      const plan = buildTopSqlQuery('sqlserver', 'totalTime', 25);
      expect(plan.supported).toBe(true);
      if (!plan.supported) return;
      expect(plan.sql).toContain('qs.statement_start_offset >= 0');
      expect(plan.sql).toContain('qs.statement_end_offset < qs.statement_start_offset');
      expect(plan.sql).toContain('DATALENGTH(st.text)');
    });

    it('queries INFORMATION_SCHEMA.STATEMENTS_SUMMARY for TiDB', () => {
      const plan = buildTopSqlQuery('tidb', 'totalTime', 25);
      expect(plan.supported).toBe(true);
      if (!plan.supported) return;
      expect(plan.sql).toContain('INFORMATION_SCHEMA.STATEMENTS_SUMMARY');
      expect(plan.sql).not.toContain('performance_schema');
    });

    // 2026-12-07: TiDB Top-SQL answered 500. STATEMENTS_SUMMARY has per-execution
    // averages (AVG_AFFECTED_ROWS, AVG_PROCESSED_KEYS), not MySQL's SUM_* counters;
    // checked on TiDB v8.5.0.
    it.each(['totalTime', 'meanTime', 'calls', 'rows'] as const)(
      'reads only columns TiDB STATEMENTS_SUMMARY has (sort %s)',
      (sortBy) => {
        const plan = buildTopSqlQuery('tidb', sortBy, 25);
        expect(plan.supported).toBe(true);
        if (!plan.supported) return;
        const tidbColumns = new Set([
          'DIGEST_TEXT', 'EXEC_COUNT', 'SUM_LATENCY', 'AVG_LATENCY',
          'AVG_AFFECTED_ROWS', 'AVG_PROCESSED_KEYS',
        ]);
        const upperIdents = plan.sql.match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g) ?? [];
        const unknown = upperIdents.filter((id) => id !== 'INFORMATION_SCHEMA' && id !== 'STATEMENTS_SUMMARY' && !tidbColumns.has(id));
        expect(unknown).toEqual([]);
      },
    );
  });

  describe('probeTopSql', () => {
    it.each(['sqlite', 'duckdb', 'cockroachdb', 'redshift', 'redis', 'mongodb'])(
      'returns supported: false cleanly for unsupported dialect %s',
      async (dialect) => {
        const execSpy = vi.spyOn(ConnectionFactory, 'executeQuery');
        const res = await probeTopSql({ dialect, option: {}, sortBy: 'totalTime', limit: 25 });
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.value.supported).toBe(false);
        expect(res.value.available).toBe(false);
        expect(res.value.rows).toEqual([]);
        expect(res.value.hint).toBeTruthy();
        expect(execSpy).not.toHaveBeenCalled();
      },
    );

    it('redacts passwords and secrets from returned SQL digests', async () => {
      mockPostgres('public', async () => [
        {
          query: "ALTER USER alice WITH PASSWORD 'super-secret-pw'",
          calls: 3,
          total_time_ms: 42.5,
          mean_time_ms: 14.16,
          rows_processed: 0,
          shared_blks_read: 4,
          temp_blks_written: 0,
        },
        {
          query: "SELECT * FROM dblink('postgres://admin:topsecret@db.internal/prod', 'SELECT 1')",
          calls: 10,
          total_time_ms: 210.4,
          mean_time_ms: 21.04,
          rows_processed: 10,
          shared_blks_read: 12,
          temp_blks_written: 2,
        },
      ]);

      const res = await probeTopSql({
        dialect: 'postgres',
        option: {},
        sortBy: 'totalTime',
        limit: 50,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.supported).toBe(true);
      expect(res.value.available).toBe(true);
      expect(res.value.rows).toHaveLength(2);
      expect(res.value.rows[0]!.query).not.toContain('super-secret-pw');
      expect(res.value.rows[0]!.query).toContain("'***'");
      expect(res.value.rows[1]!.query).not.toContain('topsecret');
      expect(res.value.rows[1]!.query).toContain('postgres://admin:***@db.internal/prod');
    });

    it('returns a graceful hint when pg_stat_statements is not installed', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockRejectedValue(
        new Error('relation "pg_stat_statements" does not exist'),
      );

      const res = await probeTopSql({
        dialect: 'postgres',
        option: {},
        sortBy: 'totalTime',
        limit: 50,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.supported).toBe(true);
      expect(res.value.available).toBe(false);
      expect(res.value.rows).toEqual([]);
      expect(res.value.hint).toContain('pg_stat_statements');
      expect(res.value.hint).toContain('CREATE EXTENSION pg_stat_statements');
    });

    // 2026-12-29: the panel said "not enabled" on a server where it was. A pooled
    // connection keeps the search_path the SQL editor or a migration set on it,
    // so the bare name resolved only while that path happened to include the
    // extension's schema.
    it.each([
      ['postgres', 'public', '"public"'],
      ['yugabytedb', 'pg_catalog', '"pg_catalog"'],
      ['postgres', 'Odd "name', '"Odd ""name"'],
    ])('finds the %s statistics in schema %s whatever the search_path is', async (dialect, schema, quoted) => {
      const row = { query: 'SELECT 1', calls: 1, total_time_ms: 2, mean_time_ms: 2, rows_processed: 1 };
      mockPostgres(schema, async (sql) => {
        if (!sql.includes(`FROM ${quoted}.pg_stat_statements`)) {
          throw new Error('relation "pg_stat_statements" does not exist');
        }
        return [row];
      });

      const res = await probeTopSql({ dialect, option: {} });
      expect(res.ok && res.value.available).toBe(true);
      expect(res.ok && res.value.rows).toHaveLength(1);
      expect(res.ok && res.value.hint).toBeUndefined();
    });

    it('says to create the extension when this database does not have it', async () => {
      const execSpy = mockPostgres(null, async () => {
        throw new Error('must not be asked');
      });
      const res = await probeTopSql({ dialect: 'postgres', option: {} });
      expect(res.ok && res.value.available).toBe(false);
      expect(res.ok && res.value.hint).toContain('CREATE EXTENSION pg_stat_statements');
      expect(execSpy).toHaveBeenCalledTimes(1);
    });

    it('still says to preload the library when the extension exists but is not loaded', async () => {
      mockPostgres('public', async () => {
        throw new Error('pg_stat_statements must be loaded via "shared_preload_libraries"');
      });
      const res = await probeTopSql({ dialect: 'postgres', option: {} });
      expect(res.ok && res.value.available).toBe(false);
      expect(res.ok && res.value.hint).toContain('shared_preload_libraries');
    });

    it('falls back to PG < 13 total_time/mean_time columns when total_exec_time does not exist', async () => {
      const execSpy = mockPostgres('public', async (sql) => {
        if (sql.includes('total_exec_time')) throw new Error('column "total_exec_time" does not exist');
        return [
          {
            query: 'SELECT id FROM orders WHERE status = $1',
            calls: 120,
            total_time_ms: 950.2,
            mean_time_ms: 7.91,
            rows_processed: 600,
            shared_blks_read: 80,
            temp_blks_written: 0,
          },
        ];
      });

      const res = await probeTopSql({
        dialect: 'postgres',
        option: {},
        sortBy: 'totalTime',
        limit: 25,
      });
      const lastSql = execSpy.mock.calls.at(-1)![2];
      expect(lastSql).toContain('total_time AS total_time_ms');
      expect(lastSql).toContain('FROM "public".pg_stat_statements');
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.available).toBe(true);
      expect(res.value.rows).toHaveLength(1);
      expect(res.value.rows[0]!.calls).toBe(120);
    });

    it('returns available: false with actionable hint when MySQL performance_schema is inaccessible', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockRejectedValue(
        new Error("SELECT command denied to user 'app'@'%' for table 'events_statements_summary_by_digest'"),
      );

      const res = await probeTopSql({
        dialect: 'mysql',
        option: {},
        sortBy: 'calls',
        limit: 50,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.supported).toBe(true);
      expect(res.value.available).toBe(false);
      expect(res.value.hint).toContain('performance_schema');
    });

    it('returns available: false with TiDB Statement Summary hint when STATEMENTS_SUMMARY is unavailable', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockRejectedValue(
        new Error("Access denied; you need PROCESS privilege for table 'STATEMENTS_SUMMARY'"),
      );

      const res = await probeTopSql({
        dialect: 'tidb',
        option: {},
        sortBy: 'totalTime',
        limit: 50,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.supported).toBe(true);
      expect(res.value.available).toBe(false);
      expect(res.value.hint).toContain('STATEMENTS_SUMMARY');
    });

    it('redacts credentials when an unexpected connection error occurs', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockRejectedValue(
        new Error('connect ECONNREFUSED postgres://admin:mySecretPass@10.0.0.5:5432/prod'),
      );

      const res = await probeTopSql({
        dialect: 'postgres',
        option: {},
        sortBy: 'totalTime',
        limit: 50,
      });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.failure.status).toBe(500);
      expect(res.failure.error).not.toContain('mySecretPass');
      expect(res.failure.error).toContain('postgres://admin:***@10.0.0.5:5432/prod');
    });

    it('P2: says to enable performance_schema when MariaDB returns no digests because it is OFF', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockImplementation(async (_d, _o, sql) =>
        /@@performance_schema/.test(sql) ? [{ ps: 0, digest: null }] : [],
      );
      const res = await probeTopSql({ dialect: 'mariadb', option: {} });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.available).toBe(false);
      expect(res.value.hint).toMatch(/performance_schema is OFF on this MariaDB server/);
      expect(res.value.hint).toMatch(/performance_schema = ON/);
    });

    it('P2: names the statements_digest consumer when performance_schema is on but digests are off', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockImplementation(async (_d, _o, sql) =>
        /@@performance_schema/.test(sql) ? [{ ps: 1, digest: 'NO' }] : [],
      );
      const res = await probeTopSql({ dialect: 'mysql', option: {} });
      expect(res.ok && res.value.available).toBe(false);
      expect(res.ok && res.value.hint).toMatch(/statements_digest/);
    });

    it('P2: an empty digest table with recording on is still "available, no rows"', async () => {
      vi.spyOn(ConnectionFactory, 'executeQuery').mockImplementation(async (_d, _o, sql) =>
        /@@performance_schema/.test(sql) ? [{ ps: 1, digest: 'YES' }] : [],
      );
      const res = await probeTopSql({ dialect: 'mariadb', option: {} });
      expect(res.ok && res.value.available).toBe(true);
      expect(res.ok && res.value.hint).toBeUndefined();
    });
  });
});
