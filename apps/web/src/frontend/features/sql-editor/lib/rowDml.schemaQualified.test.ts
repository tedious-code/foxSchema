/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Row edit / Data Peek writes name the table in the connection's schema.
 *
 * 2026-12-07 walks: on SQL Server, Save failed with "Invalid object name
 * 'customers'" — SQL Server has no session schema (`setCurrentSchema` is a
 * no-op there), so a bare name resolves against the login's default schema,
 * usually dbo. With a same-named dbo table the write lands there instead.
 * Oracle only worked because the login's own schema matched the connection's.
 */
import { describe, expect, it } from 'vitest';
import { buildPeekDelete, buildPeekInsert, buildPeekUpdate } from './rowDml';
import { buildDataMigratePlans, buildDestSnapshotJson, buildRestorePlansFromSnapshot } from './dataMigratePlans';
import { buildTablePreview } from '@/shared/lib/tablePreview';

const keyColumns = [{ name: 'id', resultIndex: 0 }];

const update = (dialect: string, tableName: string, schema?: string) =>
  buildPeekUpdate({
    tableName,
    dialect,
    schema,
    columns: ['id', 'name'],
    originalRow: [1, 'a'],
    draftRow: [1, 'b'],
    keyColumns,
  });
const insert = (dialect: string, tableName: string, schema?: string) =>
  buildPeekInsert({ tableName, dialect, schema, values: { name: 'x' } });
const del = (dialect: string, tableName: string, schema?: string) =>
  buildPeekDelete({ tableName, dialect, schema, columns: ['id'], row: [1], keyColumns });

const sqlOf = (plan: ReturnType<typeof update>): string => ('error' in plan ? plan.error : plan.sql);

describe('row edit / Data Peek writes are schema-qualified', () => {
  it('SQL Server: UPDATE / INSERT / DELETE name [schema].[table]', () => {
    expect(sqlOf(update('sqlserver', 'customers', 'demo_b'))).toMatch(/^UPDATE \[demo_b\]\.\[customers\] SET/);
    expect(sqlOf(insert('sqlserver', 'customers', 'demo_b'))).toMatch(/^INSERT INTO \[demo_b\]\.\[customers\] /);
    expect(sqlOf(del('sqlserver', 'customers', 'demo_b'))).toMatch(/^DELETE FROM \[demo_b\]\.\[customers\] WHERE/);
  });

  it('Oracle: folds the typed schema to the catalog case, like the session does', () => {
    // The adapter runs ALTER SESSION SET CURRENT_SCHEMA = "<schema uppercased>",
    // and the provider reads ALL_TABLES with the uppercased owner; a quoted
    // lowercase "demo_b" names a schema that does not exist.
    expect(sqlOf(update('oracle', 'CUSTOMERS', 'demo_b'))).toMatch(/^UPDATE "DEMO_B"\."CUSTOMERS" SET/);
    expect(sqlOf(insert('oracle', 'CUSTOMERS', 'demo_b'))).toMatch(/^INSERT INTO "DEMO_B"\."CUSTOMERS" /);
    expect(sqlOf(del('oracle', 'CUSTOMERS', 'demo_b'))).toMatch(/^DELETE FROM "DEMO_B"\."CUSTOMERS" WHERE/);
  });

  it('leaves an already-qualified name alone', () => {
    expect(sqlOf(update('sqlserver', 'sales.customers', 'demo_b'))).toMatch(/^UPDATE \[sales\]\.\[customers\]/);
  });

  it('does not qualify where there is no schema to name', () => {
    expect(sqlOf(update('sqlite', 'customers', 'main'))).toMatch(/^UPDATE "customers" SET/);
    expect(sqlOf(update('sqlserver', 'customers', '  '))).toMatch(/^UPDATE \[customers\] SET/);
    expect(sqlOf(update('sqlserver', 'customers'))).toMatch(/^UPDATE \[customers\] SET/);
  });

  it('the Data Peek SELECT reads the same table the writes go to', () => {
    expect(buildTablePreview('customers', 'sqlserver', 'demo_b').sql).toBe('SELECT * FROM [demo_b].[customers]');
    expect(buildTablePreview('CUSTOMERS', 'oracle', 'demo_b').sql).toBe('SELECT * FROM "DEMO_B"."CUSTOMERS"');
  });
});

describe('data migrate writes are schema-qualified', () => {
  const ops = [
    { op: 'insert' as const, keyLabel: 'id=2', sourceRow: [2, 'new'] },
    { op: 'update' as const, keyLabel: 'id=1', sourceRow: [1, 'b'], destRow: [1, 'a'] },
    { op: 'delete' as const, keyLabel: 'id=3', destRow: [3, 'gone'] },
  ];

  it.each([
    ['sqlserver', 'categories', /\[demo_b\]\.\[categories\]/],
    ['oracle', 'CATEGORIES', /"DEMO_B"\."CATEGORIES"/],
  ])('%s: every op names the destination schema', (dialect, tableName, qualified) => {
    const { plans, errors } = buildDataMigratePlans({
      tableName,
      dialect,
      schema: 'demo_b',
      sourceColumns: ['id', 'name'],
      destColumns: ['id', 'name'],
      keyNames: ['id'],
      ops: ops as never,
      includeIdentity: true,
      identityColumns: new Set(['id']),
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(3);
    for (const p of plans) expect(p.plan.sql, p.op).toMatch(qualified);
  });

  it.each([
    ['sqlserver', 'categories', /\[demo_b\]\.\[categories\]/],
    ['oracle', 'CATEGORIES', /"DEMO_B"\."CATEGORIES"/],
  ])('%s: Restore from backup writes back to the same schema', (dialect, tableName, qualified) => {
    const snapshotJson = buildDestSnapshotJson({
      tableName,
      dialect,
      connectionId: 'c1',
      destColumns: ['id', 'name'],
      sourceColumns: ['id', 'name'],
      keyNames: ['id'],
      includeIdentity: true,
      ops: ops as never,
    });
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson,
      schema: 'demo_b',
      successfulOps: ops.map((o) => ({ op: o.op, key: o.keyLabel })),
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(3);
    for (const p of plans) expect(p.plan.sql, p.op).toMatch(qualified);
  });
});
