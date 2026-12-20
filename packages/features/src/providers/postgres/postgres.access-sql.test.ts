/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The ownership note the PostgreSQL-family emitter adds for ALTER / DROP.
 * P2 (2026-12-07): on CockroachDB it read "PostgreSQL has no ALTER or DROP
 * privilege" — even right under a GRANT that included DROP, which CockroachDB
 * does grant on tables and views.
 */
import { describe, expect, it } from 'vitest';
import { buildAccessSql } from '../../modules/access/access-sql';
import type { AccessPermission, PermissionRequest } from '../../modules/access/intent';

const principal = { type: 'user' as const, name: 'u' };
const sql = (dialect: string, req: PermissionRequest): string => {
  const r = buildAccessSql(req, dialect);
  if ('error' in r) throw new Error(r.error);
  return r.statements.map((s) => s.sql).join('\n');
};
const onTable = (permissions: AccessPermission[]): PermissionRequest => ({
  principal, action: 'grant', permissions, scope: { type: 'tables', schema: 'app', tables: ['orders'] },
});
const onSchema = (permissions: AccessPermission[]): PermissionRequest => ({
  principal, action: 'grant', permissions, scope: { type: 'schema', schema: 'app' },
});

describe('ownership note in the PostgreSQL-family emitter', () => {
  it('CockroachDB: a DROP the GRANT already carries gets no ownership note', () => {
    const out = sql('cockroachdb', onTable(['read', 'drop-object']));
    expect(out).toMatch(/GRANT SELECT, DROP ON "app"\."orders"/);
    expect(out).not.toMatch(/ALTER or DROP|owning_role/);
  });

  it('CockroachDB: ALTER is explained in CockroachDB terms', () => {
    const out = sql('cockroachdb', onTable(['read', 'alter-object', 'drop-object']));
    expect(out).toMatch(/-- CockroachDB has no ALTER privilege/);
    expect(out).not.toMatch(/PostgreSQL/);
  });

  it('names the engine in use', () => {
    expect(sql('postgres', onSchema(['alter-object']))).toMatch(/-- PostgreSQL has no ALTER or DROP privilege/);
    expect(sql('yugabytedb', onSchema(['alter-object']))).toMatch(/-- YugabyteDB has no ALTER or DROP privilege/);
    const rs = sql('redshift', onSchema(['drop-object']));
    expect(rs).toMatch(/-- Amazon Redshift/);
    expect(rs).not.toMatch(/PostgreSQL/);
    expect(sql('cockroachdb', onSchema(['drop-object']))).toMatch(/-- CockroachDB/);
  });

  it('PostgreSQL still gets the note for a table DROP (it has no DROP privilege)', () => {
    expect(sql('postgres', onTable(['read', 'drop-object']))).toMatch(/-- PostgreSQL has no ALTER or DROP privilege/);
  });
});
