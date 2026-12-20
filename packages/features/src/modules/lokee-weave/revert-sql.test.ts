/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { TableSchema } from '@foxschema/sql';
import { canonicalizeObject } from './canonical.js';
import { hydrateTableSchemas } from './hydrate.js';
import { buildRevertMigration } from './revert-sql.js';

function table(columns: Array<[string, string, boolean?]>): TableSchema {
  return {
    name: 'customer',
    objectType: 'TABLE',
    columns: columns.map(([name, type, nullable]) => ({
      name,
      type,
      nullable: nullable ?? true,
      primaryKey: name === 'id',
    })),
    indices: [],
    foreignKeys: [],
    primaryKey: { columns: ['id'] },
  };
}

describe('buildRevertMigration', () => {
  it('emits DROP COLUMN when reverting a later add', async () => {
    const v1 = table([
      ['id', 'integer', false],
      ['email', 'varchar(100)'],
    ]);
    const v2 = table([
      ['id', 'integer', false],
      ['email', 'varchar(100)'],
      ['phone', 'varchar(20)'],
    ]);
    const current = hydrateTableSchemas(canonicalizeObject(v2));
    const target = hydrateTableSchemas(canonicalizeObject(v1));
    const { statements } = await buildRevertMigration(current, target, 'postgres');
    const sql = statements.join('\n').toLowerCase();
    expect(sql).toMatch(/drop column/i);
    expect(sql).toMatch(/phone/i);
  });

  it('emits nothing when the snapshots already match', async () => {
    const snap = table([
      ['id', 'integer', false],
      ['email', 'varchar(100)'],
    ]);
    const tables = hydrateTableSchemas(canonicalizeObject(snap));
    const { statements, steps } = await buildRevertMigration(tables, tables, 'postgres');
    expect(statements).toEqual([]);
    expect(steps.filter((s) => !s.skipped && s.statements.length > 0)).toEqual([]);
  });
});

describe('same-engine revert keeps quoted lowercase names (Oracle, Db2)', () => {
  const orders: TableSchema = {
    name: 'orders',
    objectType: 'TABLE',
    columns: [{ name: 'Id', type: 'NUMBER(10)', nullable: false, primaryKey: true }, { name: 'NAME', type: 'VARCHAR2(50)', nullable: true, primaryKey: false }],
    indices: [],
    foreignKeys: [],
    primaryKey: { columns: ['Id'] },
  };

  // The generator folds names when the mapping names no source engine; a
  // revert is one engine by construction, so it must say so.
  it.each(['oracle', 'db2'])('%s: reverting a dropped "orders" recreates "orders", not ORDERS', async (dialect) => {
    for (const mapping of [undefined, { sourceSchema: 'APP', targetSchema: 'APP' }]) {
      const { statements } = await buildRevertMigration([], [orders], dialect, mapping);
      const create = statements.find((s) => s.startsWith('CREATE TABLE'));
      expect(create, JSON.stringify(mapping)).toMatch(/CREATE TABLE (APP\.)?"orders" \(/);
      expect(create).toContain('"Id"');
      expect(create).toMatch(/\bNAME VARCHAR2/);
    }
  });
});
