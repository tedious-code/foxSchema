/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { TableSchema } from '@/shared/lib/types';
import {
  analyzeIndexes,
  buildSafeCreateIndexSql,
  buildSafeDropIndexSql,
  buildSuggestedFkIndexName,
  quoteAdvisorIdentifier,
} from './indexAdvisor';

function makeTable(partial: Partial<TableSchema> & { name: string }): TableSchema {
  return {
    objectType: 'TABLE',
    columns: [],
    indices: [],
    foreignKeys: [],
    ...partial,
  };
}

describe('indexAdvisor — unused index detection', () => {
  it('flags non-PK, non-unique, non-FK-backing indexes with scanCount === 0 and sums reclaimable bytes', () => {
    const orders = makeTable({
      name: 'orders',
      primaryKey: { name: 'orders_pkey', columns: ['id'] },
      columns: [
        { name: 'id', type: 'bigint', nullable: false, primaryKey: true },
        { name: 'customer_id', type: 'bigint', nullable: false, primaryKey: false },
        { name: 'email', type: 'text', nullable: false, primaryKey: false },
        { name: 'status', type: 'text', nullable: false, primaryKey: false },
        { name: 'legacy_code', type: 'text', nullable: true, primaryKey: false },
      ],
      foreignKeys: [
        {
          name: 'fk_orders_customer',
          columns: ['customer_id'],
          referencedTable: 'customers',
          referencedColumns: ['id'],
        },
      ],
      indices: [
        { name: 'orders_pkey', columns: ['id'], unique: true, constraint: true },
        { name: 'uq_orders_email', columns: ['email'], unique: true },
        { name: 'idx_orders_customer', columns: ['customer_id'], unique: false },
        { name: 'idx_orders_status', columns: ['status'], unique: false },
        { name: 'idx_orders_legacy', columns: ['legacy_code'], unique: false },
      ],
    });

    const result = analyzeIndexes({
      dialect: 'postgres',
      schema: 'public',
      tables: [orders],
      fragmentationByKey: {
        'orders::orders_pkey': { frag: { scanCount: 0 }, sizeBytes: 1_000_000 },
        'orders::uq_orders_email': { frag: { scanCount: 0 }, sizeBytes: 2_000_000 },
        'orders::idx_orders_customer': { frag: { scanCount: 0 }, sizeBytes: 3_000_000 },
        'orders::idx_orders_status': { frag: { scanCount: 42 }, sizeBytes: 4_000_000 },
        'orders::idx_orders_legacy': { frag: { scanCount: 0 }, sizeBytes: 15_000_000 },
      },
    });

    const unused = result.findings.filter((f) => f.kind === 'unused');
    expect(unused).toHaveLength(1);
    expect(unused[0]!.indexName).toBe('idx_orders_legacy');
    expect(unused[0]!.severity).toBe('high');
    expect(unused[0]!.reclaimableBytes).toBe(15_000_000);
    expect(unused[0]!.sql).toBe('DROP INDEX CONCURRENTLY IF EXISTS "public"."idx_orders_legacy";');
    expect(unused[0]!.lockImpactLabel).toBe('Online / Non-blocking');
    expect(result.summary.unusedCount).toBe(1);
    expect(result.summary.reclaimableBytes).toBe(15_000_000);
    expect(result.summary.hasUsageStats).toBe(true);
  });

  it('deduplicates reclaimable bytes when an index is both unused and duplicate', () => {
    const tbl = makeTable({
      name: 'events',
      indices: [
        { name: 'idx_events_a_b', columns: ['a', 'b'], unique: false },
        { name: 'idx_events_a', columns: ['a'], unique: false },
      ],
    });

    const result = analyzeIndexes({
      dialect: 'postgres',
      schema: 'public',
      tables: [tbl],
      fragmentationByKey: {
        'events::idx_events_a_b': { frag: { scanCount: 100 }, sizeBytes: 20_000_000 },
        'events::idx_events_a': { frag: { scanCount: 0 }, sizeBytes: 8_000_000 },
      },
    });

    expect(result.summary.unusedCount).toBe(1);
    expect(result.summary.duplicateCount).toBe(1);
    expect(result.summary.reclaimableBytes).toBe(8_000_000);
  });
});

describe('indexAdvisor — duplicate & redundant prefix detection', () => {
  it('detects exact duplicates and redundant prefixes while preserving unique & partial indexes', () => {
    const tbl = makeTable({
      name: 'orders',
      primaryKey: { name: 'orders_pkey', columns: ['id'] },
      indices: [
        { name: 'orders_pkey', columns: ['id'], unique: true, constraint: true },
        // Exact duplicate pair (non-unique): should flag only idx_orders_dup_b (alphabetically later)
        { name: 'idx_orders_dup_a', columns: ['tenant_id', 'created_at'], unique: false },
        { name: 'idx_orders_dup_b', columns: ['TENANT_ID', 'created_at ASC'], unique: false },
        // Redundant prefix covered by idx_orders_dup_a (tenant_id, created_at)
        { name: 'idx_orders_tenant', columns: ['tenant_id'], unique: false },
        // Unique index on (code) MUST NOT be flagged as redundant to (code, status)
        { name: 'uq_orders_code', columns: ['code'], unique: true },
        { name: 'idx_orders_code_status', columns: ['code', 'status'], unique: false },
        // Partial index on (tenant_id) WHERE active = true MUST NOT be flagged as redundant to unfiltered index
        { name: 'idx_orders_tenant_active', columns: ['tenant_id'], unique: false, filter: 'active = true' },
        // Non-unique index duplicating PK (id)
        { name: 'idx_orders_id_redundant', columns: ['id'], unique: false },
      ],
    });

    const result = analyzeIndexes({
      dialect: 'mysql',
      schema: 'app',
      tables: [tbl],
    });

    const dups = result.findings.filter((f) => f.kind === 'duplicate');
    const flaggedNames = dups.map((d) => d.indexName).sort();
    expect(flaggedNames).toEqual([
      'idx_orders_dup_b',
      'idx_orders_id_redundant',
      'idx_orders_tenant',
    ]);

    const exactDup = dups.find((d) => d.indexName === 'idx_orders_dup_b')!;
    expect(exactDup.duplicateReason).toBe('exact');
    expect(exactDup.coveredBy).toBe('idx_orders_dup_a');
    expect(exactDup.sql).toBe(
      'ALTER TABLE `app`.`orders` DROP INDEX `idx_orders_dup_b`, ALGORITHM=INPLACE, LOCK=NONE;',
    );
    expect(exactDup.lockImpactLabel).toBe('Online (INPLACE)');

    const prefixDup = dups.find((d) => d.indexName === 'idx_orders_tenant')!;
    expect(prefixDup.duplicateReason).toBe('prefix');
    expect(prefixDup.coveredBy).toBe('idx_orders_dup_a');
    expect(prefixDup.explanation).toContain('Covered by idx_orders_dup_a');

    const pkDup = dups.find((d) => d.indexName === 'idx_orders_id_redundant')!;
    expect(pkDup.duplicateReason).toBe('exact');
    expect(pkDup.coveredBy).toBe('orders_pkey');

    // Never flag unique or partial indexes!
    expect(flaggedNames).not.toContain('uq_orders_code');
    expect(flaggedNames).not.toContain('idx_orders_tenant_active');
  });

  it('never flags a unique index as redundant to a non-unique exact match, and flags the non-unique one instead', () => {
    const tbl = makeTable({
      name: 'users',
      indices: [
        { name: 'idx_users_email', columns: ['email'], unique: false },
        { name: 'uq_users_email', columns: ['email'], unique: true },
      ],
    });

    const result = analyzeIndexes({ dialect: 'sqlite', tables: [tbl] });
    const dups = result.findings.filter((f) => f.kind === 'duplicate');
    expect(dups).toHaveLength(1);
    expect(dups[0]!.indexName).toBe('idx_users_email');
    expect(dups[0]!.coveredBy).toBe('uq_users_email');
  });

  it('does NOT flag multi-column indexes with different ASC/DESC or NULLS ordering as duplicates', () => {
    const tbl = makeTable({
      name: 'orders',
      indices: [
        { name: 'idx_orders_tc_asc', columns: ['tenant_id', 'created_at'], unique: false },
        { name: 'idx_orders_tc_desc', columns: ['tenant_id', 'created_at DESC'], unique: false },
        { name: 'idx_orders_tc_nf', columns: ['tenant_id', 'created_at DESC NULLS FIRST'], unique: false },
        { name: 'idx_orders_tc_nl', columns: ['tenant_id', 'created_at DESC NULLS LAST'], unique: false },
      ],
    });

    const result = analyzeIndexes({ dialect: 'postgres', schema: 'public', tables: [tbl] });
    expect(result.findings.filter((f) => f.kind === 'duplicate')).toHaveLength(0);
  });
});

describe('indexAdvisor — unindexed foreign key detection', () => {
  it('flags foreign keys not covered by PK or leading non-partial index prefix', () => {
    const tbl = makeTable({
      name: 'order_items',
      primaryKey: { name: 'pk_order_items', columns: ['order_id', 'line_no'] },
      foreignKeys: [
        // Covered by PK leading column (order_id)
        {
          name: 'fk_items_order',
          columns: ['order_id'],
          referencedTable: 'orders',
          referencedColumns: ['id'],
        },
        // Covered by composite index (product_id, warehouse_id)
        {
          name: 'fk_items_product',
          columns: ['product_id'],
          referencedTable: 'products',
          referencedColumns: ['id'],
        },
        // NOT covered: warehouse_id is second column of idx_items_prod_wh, not leading!
        {
          name: 'fk_items_warehouse',
          columns: ['warehouse_id'],
          referencedTable: 'warehouses',
          referencedColumns: ['id'],
        },
        // NOT covered: only a partial index exists on coupon_id
        {
          name: 'fk_items_coupon',
          columns: ['coupon_id'],
          referencedTable: 'coupons',
          referencedColumns: ['id'],
        },
      ],
      indices: [
        { name: 'idx_items_prod_wh', columns: ['product_id', 'warehouse_id'], unique: false },
        { name: 'idx_items_coupon_partial', columns: ['coupon_id'], unique: false, filter: 'coupon_id IS NOT NULL' },
      ],
    });

    const result = analyzeIndexes({
      dialect: 'postgres',
      schema: 'sales',
      tables: [tbl],
    });

    const missing = result.findings.filter((f) => f.kind === 'missing-fk');
    expect(missing.map((m) => m.foreignKeyName).sort()).toEqual([
      'fk_items_coupon',
      'fk_items_warehouse',
    ]);

    const wh = missing.find((m) => m.foreignKeyName === 'fk_items_warehouse')!;
    expect(wh.indexName).toBe('idx_order_items_warehouse_id');
    expect(wh.sql).toBe(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_order_items_warehouse_id" ON "sales"."order_items" ("warehouse_id");',
    );
    expect(wh.lockImpactLabel).toBe('Online / Non-blocking');
  });

  it('truncates long suggested FK index names to 63 chars and resolves collisions', () => {
    const existing = new Set<string>();
    const first = buildSuggestedFkIndexName(
      'very_long_enterprise_order_fulfillment_history_table',
      ['organization_account_id', 'shipping_destination_id'],
      existing,
    );
    expect(first.length).toBeLessThanOrEqual(63);
    expect(first.startsWith('idx_very_long_enterprise')).toBe(true);

    existing.add(first.toLowerCase());
    const second = buildSuggestedFkIndexName(
      'very_long_enterprise_order_fulfillment_history_table',
      ['organization_account_id', 'shipping_destination_id'],
      existing,
    );
    expect(second.length).toBeLessThanOrEqual(63);
    expect(second).not.toBe(first);
    expect(second.endsWith('_2')).toBe(true);
  });

  it('produces collision-free finding IDs for unnamed or duplicate-named foreign keys (e.g. SQLite)', () => {
    const tbl = makeTable({
      name: 'links',
      foreignKeys: [
        { name: '', columns: ['parent_id'], referencedTable: 'parents', referencedColumns: ['id'] },
        { name: '', columns: ['child_id'], referencedTable: 'children', referencedColumns: ['id'] },
      ],
    });

    const result = analyzeIndexes({ dialect: 'sqlite', tables: [tbl] });
    const missing = result.findings.filter((f) => f.kind === 'missing-fk');
    expect(missing).toHaveLength(2);
    const ids = new Set(missing.map((m) => m.id));
    expect(ids.size).toBe(2);
    expect(ids.has('missing-fk::links::idx_links_parent_id')).toBe(true);
    expect(ids.has('missing-fk::links::idx_links_child_id')).toBe(true);
  });
});

describe('indexAdvisor — dialect DDL & identifier quote escaping', () => {
  it('escapes embedded quotes and flattens newlines for double-quote, backtick, and bracket dialects', () => {
    expect(quoteAdvisorIdentifier('postgres', 'bad"name\nDROP')).toBe('"bad""name DROP"');
    expect(quoteAdvisorIdentifier('mysql', 'bad`name\r\nX')).toBe('`bad``name X`');
    expect(quoteAdvisorIdentifier('sqlserver', 'bad]name')).toBe('[bad]]name]');
  });

  it('generates dialect-appropriate safe DROP INDEX and CREATE INDEX DDL across engine families', () => {
    // Postgres / Yugabyte
    for (const d of ['postgres', 'yugabyte']) {
      const drop = buildSafeDropIndexSql({ dialect: d, schema: 'public', tableName: 't', indexName: 'idx_t' });
      expect(drop.sql).toBe('DROP INDEX CONCURRENTLY IF EXISTS "public"."idx_t";');
      expect(drop.lockImpactLabel).toBe('Online / Non-blocking');

      const create = buildSafeCreateIndexSql({ dialect: d, schema: 'public', tableName: 't', indexName: 'idx_t', columns: ['a', 'b'] });
      expect(create.sql).toBe('CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_t" ON "public"."t" ("a", "b");');
      expect(create.lockImpactLabel).toBe('Online / Non-blocking');
    }

    // CockroachDB (online natively, no CONCURRENTLY keyword)
    {
      const drop = buildSafeDropIndexSql({ dialect: 'cockroachdb', schema: 'public', tableName: 't', indexName: 'idx_t' });
      expect(drop.sql).toBe('DROP INDEX IF EXISTS "public"."idx_t";');
      expect(drop.lockImpactLabel).toBe('Online (native)');

      const create = buildSafeCreateIndexSql({ dialect: 'cockroachdb', schema: 'public', tableName: 't', indexName: 'idx_t', columns: ['a', 'b'] });
      expect(create.sql).toBe('CREATE INDEX IF NOT EXISTS "idx_t" ON "public"."t" ("a", "b");');
      expect(create.lockImpactLabel).toBe('Online (native)');
    }

    // MySQL / MariaDB / TiDB
    for (const d of ['mysql', 'mariadb', 'tidb']) {
      const drop = buildSafeDropIndexSql({ dialect: d, schema: 'app', tableName: 't', indexName: 'idx_t' });
      expect(drop.sql).toBe('ALTER TABLE `app`.`t` DROP INDEX `idx_t`, ALGORITHM=INPLACE, LOCK=NONE;');
      expect(drop.lockImpactLabel).toBe('Online (INPLACE)');

      const create = buildSafeCreateIndexSql({ dialect: d, schema: 'app', tableName: 't', indexName: 'idx_t', columns: ['a'] });
      expect(create.sql).toBe('ALTER TABLE `app`.`t` ADD INDEX `idx_t` (`a`), ALGORITHM=INPLACE, LOCK=NONE;');
      expect(create.lockImpactLabel).toBe('Online (INPLACE)');
    }

    // SQL Server / Azure SQL (no WITH (ONLINE = ON) so Standard/Express editions don't fail with Msg 1712)
    for (const d of ['sqlserver', 'azuresql']) {
      const drop = buildSafeDropIndexSql({ dialect: d, schema: 'dbo', tableName: 'orders', indexName: 'idx_o' });
      expect(drop.sql).toBe('DROP INDEX [idx_o] ON [dbo].[orders];');
      expect(drop.lockImpactLabel).toBe('Metadata / Brief lock');

      const create = buildSafeCreateIndexSql({ dialect: d, schema: 'dbo', tableName: 'orders', indexName: 'idx_o', columns: ['cust_id'] });
      expect(create.sql).toBe('CREATE INDEX [idx_o] ON [dbo].[orders] ([cust_id]);');
      expect(create.lockImpactLabel).toBe('Standard lock (add WITH (ONLINE = ON) on Enterprise)');
    }

    // Oracle, Db2 (schema uppercased, table/index exact), SQLite, DuckDB
    expect(buildSafeDropIndexSql({ dialect: 'oracle', schema: 'HR', tableName: 'EMP', indexName: 'IDX_EMP' }).sql)
      .toBe('DROP INDEX "HR"."IDX_EMP";');
    expect(buildSafeDropIndexSql({ dialect: 'db2', schema: 'app', tableName: 'emp', indexName: 'idx_emp' }).sql)
      .toBe('DROP INDEX "APP"."idx_emp";');
    expect(buildSafeCreateIndexSql({ dialect: 'db2', schema: 'app', tableName: 'emp', indexName: 'idx_emp', columns: ['dept_id'] }).sql)
      .toBe('CREATE INDEX "APP"."idx_emp" ON "APP"."emp" ("dept_id");');
    expect(buildSafeDropIndexSql({ dialect: 'sqlite', schema: 'main', tableName: 'emp', indexName: 'idx_emp' }).sql)
      .toBe('DROP INDEX IF EXISTS "idx_emp";');
    expect(buildSafeDropIndexSql({ dialect: 'duckdb', schema: 'main', tableName: 'emp', indexName: 'idx_emp' }).sql)
      .toBe('DROP INDEX IF EXISTS "main"."idx_emp";');

    // Redshift & ClickHouse return clean unsupported notice without invalid DDL
    const sampleTable = makeTable({
      name: 'events',
      foreignKeys: [{ name: 'fk_e', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'] }],
    });
    for (const d of ['redshift', 'clickhouse']) {
      const res = analyzeIndexes({ dialect: d, schema: 'public', tables: [sampleTable] });
      expect(res.findings).toHaveLength(0);
      expect(res.unsupportedReason).toBeTruthy();
    }
  });
});
