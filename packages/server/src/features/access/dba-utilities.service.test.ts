/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server Insights probes (Utilities → Server Insights) against a real SQLite file.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { probeDbaUtility } from './dba-utilities.service';
import { ConnectionFactory } from '@foxschema/db';

const dbPath = join(tmpdir(), `fox-dba-util-test-${process.pid}.db`);
const option = { connectionString: dbPath };

describe('probeDbaUtility against a real SQLite file', () => {
  beforeAll(async () => {
    // A killed run leaves the file behind and PIDs get recycled — start clean.
    rmSync(dbPath, { force: true });
    // better-sqlite3 ships no type declarations (the sqlite adapter loads it
    // untyped via createRequire too) — suppress for this seeding-only usage.
    // @ts-expect-error no type declarations for better-sqlite3
    const mod = (await import('better-sqlite3')) as { default: new (path: string) => { exec(sql: string): void; close(): void } };
    const Database = mod.default;
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, status TEXT);
      CREATE INDEX idx_orders_customer ON orders (customer_id);
      INSERT INTO orders (customer_id, status) VALUES (1, 'open'), (2, 'shipped'), (3, 'open');
    `);
    db.close();
  });

  afterAll(async () => {
    await ConnectionFactory.closeAll().catch(() => {});
    rmSync(dbPath, { force: true });
  });

  it('system info reports the database file size and SQLite version', async () => {
    const probed = await probeDbaUtility({ dialect: 'sqlite', option, kind: 'system' });
    expect(probed.ok).toBe(true);
    if (!probed.ok) return;
    expect(probed.value.kind).toBe('system');
    expect(probed.value.mode).toBe('estimated');
    expect(probed.value.system?.storageUsedBytes).toBeGreaterThan(0);
    expect(probed.value.system?.serverVersion).toMatch(/^3\./);
  });

  it('object sizes list tables and indexes with dbstat byte counts', async () => {
    const probed = await probeDbaUtility({ dialect: 'sqlite', option, kind: 'sizes' });
    expect(probed.ok).toBe(true);
    if (!probed.ok) return;

    const sizes = probed.value.sizes ?? [];
    const table = sizes.find((s) => s.objectName === 'orders');
    expect(table).toMatchObject({ objectType: 'table', tableName: 'orders' });
    expect(table?.totalBytes).toBeGreaterThan(0);

    const index = sizes.find((s) => s.objectName === 'idx_orders_customer');
    expect(index).toMatchObject({ objectType: 'index', tableName: 'orders' });
    expect(index?.totalBytes).toBeGreaterThan(0);
  });

  it.each(['pool', 'sessions'] as const)(
    '%s is unsupported for an embedded engine',
    async (kind) => {
      const probed = await probeDbaUtility({ dialect: 'sqlite', option, kind });
      expect(probed.ok).toBe(false);
      if (probed.ok) return;
      expect(probed.failure.status).toBe(400);
      expect(probed.failure.support.query).toBe(false);
      expect(probed.failure.error).toMatch(/embedded/i);
    }
  );

  it('a connection failure surfaces as a 500 with the dialect hint attached', async () => {
    const probed = await probeDbaUtility({
      dialect: 'sqlite',
      option: { connectionString: join(tmpdir(), 'fox-dba-util-missing-dir', 'nope.db') },
      kind: 'system',
    });
    expect(probed.ok).toBe(false);
    if (probed.ok) return;
    expect(probed.failure.status).toBe(500);
    expect(probed.failure.error).toMatch(/—/);
  });
});

describe('probeDbaUtility Redshift svv_table_info fallback', () => {
  it('falls back to PostgreSQL pg_total_relation_size when svv_table_info does not exist', async () => {
    const spy = vi.spyOn(ConnectionFactory, 'executeQuery');
    spy
      .mockRejectedValueOnce(new Error('relation "svv_table_info" does not exist'))
      .mockResolvedValueOnce([
        {
          schema_name: 'demo_a',
          object_name: 'customers',
          object_type: 'table',
          table_name: 'customers',
          total_bytes: 16384,
          data_bytes: 8192,
          index_bytes: 8192,
          row_count: 42,
        },
      ]);
    try {
      const probed = await probeDbaUtility({
        dialect: 'redshift',
        option: { host: 'localhost', port: 5439, database: 'dev' },
        kind: 'sizes',
        schema: 'demo_a',
      });
      expect(probed.ok).toBe(true);
      if (!probed.ok) return;
      expect(probed.value.sizes).toHaveLength(1);
      expect(probed.value.sizes?.[0]).toMatchObject({
        schemaName: 'demo_a',
        objectName: 'customers',
        totalBytes: 16384,
      });
      expect(probed.value.warning).toMatch(/svv_table_info/i);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[1]?.[2]).toContain('pg_total_relation_size');
    } finally {
      spy.mockRestore();
    }
  });

  it('returns an empty sizes list (HTTP 200) if both svv_table_info and the fallback catalog query fail', async () => {
    const spy = vi.spyOn(ConnectionFactory, 'executeQuery');
    spy
      .mockRejectedValueOnce(new Error('ERROR: permission denied for relation svv_table_info'))
      .mockRejectedValueOnce(new Error('ERROR: permission denied for table pg_class'));
    try {
      const probed = await probeDbaUtility({
        dialect: 'redshift',
        option: { host: 'localhost', port: 5439, database: 'dev' },
        kind: 'sizes',
        schema: 'demo_a',
      });
      expect(probed.ok).toBe(true);
      if (!probed.ok) return;
      expect(probed.value.sizes).toEqual([]);
      expect(probed.value.warning).toMatch(/svv_table_info/i);
    } finally {
      spy.mockRestore();
    }
  });

  it('still returns 500 on genuine connection errors for Redshift sizes', async () => {
    const spy = vi.spyOn(ConnectionFactory, 'executeQuery');
    spy.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:5439'));
    try {
      const probed = await probeDbaUtility({
        dialect: 'redshift',
        option: { host: 'localhost', port: 5439, database: 'dev' },
        kind: 'sizes',
      });
      expect(probed.ok).toBe(false);
      if (probed.ok) return;
      expect(probed.failure.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
  });
});
