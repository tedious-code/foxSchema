/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Access that does not sit on the table's own row: wider grants, DENY, PUBLIC,
 * superusers and single columns. Each case here was answered wrongly until the
 * live test (access-enforced-live.test.ts) signed in as the account and tried.
 */
import { describe, expect, it } from 'vitest';
import {
  buildDbAccessPrivilegeQueries,
  buildGrantRevokeSql,
  normalizeDbPrivileges,
  type DbPrincipal,
  type DbPrivilege,
} from './db-access.js';
import { buildAccessReport, principalsWithAccessTo, resolveEffectiveAccess } from './effective.js';
import { buildAccessSql } from './access-sql.js';
import type { PermissionRequest } from './intent.js';
import { diffAccessDesired } from './access-diff.js';
import { describeHeldPrivilege, splitHeldPrivileges } from './object-grid.js';
import { groupPrivileges, privilegeTargetLabel } from './privilege-groups.js';

const user = (name: string, over: Partial<DbPrincipal> = {}): DbPrincipal => ({
  name, kind: 'user', canLogin: true, memberOf: [], members: [], ...over,
});
const grant = (over: Partial<DbPrivilege>): DbPrivilege => ({
  grantee: 'ann', privilege: 'SELECT', objectType: 'TABLE', objectSchema: 'app', objectName: 'pay',
  grantable: false, grantor: null, state: 'grant', ...over,
});
const who = (privileges: DbPrivilege[], principals = [user('ann'), user('bob')]) =>
  Object.fromEntries(
    principalsWithAccessTo({ principals, privileges, schema: 'app', object: 'pay' }).map((w) => [w.principal, w.permissions])
  );

describe('who can access this object', () => {
  it.each([
    ['its schema', { objectType: 'SCHEMA', objectName: null }],
    ['the database', { objectType: 'DATABASE', objectSchema: null, objectName: null }],
    ['the whole server', { objectType: 'GLOBAL', objectSchema: null, objectName: null }],
    ['every table (Oracle)', { objectType: 'SYSTEM', objectSchema: null, objectName: null, privilege: 'SELECT ANY TABLE' }],
    ['its schema (Db2)', { objectType: 'SCHEMA', objectName: null, privilege: 'SELECTIN' }],
  ] as Array<[string, Partial<DbPrivilege>]>)('counts a grant on %s', (_where, over) => {
    expect(who([grant(over)])).toEqual({ ann: ['read'] });
  });

  it('does not count another schema, or a system privilege with no table in it', () => {
    expect(who([grant({ objectType: 'SCHEMA', objectSchema: 'other', objectName: null })])).toEqual({});
    expect(who([grant({ objectType: 'SYSTEM', objectSchema: null, objectName: null, privilege: 'CREATE TABLE' })])).toEqual({});
  });

  it('gives everyone what PUBLIC holds', () => {
    expect(who([grant({ grantee: 'PUBLIC' })])).toEqual({ ann: ['read'], bob: ['read'] });
  });

  it('names a superuser with no grant at all', () => {
    expect(who([], [user('root', { superuser: true }), user('bob')])).toHaveProperty('root', expect.arrayContaining(['read', 'delete']));
  });

  it('a DENY on the schema beats a grant on the table', () => {
    const deny = grant({ objectType: 'SCHEMA', objectName: null, state: 'deny' });
    expect(who([grant({}), deny])).toEqual({});
    const inspector = resolveEffectiveAccess({ principal: 'ann', principals: [user('ann')], privileges: [grant({}), deny] });
    expect(inspector.summary.find((s) => s.permission === 'read')!.granted).toBe(false);
  });

  it('one column is not the table', () => {
    expect(who([grant({ objectType: 'COLUMN', columnName: 'id' })])).toEqual({});
  });

  it('a ClickHouse partial revoke cuts only its own holder’s grant', () => {
    const wide = { objectType: 'SCHEMA', objectName: null } as const;
    const except = grant({ grantee: 'r1', state: 'deny', exception: true });
    const ann = [user('ann', { memberOf: ['r1', 'r2'] }), user('r1', { kind: 'role' }), user('r2', { kind: 'role' })];
    expect(who([grant({ grantee: 'r1', ...wide }), except], ann)).toEqual({});
    expect(who([grant({ grantee: 'r1', ...wide }), except, grant({ grantee: 'r2', ...wide })], ann)).toEqual({ ann: ['read'], r2: ['read'] });
  });
});

describe('the Inspector and the report', () => {
  it('says what everyone holds instead of leaving it out', () => {
    const r = resolveEffectiveAccess({ principal: 'ann', principals: [user('ann')], privileges: [grant({ grantee: 'PUBLIC' })] });
    expect(r.objects).toEqual([]);
    expect(r.warnings.join()).toMatch(/1 object through PUBLIC: app\.pay/);
  });

  it('a superuser is the highest risk, whatever it was granted', () => {
    const r = buildAccessReport({ principals: [user('root', { superuser: true })], privileges: [] });
    expect(r.principals[0]).toMatchObject({ principal: 'root', accessType: 'Full Access', risk: 'critical' });
    expect(r.findings[0]!.message).toMatch(/superuser/);
  });
});

describe('column grants', () => {
  const [row] = normalizeDbPrivileges([
    { grantee: 'ann', privilege: 'SELECT (Id)', object_type: 'COLUMN', object_schema: 'app', object_name: 'pay' },
  ]);

  it('reads the column apart from the privilege, and says so on every screen', () => {
    expect(row).toMatchObject({ privilege: 'SELECT', columnName: 'Id', objectType: 'COLUMN' });
    expect(describeHeldPrivilege(row!)).toBe('SELECT (Id) on app.pay');
    expect(privilegeTargetLabel(groupPrivileges([row!], 'postgres')[0]!)).toBe('app.pay (column Id)');
  });

  it('does not tick the table in the grid', () => {
    const { held, elsewhere } = splitHeldPrivileges([row!], [{ schema: 'app', kind: 'table', name: 'pay' }], 'postgres');
    expect(held.size).toBe(0);
    expect(elsewhere).toEqual([row]);
  });

  it('revokes the column, or says why it cannot', () => {
    const revoke = (dialect: string) => buildGrantRevokeSql({ dialect, action: 'revoke', ...row! });
    expect(revoke('postgres')).toEqual({ sql: 'REVOKE SELECT ("Id") ON TABLE "app"."pay" FROM "ann";' });
    expect(revoke('sqlserver')).toEqual({ sql: 'REVOKE SELECT ([Id]) ON OBJECT::[app].[pay] FROM [ann];' });
    expect(revoke('oracle')).toEqual({ error: expect.stringMatching(/cannot revoke one column/) });
  });

  it('every engine that has column grants reads them on its first rung', () => {
    for (const dialect of ['postgres', 'cockroachdb', 'yugabytedb', 'mysql', 'mariadb', 'tidb', 'sqlserver', 'oracle', 'db2', 'clickhouse']) {
      expect(buildDbAccessPrivilegeQueries({ dialect })[0]!.sql, dialect).toMatch(/'COLUMN'/);
    }
  });
});

describe('Insight compares in the engine’s own words', () => {
  const desired = (scope: PermissionRequest['scope']): Parameters<typeof diffAccessDesired>[0] => {
    const principal = { type: 'user' as const, name: 'ann' };
    return { principal, requests: [{ principal, action: 'grant', permissions: ['read'], scope }] };
  };
  it.each([
    ['Db2 SELECTIN', { type: 'schema', schema: 'app' }, { privilege: 'SELECTIN', objectType: 'SCHEMA', objectName: null }],
    ['MySQL db.*', { type: 'database', database: 'app' }, { objectType: 'SCHEMA', objectName: null }],
    ['SQL Server database', { type: 'database', database: 'app' }, { objectType: 'DATABASE', objectSchema: null, objectName: null }],
    ['one column', { type: 'columns', schema: 'app', table: 'pay', columns: ['id'] }, { objectType: 'COLUMN', columnName: 'id' }],
  ] as Array<[string, PermissionRequest['scope'], Partial<DbPrivilege>]>)('%s matches what was asked for', (_n, scope, over) => {
    expect(diffAccessDesired(desired(scope), [grant(over)]).summary).toEqual({ match: 1, missing: 0, extra: 0, denied: 0 });
  });
});

describe('ClickHouse grants', () => {
  const principal = { type: 'user' as const, name: 'ann' };
  const sql = (permissions: PermissionRequest['permissions'], scope: PermissionRequest['scope'], action: 'grant' | 'revoke' = 'grant') => {
    const built = buildAccessSql({ principal, action, permissions, scope }, 'clickhouse');
    if ('error' in built) throw new Error(built.error);
    return built.statements.map((s) => s.sql).join('\n');
  };

  it('names each scope the way ClickHouse does', () => {
    expect(sql(['read'], { type: 'database', database: 'shop' })).toBe('GRANT SELECT ON `shop`.* TO `ann`;');
    expect(sql(['update', 'delete'], { type: 'tables', schema: 'shop', tables: ['t'] })).toBe(
      'GRANT ALTER UPDATE, ALTER DELETE ON `shop`.`t` TO `ann`;'
    );
    expect(sql(['read'], { type: 'columns', schema: 'shop', table: 't', columns: ['a', 'b'] }, 'revoke')).toBe(
      'REVOKE SELECT(`a`, `b`) ON `shop`.`t` FROM `ann`;'
    );
  });

  it('“alter objects” never carries the right to change rows', () => {
    const alter = sql(['alter-object'], { type: 'database', database: 'shop' });
    expect(alter).toMatch(/ALTER COLUMN/);
    expect(alter).not.toMatch(/ALTER TABLE|ALTER UPDATE|ALTER DELETE/);
  });
});

it('warns that TiDB may ignore a column grant', () => {
  const built = buildAccessSql(
    { principal: { type: 'user', name: 'ann' }, action: 'grant', permissions: ['read'], scope: { type: 'columns', schema: 'app', table: 'pay', columns: ['id'] } },
    'tidb'
  );
  expect('warnings' in built && built.warnings.map((w) => w.message).join()).toMatch(/accept a column grant and ignore it/);
});
