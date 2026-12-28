/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * ClickHouse GRANT/REVOKE. Database and schema are one concept (`db.*`).
 */
import { highestRisk, type AccessPermission } from '../../modules/access/intent.js';
import { listWords } from '../../modules/access/access-sql-helpers.js';
import type { AccessSqlDialect, EmitCtx } from '../../modules/access/access-sql.types.js';

/** Rows are changed with ALTER TABLE … UPDATE/DELETE, each its own privilege. */
const DATA: Partial<Record<AccessPermission, string[]>> = {
  read: ['SELECT'],
  insert: ['INSERT'],
  update: ['ALTER UPDATE'],
  delete: ['ALTER DELETE'],
};

/**
 * What changes a table's definition. Not `ALTER TABLE`: that group includes
 * ALTER UPDATE and ALTER DELETE, so "alter objects" would also change the data.
 */
const ALTER_DEFINITION = ['ALTER COLUMN', 'ALTER INDEX', 'ALTER CONSTRAINT', 'ALTER TTL', 'ALTER SETTINGS'];

function emitClickHouse(ctx: EmitCtx): void {
  const { request, grantee, ident, verb, dir, option, add } = ctx;
  const { scope, permissions } = request;
  const wide = scope.type === 'database' || scope.type === 'schema';
  const covered: AccessPermission[] = [];
  const privs: string[] = [];
  for (const p of permissions) {
    const names =
      DATA[p] ??
      (p === 'create-object' && wide
        ? ['CREATE TABLE', 'CREATE VIEW']
        : p === 'alter-object' && scope.type !== 'columns'
          ? ALTER_DEFINITION
          : p === 'drop-object' && scope.type !== 'columns'
            ? wide
              ? ['DROP TABLE', 'DROP VIEW']
              : ['DROP TABLE']
            : undefined);
    if (!names) continue;
    if (scope.type === 'columns' && p === 'delete') continue;
    privs.push(...names);
    covered.push(p);
  }
  if (privs.length === 0 || scope.type === 'routines' || scope.type === 'sequences') return;

  const risk = highestRisk(permissions);
  if (scope.type === 'columns') {
    const columns = scope.columns.map((c) => ident(c)).join(', ');
    add(
      `${verb} ${privs.map((p) => `${p}(${columns})`).join(', ')} ON ${ident(scope.schema)}.${ident(scope.table)} ${dir} ${grantee}${option};`,
      `${listWords(privs)} on ${scope.columns.length} column(s) of ${scope.schema}.${scope.table}.`,
      risk,
      covered
    );
    return;
  }
  if (scope.type === 'tables') {
    for (const table of scope.tables) {
      add(
        `${verb} ${privs.join(', ')} ON ${ident(scope.schema)}.${ident(table)} ${dir} ${grantee}${option};`,
        `${listWords(privs)} on ${scope.schema}.${table}.`,
        risk,
        covered
      );
    }
    return;
  }
  const db = scope.type === 'database' ? scope.database : scope.schema;
  add(
    `${verb} ${privs.join(', ')} ON ${ident(db)}.* ${dir} ${grantee}${option};`,
    `${listWords(privs)} on every table in ${db}, including tables created later.`,
    risk,
    covered
  );
}

export const clickHouseAccessSql: AccessSqlDialect = {
  id: 'clickhouse',
  emit: emitClickHouse,
};
