/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Is what Fox says about access true? Asked of the real servers.
 *
 * `access-live.test.ts` proves Fox reads a grant back. This one signs in as the
 * account Fox's own SQL made and tries: what was granted must work, what was
 * not must be refused, and after every step Fox's answer (the Inspector's
 * resolver and "Who can access this object?") must match the server's.
 *
 * Gated like access-live.test.ts:
 *
 *   docker compose up -d
 *   FOX_IT_DB=1 npx vitest run packages/server/src/features/access/access-enforced-live.test.ts
 *
 * An engine whose container does not answer is skipped by name, with the reason.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { ConnectionFactory, getAdapter } from '@foxschema/db';
import { PASSWORD_PLACEHOLDER, type ConnectionOptions } from '@foxschema/sql';
import {
  accessFamily,
  buildAccessSql,
  buildGrantRevokeSql,
  buildUserSql,
  privilegesForPrincipal,
  principalsWithAccessTo,
  resolveEffectiveAccess,
  type AccessPermission,
  type AccessScope,
  type PermissionRequest,
  type UserRequest,
} from '@foxschema/features';
import { probeDbAccess } from './db-access.service.js';

const RUN = process.env.FOX_IT_DB === '1';
/** Unique per run, so a rerun never collides with what an earlier one left. */
const TAG = Date.now().toString(36).slice(-5);
/** For throwaway accounts on the local containers, dropped at the end. */
const PASSWORD = `Fx-${TAG}-${Math.random().toString(36).slice(2, 10)}Aa1`;

interface Engine {
  dialect: string;
  admin: ConnectionOptions;
  probe?: string;
  /** Holds the two tables; made and dropped here unless `ownSchema` is false. */
  schema: string;
  upper?: boolean;
  setup: (s: string) => string[];
  teardown: (s: string) => string[];
  textType?: string;
  tableSuffix?: string;
  /** What the server says when a grant is missing. Anything else is a failure of the test. */
  refused: RegExp;
  /** False where the container signs anyone in, so a password proves nothing. */
  checksPassword: boolean;
  /** Db2 accounts belong to the operating system: act as one instead of signing in. */
  actAs?: (user: string) => string;
}

const PG_REFUSED = /permission denied|does not have \w+ privilege|must be owner/i;
const pg = (over: Partial<Engine> & Pick<Engine, 'dialect' | 'admin'>): Engine => ({
  schema: `fx_s_${TAG}`,
  setup: (s) => [`CREATE SCHEMA ${s}`],
  teardown: (s) => [`DROP SCHEMA IF EXISTS ${s} CASCADE`],
  refused: PG_REFUSED,
  checksPassword: true,
  ...over,
});
const my = (over: Partial<Engine> & Pick<Engine, 'dialect' | 'admin'>): Engine => ({
  schema: `fx_s_${TAG}`,
  setup: (s) => [`CREATE DATABASE ${s}`],
  teardown: (s) => [`DROP DATABASE IF EXISTS ${s}`],
  refused: /denied/i,
  checksPassword: true,
  ...over,
});

const ENGINES: Engine[] = [
  pg({ dialect: 'postgres', admin: { host: 'localhost', port: 5432, database: 'foxdb', username: 'foxuser', password: 'foxpass' } }),
  pg({ dialect: 'yugabytedb', admin: { host: 'localhost', port: 5433, database: 'yugabyte', username: 'yugabyte' }, checksPassword: false }),
  pg({ dialect: 'cockroachdb', admin: { host: 'localhost', port: 26257, database: 'defaultdb', username: 'root' }, checksPassword: false }),
  // A PostgreSQL container stands in for Redshift, so this proves the shared grant SQL only.
  pg({
    dialect: 'redshift',
    admin: { host: 'localhost', port: 5439, database: 'foxdb', username: 'foxuser', password: 'foxpass', ssl: { enabled: true, rejectUnauthorized: false } },
  }),
  my({ dialect: 'mysql', admin: { host: 'localhost', port: 3306, database: 'foxdb', username: 'root', password: 'foxrootpass' } }),
  my({ dialect: 'mariadb', admin: { host: 'localhost', port: 3307, database: 'foxdb', username: 'root', password: 'foxrootpass' } }),
  my({ dialect: 'tidb', admin: { host: 'localhost', port: 4000, database: 'test', username: 'root', password: '' } }),
  {
    dialect: 'sqlserver',
    admin: { host: 'localhost', port: 1433, database: 'master', username: 'sa', password: 'FoxPass123!', ssl: { enabled: false } },
    schema: `fx_s_${TAG}`,
    setup: (s) => [`CREATE SCHEMA ${s}`],
    teardown: (s) => [`DROP SCHEMA IF EXISTS ${s}`],
    refused: /permission was denied/i,
    checksPassword: true,
  },
  {
    dialect: 'oracle',
    admin: { host: 'localhost', port: 1521, database: 'FOXDB', username: 'system', password: 'FoxPass123' },
    probe: 'SELECT 1 FROM DUAL',
    schema: 'FOXUSER',
    upper: true,
    setup: () => [],
    teardown: () => [],
    refused: /ORA-(00942|01031|41900|41901)/,
    checksPassword: true,
  },
  {
    dialect: 'db2',
    admin: { host: 'localhost', port: 50000, database: 'foxdb', username: 'db2inst1', password: 'foxpass' },
    probe: 'SELECT 1 FROM SYSIBM.SYSDUMMY1',
    schema: `FX_S_${TAG}`.toUpperCase(),
    upper: true,
    setup: (s) => [`CREATE SCHEMA ${s}`],
    teardown: (s) => [`DROP SCHEMA ${s} RESTRICT`],
    refused: /SQL055[12]N/,
    checksPassword: false,
    actAs: (user) => `SET SESSION AUTHORIZATION = '${user}' ALLOW ADMINISTRATION`,
  },
  {
    dialect: 'clickhouse',
    admin: { host: 'localhost', port: 8123, database: 'default', username: 'default', password: 'foxpass' },
    schema: `fx_s_${TAG}`,
    setup: (s) => [`CREATE DATABASE ${s}`],
    teardown: (s) => [`DROP DATABASE IF EXISTS ${s}`],
    textType: 'String',
    tableSuffix: ' ENGINE = Memory',
    refused: /not enough privileges|ACCESS_DENIED/i,
    checksPassword: true,
  },
];

const down = new Map<string, string>();
const started = new Set<Engine>();

const cased = (e: Engine, name: string) => (e.upper ? name.toUpperCase() : name);
const names = (e: Engine) => ({
  role: cased(e, `fx_er_${TAG}`),
  user: cased(e, `fx_eu_${TAG}`),
  a: cased(e, `fx_ea_${TAG}`),
  b: cased(e, `fx_eb_${TAG}`),
});

async function run(e: Engine, options: ConnectionOptions, statements: string[]): Promise<void> {
  const connection = await ConnectionFactory.create(e.dialect, options, { pooled: false });
  try {
    for (const sql of statements) {
      try {
        await getAdapter(e.dialect).query(connection, sql, []);
      } catch (err) {
        throw new Error(`${(err as Error).message.split('\n')[0]}\n  in: ${sql.replaceAll(PASSWORD, '***')}`);
      }
    }
  } finally {
    await ConnectionFactory.close(e.dialect, connection).catch(() => undefined);
  }
}

/** Statements ready to run: a commented template does nothing, so it is not one. */
const runnable = (statements: Array<{ sql: string }>) =>
  statements
    .map((s) => s.sql.replaceAll(PASSWORD_PLACEHOLDER, PASSWORD).replace(/;\s*$/, ''))
    .filter((sql) => sql.split('\n').some((line) => line.trim() && !line.trim().startsWith('--')));

async function account(e: Engine, request: UserRequest): Promise<void> {
  const built = buildUserSql(request, e.dialect);
  if ('error' in built) throw new Error(built.error);
  let sql = runnable(built.statements);
  // This container runs insecure, where CockroachDB refuses to set any password.
  if (e.dialect === 'cockroachdb') sql = sql.map((s) => s.replace(/ PASSWORD '[^']*'/, ''));
  await run(e, e.admin, sql);
}

async function grant(e: Engine, request: Pick<PermissionRequest, 'principal' | 'action' | 'scope' | 'permissions'>): Promise<void> {
  const built = buildAccessSql(request, e.dialect);
  if ('error' in built) throw new Error(built.error);
  await run(e, e.admin, runnable(built.statements));
}

/** Signed in as the account. MySQL refuses a default database it holds nothing in, so it gets one everybody has. */
const asUser = (e: Engine, password: string): ConnectionOptions => ({
  ...e.admin,
  username: names(e).user,
  password,
  ...(['mysql', 'mariadb'].includes(accessFamily(e.dialect)) ? { database: 'information_schema' } : {}),
});

/** Try it as the account: `yes`, `no` (the server refused), or throw for anything else. */
async function tries(e: Engine, sql: string): Promise<'yes' | 'no'> {
  const { user } = names(e);
  const as: ConnectionOptions = e.actAs ? e.admin : asUser(e, PASSWORD);
  try {
    await run(e, as, [...(e.actAs ? [e.actAs(user)] : []), sql]);
    return 'yes';
  } catch (err) {
    const message = (err as Error).message;
    if (e.refused.test(message.split('\n')[0]!)) return 'no';
    throw err;
  }
}

async function catalog(e: Engine) {
  const probed = await probeDbAccess({ dialect: e.dialect, option: e.admin, schema: e.schema });
  if (!probed.ok) throw new Error(probed.failure.error);
  // A quiet fall back to a poorer catalog query is a failure here.
  if (probed.value.warning) throw new Error(probed.value.warning);
  return probed.value;
}

/** What Fox tells the person about the same account and table. */
async function foxSays(e: Engine, table: string, permission: AccessPermission) {
  const { principals, privileges } = await catalog(e);
  const { user } = names(e);
  const listed = principals.find((p) => [user, `${user}@%`].some((n) => n.toLowerCase() === p.name.toLowerCase()));
  if (!listed) throw new Error(`Fox does not list ${user}`);
  const who = principalsWithAccessTo({ principals, privileges, schema: e.schema, object: table });
  const inspector = resolveEffectiveAccess({ principal: listed.name, principals, privileges, schema: e.schema });
  const slot = inspector.summary.find((s) => s.permission === permission)!;
  return {
    reaches: who.some((w) => w.principal === listed.name && w.permissions.includes(permission)) ? 'yes' : 'no',
    holds: slot.granted ? 'yes' : 'no',
    inspector,
  };
}

afterAll(async () => {
  for (const e of started) {
    const { role, user, a, b } = names(e);
    const quiet = (sql: string[]) => (async () => {
      for (const s of sql) await run(e, e.admin, [s]).catch(() => undefined);
    })();
    const q = (n: string) => `${e.schema}.${n}`;
    await quiet([`DROP TABLE ${q(a)}`, `DROP TABLE ${q(b)}`, ...e.teardown(e.schema)]);
    if (accessFamily(e.dialect) === 'postgres') await quiet([`DROP OWNED BY ${user}`, `DROP OWNED BY ${role}`]);
    if (e.dialect !== 'db2') await quiet([`DROP USER ${user}`]);
    else await quiet([`REVOKE CONNECT ON DATABASE FROM USER ${user}`, `REVOKE SETSESSIONUSER ON USER ${user} FROM GROUP DB2IADM1`]);
    if (e.dialect === 'sqlserver') await quiet([`DROP LOGIN ${user}`]);
    await quiet([`DROP ROLE ${role}`, `DROP GROUP ${role}`]);
  }
  await ConnectionFactory.closeAll().catch(() => undefined);
}, 120_000);

describe.runIf(RUN)('access as the servers enforce it', () => {
  for (const e of ENGINES) {
    describe(e.dialect, () => {
      const n = names(e);
      const q = (t: string) => `${e.schema}.${t}`;
      const read = (t: string) => `SELECT id FROM ${q(t)}`;
      const write = (t: string) => `INSERT INTO ${q(t)} (id, secret) VALUES (2, 'x')`;
      const tables = (t: string[]): AccessScope => ({ type: 'tables', schema: e.schema, tables: t });
      const roleP = { type: 'role' as const, name: n.role };
      const userP = { type: 'user' as const, name: ['mysql', 'mariadb'].includes(accessFamily(e.dialect)) ? `${n.user}@%` : n.user };
      const needs = (ctx: { skip: (note?: string) => void }) => {
        const why = down.get(e.dialect);
        if (why !== undefined) ctx.skip(`${e.dialect}: ${why}`);
      };
      const agree = async (table: string, permission: AccessPermission, expected: 'yes' | 'no') => {
        expect(await tries(e, permission === 'read' ? read(table) : write(table)), `the server, ${permission} ${table}`).toBe(expected);
        expect((await foxSays(e, table, permission)).reaches, `Fox, ${permission} ${table}`).toBe(expected);
      };

      it('makes a role and an account in it, holding nothing', async (ctx) => {
        try {
          await ConnectionFactory.executeQuery(e.dialect, e.admin, e.probe ?? 'SELECT 1');
        } catch (err) {
          down.set(e.dialect, `not reachable: ${(err as Error).message.split('\n')[0]}`);
        }
        needs(ctx);
        started.add(e);
        try {
          const table = (t: string) => `CREATE TABLE ${q(t)} (id INT, secret ${e.textType ?? 'VARCHAR(20)'})${e.tableSuffix ?? ''}`;
          await run(e, e.admin, [...e.setup(e.schema), table(n.a), table(n.b)]);
          await account(e, { action: 'create', principalType: 'role', name: n.role });
          if (e.actAs) {
            // To the admin's group: Db2 lets nobody grant a privilege to themselves.
            await run(e, e.admin, [`GRANT SETSESSIONUSER ON USER ${n.user} TO GROUP DB2IADM1`, `GRANT CONNECT ON DATABASE TO USER ${n.user}`]);
            await account(e, { action: 'alter', alteration: 'membership', principalType: 'user', name: n.user, rolesToAdd: [n.role] });
          } else {
            await account(e, { action: 'create', principalType: 'user', name: n.user, roles: [n.role] });
          }
        } catch (err) {
          down.set(e.dialect, `setup failed: ${(err as Error).message}`);
          throw err;
        }
        await agree(n.a, 'read', 'no');
      });

      it('refuses the wrong password', async (ctx) => {
        needs(ctx);
        if (!e.checksPassword) return ctx.skip(`${e.dialect}: this container does not check passwords`);
        await expect(run(e, asUser(e, `${PASSWORD}x`), [e.probe ?? 'SELECT 1'])).rejects.toThrow();
      });

      it('one table through the role: read that one, not the other, and no writing', async (ctx) => {
        needs(ctx);
        await grant(e, { principal: roleP, action: 'grant', permissions: ['read'], scope: tables([n.a]) });
        await agree(n.a, 'read', 'yes');
        await agree(n.b, 'read', 'no');
        await agree(n.a, 'insert', 'no');
        const { inspector } = await foxSays(e, n.a, 'read');
        expect(inspector.inheritedRoles.map((r) => r.toLowerCase().replace(/@%$/, ''))).toContain(n.role.toLowerCase());
      });

      it('writing granted straight to the account', async (ctx) => {
        needs(ctx);
        await grant(e, { principal: userP, action: 'grant', permissions: ['insert'], scope: tables([n.a]) });
        await agree(n.a, 'insert', 'yes');
        await agree(n.b, 'insert', 'no');
      });

      it('reading revoked from the role is gone, the direct grant stays', async (ctx) => {
        needs(ctx);
        await grant(e, { principal: roleP, action: 'revoke', permissions: ['read'], scope: tables([n.a]) });
        await agree(n.a, 'read', 'no');
        await agree(n.a, 'insert', 'yes');
      });

      it('everything in the schema: both tables, and both named by “Who can access this object?”', async (ctx) => {
        needs(ctx);
        const fam = accessFamily(e.dialect);
        if (fam === 'oracle') return ctx.skip('Oracle grants per object only');
        const scope: AccessScope =
          fam === 'mysql' || fam === 'mariadb' || fam === 'clickhouse' ? { type: 'database', database: e.schema } : { type: 'schema', schema: e.schema };
        await grant(e, { principal: roleP, action: 'grant', permissions: ['read'], scope });
        await agree(n.a, 'read', 'yes');
        await agree(n.b, 'read', 'yes');
        await grant(e, { principal: roleP, action: 'revoke', permissions: ['read'], scope });
        await agree(n.b, 'read', 'no');
      });

      it('one column: that column only', async (ctx) => {
        needs(ctx);
        const scope: AccessScope = { type: 'columns', schema: e.schema, table: n.b, columns: ['id'] };
        const built = buildAccessSql({ principal: userP, action: 'grant', permissions: ['read'], scope }, e.dialect);
        if ('error' in built) return ctx.skip(built.error);
        if (e.dialect === 'cockroachdb') return ctx.skip('CockroachDB has no column grants');
        if (accessFamily(e.dialect) === 'oracle') return ctx.skip('Oracle has no column SELECT; checked for INSERT/UPDATE only');
        await grant(e, { principal: userP, action: 'grant', permissions: ['read'], scope });
        // TiDB 8.5.0 stores a column grant and does not honour it, as Fox warns.
        expect(built.warnings.some((w) => /TiDB versions accept a column grant and ignore/.test(w.message))).toBe(e.dialect === 'tidb');
        expect(await tries(e, read(n.b))).toBe(e.dialect === 'tidb' ? 'no' : 'yes');
        expect(await tries(e, `SELECT secret FROM ${q(n.b)}`)).toBe('no');
        // Fox must not call that reading the table, and must not hide it either.
        const says = await foxSays(e, n.b, 'read');
        expect(says.reaches, 'Fox calls one column the whole table').toBe('no');
        expect(says.inspector.objects.some((o) => o.objectType === 'COLUMN' && o.name?.toLowerCase() === n.b.toLowerCase()), 'the column grant is not shown').toBe(true);
        await grant(e, { principal: userP, action: 'revoke', permissions: ['read'], scope });
        expect(await tries(e, read(n.b))).toBe('no');
      });

      it('a grant to everyone (PUBLIC) reaches the account', async (ctx) => {
        needs(ctx);
        const fam = accessFamily(e.dialect);
        if (!['postgres', 'sqlserver', 'oracle', 'db2'].includes(fam)) return ctx.skip(`${e.dialect} has no PUBLIC here`);
        const usage = fam === 'postgres' ? [`GRANT USAGE ON SCHEMA ${e.schema} TO PUBLIC`] : [];
        await run(e, e.admin, [...usage, `GRANT SELECT ON ${q(n.b)} TO PUBLIC`]);
        await agree(n.b, 'read', 'yes');
        await run(e, e.admin, [`REVOKE SELECT ON ${q(n.b)} FROM PUBLIC`]);
        await agree(n.b, 'read', 'no');
      });

      it('DENY on the schema beats a grant on the table (SQL Server)', async (ctx) => {
        needs(ctx);
        if (accessFamily(e.dialect) !== 'sqlserver') return ctx.skip(`${e.dialect} has no DENY`);
        await grant(e, { principal: roleP, action: 'grant', permissions: ['read'], scope: tables([n.a]) });
        await agree(n.a, 'read', 'yes');
        await grant(e, { principal: userP, action: 'deny', permissions: ['read'], scope: { type: 'schema', schema: e.schema } });
        await agree(n.a, 'read', 'no');
      });

      it('disabled cannot sign in, enabled can again', async (ctx) => {
        needs(ctx);
        if (e.actAs) return ctx.skip('Db2 accounts belong to the operating system');
        const off = buildUserSql({ action: 'alter', alteration: 'disable', principalType: 'user', name: n.user }, e.dialect);
        if ('error' in off) return ctx.skip(off.error);
        if (runnable(off.statements).length === 0) return ctx.skip('Fox writes a template here, not a statement');
        const signIn = () => run(e, asUser(e, PASSWORD), [e.probe ?? 'SELECT 1']);
        await signIn();
        await account(e, { action: 'alter', alteration: 'disable', principalType: 'user', name: n.user });
        await expect(signIn()).rejects.toThrow();
        await account(e, { action: 'alter', alteration: 'enable', principalType: 'user', name: n.user });
        await signIn();
      });

      it('dropped with Fox’s SQL cannot sign in', async (ctx) => {
        needs(ctx);
        if (e.actAs) return ctx.skip('Db2 accounts belong to the operating system');
        const drop = () => account(e, { action: 'drop', principalType: 'user', name: n.user, cascade: true });
        if (e.dialect === 'redshift') {
          // As Fox warns: refused while the account still holds a grant.
          await expect(drop()).rejects.toThrow(/cannot be dropped/);
          const { principals, privileges } = await catalog(e);
          const { kind } = principals.find((p) => p.name === n.user)!;
          for (const p of privilegesForPrincipal(privileges, n.user)) {
            if (p.objectType === 'ROLE') continue;
            const built = buildGrantRevokeSql({ dialect: e.dialect, action: 'revoke', ...p, granteeKind: kind });
            if ('error' in built) throw new Error(built.error);
            await run(e, e.admin, [built.sql]);
          }
        }
        await drop();
        await expect(run(e, asUser(e, PASSWORD), [read(n.a)])).rejects.toThrow();
      });
    });
  }
});
