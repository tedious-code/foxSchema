/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Every SELECT Fox builds for a table names the connection's schema.
 *
 * SQL Server has no session schema (`setCurrentSchema` is a no-op there), so a
 * bare `customers` resolves to the login's default schema. With two
 * connections to `demo_a` and `demo_b` in one database, a peek, a row lookup,
 * an FK drill or an orphan check read the same `dbo` table on both sides — or
 * failed with "Invalid object name". `buildTablePreview` already qualified;
 * the other builders did not. Freeform editor SQL is not rewritten: it gets
 * the hint from `unqualifiedTableNames` instead.
 */
import { describe, expect, it } from 'vitest';
import {
  buildForeignKeyDrilldown,
  buildInboundDrilldown,
  buildOrphanCount,
  buildOrphanPeek,
  buildRowLookup,
  unqualifiedTableNames,
} from './tablePreview';
import type { ForeignKeyInfo } from './types';

const fk = (over: Partial<ForeignKeyInfo> = {}): ForeignKeyInfo => ({
  name: 'fk_orders_customer',
  columns: ['customer_id'],
  referencedTable: 'customers',
  referencedColumns: ['id'],
  ...over,
});

describe('generated table SELECTs carry the connection schema (SQL Server)', () => {
  it('row lookup', () => {
    expect(buildRowLookup('customers', [{ column: 'id', value: 1 }], 'sqlserver', 'demo_b')!.sql).toBe(
      'SELECT * FROM [demo_b].[customers] WHERE [id] = @p0'
    );
  });

  it('FK drill-down to a parent the catalog named bare', () => {
    expect(buildForeignKeyDrilldown(fk(), [5], 'sqlserver', 'demo_b')!.sql).toBe(
      'SELECT * FROM [demo_b].[customers] WHERE [id] = @p0'
    );
  });

  it('FK drill-down keeps a parent schema the catalog gave', () => {
    expect(buildForeignKeyDrilldown(fk({ referencedSchema: 'ref' }), [5], 'sqlserver', 'demo_b')!.sql).toBe(
      'SELECT * FROM [ref].[customers] WHERE [id] = @p0'
    );
  });

  it('inbound drill-down', () => {
    expect(
      buildInboundDrilldown({ table: 'orders', fk: fk() }, [5], 'sqlserver', 'demo_b')!.sql
    ).toBe('SELECT * FROM [demo_b].[orders] WHERE [customer_id] = @p0');
  });

  it('orphan count and orphan peek name both tables', () => {
    for (const q of [buildOrphanCount('orders', fk(), 'sqlserver', 'demo_b')!, buildOrphanPeek('orders', fk(), 'sqlserver', 'demo_b')!]) {
      expect(q.sql).toContain('FROM [demo_b].[orders] fox_c');
      expect(q.sql).toContain('FROM [demo_b].[customers] fox_p');
    }
  });

  it('an already-qualified name is left alone, and no schema means no change', () => {
    expect(buildRowLookup('demo_a.customers', [{ column: 'id', value: 1 }], 'sqlserver', 'demo_b')!.sql).toBe(
      'SELECT * FROM [demo_a].[customers] WHERE [id] = @p0'
    );
    expect(buildRowLookup('customers', [{ column: 'id', value: 1 }], 'sqlserver')!.sql).toBe(
      'SELECT * FROM [customers] WHERE [id] = @p0'
    );
  });
});

describe('unqualifiedTableNames (freeform SQL hint)', () => {
  it('lists bare table names', () => {
    expect(unqualifiedTableNames('SELECT * FROM customers c JOIN orders o ON o.cid = c.id')).toEqual([
      'customers',
      'orders',
    ]);
    expect(unqualifiedTableNames('INSERT INTO audit_log (x) VALUES (1)')).toEqual(['audit_log']);
    expect(unqualifiedTableNames('UPDATE customers SET a = 1')).toEqual(['customers']);
    expect(unqualifiedTableNames('MERGE INTO tgt USING src ON 1 = 1 WHEN MATCHED THEN DELETE;')).toEqual(['tgt', 'src']);
  });

  it('skips qualified names, temp tables, table variables, CTEs, subqueries and functions', () => {
    expect(unqualifiedTableNames('SELECT * FROM demo_b.customers')).toEqual([]);
    expect(unqualifiedTableNames('SELECT * FROM [demo_b].[customers] JOIN db.demo_b.orders o ON 1=1')).toEqual([]);
    expect(unqualifiedTableNames('SELECT * INTO #tmp FROM demo_b.t; SELECT * FROM ##g')).toEqual([]);
    expect(unqualifiedTableNames('DECLARE @t TABLE (a int); SELECT * FROM @t')).toEqual([]);
    expect(unqualifiedTableNames('WITH recent AS (SELECT * FROM demo_b.orders) SELECT * FROM recent')).toEqual([]);
    expect(unqualifiedTableNames('SELECT * FROM (SELECT 1 AS a) x')).toEqual([]);
    expect(unqualifiedTableNames('WITH a (x) AS (SELECT 1), [b] AS (SELECT * FROM a) SELECT * FROM b JOIN t ON 1=1')).toEqual(['t']);
    expect(unqualifiedTableNames("SELECT * FROM STRING_SPLIT('a,b', ',')")).toEqual([]);
  });

  it('ignores names inside comments and string literals', () => {
    expect(unqualifiedTableNames("-- from customers\nSELECT 'from orders' AS x /* join items */")).toEqual([]);
  });
});
