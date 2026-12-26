/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SQLite only creates sqlite_stat1 after ANALYZE has been run. Probing table
 * insight before ANALYZE must return a graceful empty/advisory result (200)
 * instead of a 500 error.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionFactory } from '@foxschema/db';
import { probeTableInsight } from './table-insight.service';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('probeTableInsight (SQLite sqlite_stat1)', () => {
  it('returns an advisory empty result when SQLite has no sqlite_stat1 table yet', async () => {
    vi.spyOn(ConnectionFactory, 'executeQuery').mockRejectedValueOnce(
      new Error('no such table: sqlite_stat1')
    );

    const res = await probeTableInsight({
      dialect: 'sqlite',
      option: { database: '/tmp/demo_a.db' },
      table: 'customers',
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.table).toBe('customers');
      expect(res.value.columns).toEqual([]);
      expect(res.value.estimatedRows).toBeNull();
      expect(res.value.warning).toMatch(/ANALYZE/i);
      expect(res.value.warning).toMatch(/No statistics yet/i);
    }
  });

  it('still returns 500 for unexpected SQLite query failures', async () => {
    vi.spyOn(ConnectionFactory, 'executeQuery').mockRejectedValueOnce(
      new Error('SQLITE_CORRUPT: database disk image is malformed')
    );

    const res = await probeTableInsight({
      dialect: 'sqlite',
      option: { database: '/tmp/broken.db' },
      table: 'customers',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.failure.status).toBe(500);
      expect(res.failure.error).toMatch(/SQLITE_CORRUPT/);
    }
  });

  it('probes DuckDB using duckdb_tables() instead of sqlite_stat1', async () => {
    const spy = vi.spyOn(ConnectionFactory, 'executeQuery').mockResolvedValueOnce([
      { column_name: null, n_distinct: null, null_frac: null, estimated_rows: 128, size_bytes: null },
    ]);

    const res = await probeTableInsight({
      dialect: 'duckdb',
      option: { database: '/tmp/analytics.duckdb' },
      schema: 'main',
      table: 'events',
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const [, , sql, params] = spy.mock.calls[0]!;
    expect(sql.toLowerCase()).not.toContain('sqlite_stat1');
    expect(sql.toLowerCase()).toContain('duckdb_tables()');
    expect(params).toEqual(['main', 'events']);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.estimatedRows).toBe(128);
      expect(res.value.columns).toEqual([]);
      expect(res.value.sizeBytes).toBeNull();
    }
  });
});
