/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * P2 (2026-12-07): the permission grid read CockroachDB as PostgreSQL. Checked
 * on CockroachDB v26.4: DROP is a per-object privilege on tables and views
 * (PostgreSQL has none, so the grid greyed it out with PostgreSQL's ownership
 * sentence); ALTER and INDEX are refused on any object; views are read-only
 * (INSERT into one is 42809); routines take EXECUTE only.
 *
 * And SQL Server: no cell offered for a privilege SQL Server lacks.
 */
import { describe, expect, it } from 'vitest';
import { buildAccessSql } from './access-sql';
import { cellSupport, compileObjectGrid, gridColumnsFor, type GridObjectKind, type GridRow } from './object-grid';

const available = (dialect: string, kind: GridObjectKind) =>
  gridColumnsFor(dialect, kind).filter((c) => c.support.available).map((c) => c.permission);

describe('CockroachDB grid', () => {
  it('offers exactly what CockroachDB grants per object', () => {
    expect(available('cockroachdb', 'table')).toEqual(['read', 'insert', 'update', 'delete', 'reference', 'trigger-object', 'drop-object']);
    expect(available('cockroachdb', 'view')).toEqual(['read', 'reference', 'drop-object']);
    expect(available('cockroachdb', 'procedure')).toEqual(['execute-procedure']);
    expect(available('cockroachdb', 'function')).toEqual(['execute-function']);
  });

  it('explains unavailable cells in CockroachDB terms, never PostgreSQL ones', () => {
    for (const kind of ['table', 'view', 'procedure', 'function'] as const) {
      for (const c of gridColumnsFor('cockroachdb', kind).filter((x) => !x.support.available)) {
        expect(c.support.reason, `${kind}/${c.permission}`).toMatch(/CockroachDB/);
        expect(c.support.reason).not.toMatch(/PostgreSQL/);
      }
    }
    expect(cellSupport('cockroachdb', 'table', 'alter-object').reason).toMatch(/CREATE on the table/);
  });

  it('compiles a DROP grant into SQL', () => {
    const rows: GridRow[] = [{ kind: 'table', name: 'orders', schema: 'app', permissions: ['read', 'drop-object'] }];
    const [req] = compileObjectGrid(rows, { dialect: 'cockroachdb', principal: { type: 'user', name: 'u' }, action: 'grant', schema: 'app' });
    const r = buildAccessSql(req!, 'cockroachdb');
    if ('error' in r) throw new Error(r.error);
    expect(r.statements.map((s) => s.sql).join('\n')).toMatch(/GRANT .*DROP.* ON .*orders/);
  });

  it('PostgreSQL keeps its own table', () => {
    expect(available('postgres', 'table')).toEqual(['read', 'insert', 'update', 'delete', 'reference', 'trigger-object']);
    expect(cellSupport('postgres', 'table', 'drop-object').reason).toMatch(/PostgreSQL/);
  });
});

describe('SQL Server grid', () => {
  it('offers only privileges SQL Server has, and says why the rest are missing', () => {
    expect(available('sqlserver', 'table')).toEqual(['read', 'insert', 'update', 'delete', 'reference', 'alter-object']);
    for (const p of ['index-object', 'trigger-object', 'drop-object'] as const) {
      expect(cellSupport('sqlserver', 'table', p).reason).toMatch(/SQL Server/);
    }
  });
});
