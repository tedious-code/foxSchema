/**
 * The Down (Rollback) script must put back what the target had. A changed view
 * or routine came back with its new text, so the rollback did nothing.
 */
import { describe, expect, it } from 'vitest';
import { SqlGeneratorModule } from '@/shared/lib/sql-generator';
import type { DbObjectType, TableDiff, TableSchema } from '@/shared/lib/types';
import { generateRollbackSql, invertTableDiff } from './syncHelpers';

const object = (objectType: DbObjectType, name: string, definition: string): TableSchema => ({
  name,
  objectType,
  columns: [],
  indices: [],
  foreignKeys: [],
  definition,
});

/** What compare reports: `definition` is the source's text, or the target's when only the target has it. */
const diff = (wanted?: TableSchema, current?: TableSchema): TableDiff => ({
  tableName: (wanted ?? current)!.name.toUpperCase(),
  objectType: (wanted ?? current)!.objectType!,
  status: !current ? 'ADDED' : !wanted ? 'REMOVED' : 'MODIFIED',
  definition: (wanted ?? current)!.definition,
  columnDiffs: [],
  indexDiffs: [],
  foreignKeyDiffs: [],
  sourceTable: wanted,
  targetTable: current,
});

const rollback = (diffs: TableDiff[], dialect: string) =>
  new SqlGeneratorModule().generateMigrationSql(diffs.map(invertTableDiff), dialect, { sourceDialect: dialect });

describe('the rollback of an object that is only text', () => {
  it.each(['postgres', 'mysql', 'oracle', 'sqlserver', 'db2', 'sqlite'])('restores a changed view on %s', (dialect) => {
    const sql = rollback([diff(object('VIEW', 'v', 'SELECT 2 AS new_col'), object('VIEW', 'v', 'SELECT 1 AS old_col'))], dialect);
    expect(sql).toContain('old_col');
    expect(sql).not.toContain('new_col');
  });

  it.each(['FUNCTION', 'PROCEDURE', 'TRIGGER'] as const)('restores a changed %s', (type) => {
    const sql = rollback(
      [diff(object(type, 'r', `CREATE ${type} r /* new_body */`), object(type, 'r', `CREATE ${type} r /* old_body */`))],
      'postgres'
    );
    expect(sql).toContain('old_body');
    expect(sql).not.toContain('new_body');
  });

  it('drops a view the migration added, and recreates one it dropped', () => {
    const sql = rollback(
      [diff(object('VIEW', 'added', 'SELECT 2 AS a')), diff(undefined, object('VIEW', 'dropped', 'SELECT 1 AS b'))],
      'postgres'
    );
    expect(sql).toMatch(/DROP VIEW IF EXISTS added/);
    expect(sql).toMatch(/VIEW dropped AS\s+SELECT 1 AS b/);
  });
});

describe('generateRollbackSql', () => {
  const generator = new SqlGeneratorModule();
  const addedTable: TableSchema = {
    name: 'legacy_audit_log',
    objectType: 'TABLE',
    columns: [{ name: 'id', type: 'INT', nullable: false, primaryKey: true }],
    indices: [],
    foreignKeys: [],
  };

  it('swaps Source/Target schema headers while keeping DDL safely targeting the target schema', () => {
    const sql = generateRollbackSql(
      [diff(object('VIEW', 'v_order_summary', 'SELECT 2 AS new_col'), object('VIEW', 'v_order_summary', 'SELECT 1 AS old_col'))],
      [],
      {
        dialect: 'postgres',
        sourceSchema: 'demo_a',
        targetSchema: 'demo_b',
        nonDestructive: false,
        generator,
      }
    );
    expect(sql).toContain('-- Source Schema: DEMO_B');
    expect(sql).toContain('-- Target Schema: DEMO_A');
    expect(sql).not.toContain('-- Target Schema: DEMO_B');
    // DDL must still execute against demo_b (target), never against demo_a (source).
    expect(sql).toContain('demo_b');
    expect(sql).not.toMatch(/SET search_path TO demo_a\b/i);
  });

  it('respects No drops (nonDestructive) on MySQL rollback scripts', () => {
    const diffs = [
      diff(addedTable, undefined),
      diff(object('VIEW', 'v_order_summary', 'SELECT 1 AS a'), undefined),
    ];

    const safeSql = generateRollbackSql(diffs, diffs, {
      dialect: 'mysql',
      sourceSchema: 'demo_a',
      targetSchema: 'demo_b',
      nonDestructive: true,
      generator,
    });
    expect(safeSql).toContain('-- Non-destructive mode:');
    expect(safeSql.toUpperCase()).not.toContain('DROP TABLE');
    expect(safeSql.toUpperCase()).not.toContain('DROP VIEW');

    const fullSql = generateRollbackSql(diffs, diffs, {
      dialect: 'mysql',
      sourceSchema: 'demo_a',
      targetSchema: 'demo_b',
      nonDestructive: false,
      generator,
    });
    expect(fullSql.toUpperCase()).toContain('DROP TABLE');
    expect(fullSql.toUpperCase()).toContain('DROP VIEW');
  });
});
