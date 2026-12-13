/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Revert drops objects in dependency order.
 *
 * The 2026-12-07 walk: reverting Oracle DEMO_B ran ten DROPs and then failed
 * with ORA-02449 dropping CATEGORIES while a foreign key still pointed at it —
 * the table holding that key survived the revert, so its FK was only dropped
 * in the ALTER phase, after the DROP phase had already tried the parent. The
 * ten earlier drops were committed (Oracle DDL autocommits). The PostgreSQL
 * walk saw the same shape three ways: table before the FK, function before the
 * trigger that calls it, type before the column that uses it.
 */
import { describe, expect, it } from 'vitest';
import type { ForeignKeyInfo, TableSchema } from '@foxschema/sql';
import { canonicalizeObject } from './canonical.js';
import { hydrateTableSchemas } from './hydrate.js';
import { buildRevertMigration } from './revert-sql.js';

function table(
  name: string,
  columns: Array<[string, string]>,
  extra: Partial<TableSchema> = {}
): TableSchema {
  return {
    name,
    objectType: 'TABLE',
    columns: columns.map(([col, type]) => ({ name: col, type, nullable: col !== 'id', primaryKey: col === 'id' })),
    indices: [],
    foreignKeys: [],
    primaryKey: { columns: ['id'] },
    ...extra,
  };
}

const fk = (name: string, column: string, referencedTable: string): ForeignKeyInfo => ({
  name,
  columns: [column],
  referencedTable,
  referencedColumns: ['id'],
});

/** Through the store's own round trip, as `planRevert` sees the snapshots. */
const stored = (tables: TableSchema[]): TableSchema[] =>
  hydrateTableSchemas(tables.flatMap((t) => canonicalizeObject(t)));

const indexOfMatch = (statements: string[], pattern: RegExp): number =>
  statements.findIndex((s) => pattern.test(s));

describe('revert drop order', () => {
  it('Oracle: drops the FK of a surviving child before the parent table it points at', async () => {
    const current = stored([
      table('CATEGORIES', [['id', 'NUMBER(10)']]),
      table('PRODUCTS', [['id', 'NUMBER(10)'], ['category_id', 'NUMBER(10)']], {
        foreignKeys: [fk('FK_PRODUCTS_CATEGORY', 'category_id', 'CATEGORIES')],
      }),
    ]);
    const target = stored([table('PRODUCTS', [['id', 'NUMBER(10)'], ['category_id', 'NUMBER(10)']])]);

    const { statements } = await buildRevertMigration(current, target, 'oracle', {
      sourceSchema: 'DEMO_B',
      targetSchema: 'DEMO_B',
    });

    const dropFk = indexOfMatch(statements, /DROP CONSTRAINT FK_PRODUCTS_CATEGORY/);
    const dropParent = indexOfMatch(statements, /DROP TABLE[^']*CATEGORIES/);
    expect(dropFk).toBeGreaterThanOrEqual(0);
    expect(dropParent).toBeGreaterThanOrEqual(0);
    expect(dropFk).toBeLessThan(dropParent);
    // Oracle has no DROP CONSTRAINT IF EXISTS: a second drop of the same FK in
    // the ALTER phase would fail with ORA-02443 after the parent is gone.
    expect(statements.filter((s) => /DROP CONSTRAINT FK_PRODUCTS_CATEGORY/.test(s))).toHaveLength(1);
  });

  it('Oracle: a dropped table takes the foreign keys of tables outside the plan with it', async () => {
    // Selective revert: only CATEGORIES is in the plan, the referencing table
    // is not, so no FK drop can be generated for it.
    const current = stored([table('CATEGORIES', [['id', 'NUMBER(10)']])]);
    const { statements } = await buildRevertMigration(current, [], 'oracle', {
      sourceSchema: 'DEMO_B',
      targetSchema: 'DEMO_B',
    });
    expect(statements.join('\n')).toMatch(/DROP TABLE[^;']*CATEGORIES CASCADE CONSTRAINTS/);
  });

  it('Oracle: drops a removed child table before its removed parent', async () => {
    const current = stored([
      table('CATEGORIES', [['id', 'NUMBER(10)']]),
      table('PRODUCTS', [['id', 'NUMBER(10)'], ['category_id', 'NUMBER(10)']], {
        foreignKeys: [fk('FK_PRODUCTS_CATEGORY', 'category_id', 'CATEGORIES')],
      }),
    ]);
    const { statements } = await buildRevertMigration(current, [], 'oracle', {
      sourceSchema: 'DEMO_B',
      targetSchema: 'DEMO_B',
    });
    expect(indexOfMatch(statements, /DROP TABLE[^']*PRODUCTS/)).toBeLessThan(
      indexOfMatch(statements, /DROP TABLE[^']*CATEGORIES/)
    );
  });

  it('PostgreSQL: drops the FK of a surviving child before the parent table', async () => {
    const current = stored([
      table('categories', [['id', 'integer']]),
      table('products', [['id', 'integer'], ['category_id', 'integer']], {
        foreignKeys: [fk('fk_products_category', 'category_id', 'categories')],
      }),
    ]);
    const target = stored([table('products', [['id', 'integer'], ['category_id', 'integer']])]);
    const { statements } = await buildRevertMigration(current, target, 'postgres', {
      sourceSchema: 'demo_b',
      targetSchema: 'demo_b',
    });
    const dropFk = indexOfMatch(statements, /DROP CONSTRAINT IF EXISTS fk_products_category/i);
    const dropParent = indexOfMatch(statements, /DROP TABLE IF EXISTS demo_b\.categories/);
    expect(dropFk).toBeGreaterThanOrEqual(0);
    expect(dropFk).toBeLessThan(dropParent);
  });

  it('PostgreSQL: drops a trigger before the function it calls', async () => {
    const trigger = {
      name: 'trg_orders_touch',
      timing: 'BEFORE',
      event: 'UPDATE',
      definition:
        'CREATE TRIGGER trg_orders_touch BEFORE UPDATE ON demo_b.orders FOR EACH ROW EXECUTE FUNCTION demo_b.touch_updated_at()',
    };
    const fn: TableSchema = {
      name: 'touch_updated_at',
      objectType: 'FUNCTION',
      definition:
        "CREATE OR REPLACE FUNCTION demo_b.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;",
      columns: [],
      indices: [],
      foreignKeys: [],
    };
    const current = stored([
      fn,
      table('orders', [['id', 'integer'], ['updated_at', 'timestamp']], { triggers: [trigger] }),
    ]);
    const target = stored([table('orders', [['id', 'integer'], ['updated_at', 'timestamp']])]);
    const { statements } = await buildRevertMigration(current, target, 'postgres', {
      sourceSchema: 'demo_b',
      targetSchema: 'demo_b',
    });
    const dropTrigger = indexOfMatch(statements, /DROP TRIGGER IF EXISTS trg_orders_touch/);
    const dropFunction = indexOfMatch(statements, /DROP FUNCTION[^;]*touch_updated_at/);
    expect(dropTrigger).toBeGreaterThanOrEqual(0);
    expect(dropFunction).toBeGreaterThanOrEqual(0);
    expect(dropTrigger).toBeLessThan(dropFunction);
    expect(statements.filter((s) => /DROP TRIGGER IF EXISTS trg_orders_touch/.test(s))).toHaveLength(1);
  });

  it('PostgreSQL: drops a column before the type it uses', async () => {
    const mood: TableSchema = {
      name: 'mood',
      objectType: 'TYPE',
      userType: { metaType: 'E', labels: ['sad', 'ok', 'happy'] },
      columns: [],
      indices: [],
      foreignKeys: [],
    } as TableSchema;
    const current = stored([mood, table('person', [['id', 'integer'], ['current_mood', 'mood']])]);
    const target = stored([table('person', [['id', 'integer']])]);
    const { statements } = await buildRevertMigration(current, target, 'postgres', {
      sourceSchema: 'demo_b',
      targetSchema: 'demo_b',
    });
    const dropColumn = indexOfMatch(statements, /DROP COLUMN[^;]*current_mood/);
    const dropType = indexOfMatch(statements, /DROP TYPE[^;]*mood/);
    expect(dropColumn).toBeGreaterThanOrEqual(0);
    expect(dropType).toBeGreaterThanOrEqual(0);
    expect(dropColumn).toBeLessThan(dropType);
  });
});
