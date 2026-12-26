/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Early-warning checks against real databases: only a server can say the
 * catalog queries are right. Per engine, in a schema of its own, a nearly full
 * ID, an unfinished constraint or index and a table without a primary key are
 * created, and each must be found; their healthy neighbours must not be.
 *
 *   docker compose up -d postgres mysql mariadb sqlserver oracle cockroachdb db2
 *   FOX_IT_DB=1 npx vitest run packages/server/src/features/access/early-warning-live.test.ts
 *
 * SQLite needs no container and always runs. An engine that does not answer is
 * skipped by name; it never reports as a pass.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectionFactory } from '@foxschema/db';
import type { ConnectionOptions } from '@foxschema/sql';
import type { EarlyWarningReport } from '@foxschema/features';
import { probeEarlyWarnings } from './early-warning.service';

const RUN = process.env.FOX_IT_DB === '1';
const TAG = `fxew_${Date.now().toString(36).slice(-5)}`;
const UP = TAG.toUpperCase();

/** The demo containers' own settings, so no password is written here. */
const compose = fs.readFileSync(path.resolve(__dirname, '../../../../../docker-compose.yml'), 'utf8');
const setting = (key: string) => new RegExp(`\\b${key}:\\s*["']?([^"'\\s]+)`).exec(compose)?.[1] ?? '';
const local = (port: number, database: string, username: string, password: string) =>
  ({ host: 'localhost', port, database, username, password, ssl: { enabled: false } }) as ConnectionOptions;

interface Engine {
  dialect: string;
  options: ConnectionOptions;
  schema: string;
  ping?: string;
  setup: string[];
  teardown: string[];
  /** `table.column` or sequence name -> whole percent used. */
  ids?: Record<string, number>;
  /** `object: problem`. */
  invalid?: string[];
  keyless: string[];
  /** Checks that must answer, whatever they say. */
  answers?: Array<keyof EarlyWarningReport>;
}

const duckFile = path.join(os.tmpdir(), `${TAG}.duckdb`);
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fxew-')), 'live.db');
fs.writeFileSync(file, '');

const mysqlFamily = (check: boolean) => [
  `CREATE DATABASE ${TAG}`,
  `CREATE TABLE ${TAG}.full_int (id INT AUTO_INCREMENT PRIMARY KEY) AUTO_INCREMENT = 2100000000`,
  `CREATE TABLE ${TAG}.half_unsigned (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY) AUTO_INCREMENT = 2147483648`,
  // TiDB reports no counter until a row is inserted.
  `INSERT INTO ${TAG}.full_int VALUES ()`,
  `INSERT INTO ${TAG}.half_unsigned VALUES ()`,
  `CREATE TABLE ${TAG}.no_key (a INT)`,
  ...(check ? [`ALTER TABLE ${TAG}.no_key ADD CONSTRAINT ck_off CHECK (a > 0) NOT ENFORCED, ADD CONSTRAINT ck_on CHECK (a < 9)`] : []),
];

const ENGINES: Engine[] = [
  {
    dialect: 'sqlite',
    options: { database: file } as ConnectionOptions,
    schema: 'main',
    setup: [
      'CREATE TABLE keyed (id INTEGER PRIMARY KEY)',
      'CREATE TABLE pair (a INT, b INT, PRIMARY KEY (a, b)) WITHOUT ROWID',
      'CREATE TABLE no_key (a INT)',
      'CREATE TABLE sqliteish (a INT)',
    ],
    teardown: [],
    keyless: ['no_key', 'sqliteish'],
  },
  {
    dialect: 'duckdb',
    options: { database: duckFile } as ConnectionOptions,
    schema: 'main',
    setup: ['CREATE TABLE keyed (id INTEGER PRIMARY KEY)', 'CREATE TABLE no_key (a INT)'],
    teardown: [],
    keyless: ['no_key'],
  },
  {
    dialect: 'postgres',
    options: local(5432, 'foxdb', 'foxuser', setting('POSTGRES_PASSWORD')),
    schema: TAG,
    setup: [
      `CREATE SCHEMA ${TAG}`,
      `CREATE TABLE ${TAG}.full_serial (id SERIAL PRIMARY KEY)`,
      `SELECT setval('${TAG}.full_serial_id_seq', 2040109465)`,
      // An int4 column behind a bigint sequence stops at the column's limit.
      `CREATE SEQUENCE ${TAG}.wide_seq`,
      `CREATE TABLE ${TAG}.by_default (id INT PRIMARY KEY DEFAULT nextval('${TAG}.wide_seq'))`,
      `SELECT setval('${TAG}.wide_seq', 1610612736)`,
      // The parent has room; the int4 column pointing at it does not.
      `CREATE TABLE ${TAG}."Parent" (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY)`,
      `SELECT setval('${TAG}."Parent_id_seq"', 2040109465)`,
      `CREATE TABLE ${TAG}.child (id BIGINT PRIMARY KEY, parent_id INT REFERENCES ${TAG}."Parent" (id))`,
      `CREATE SEQUENCE ${TAG}.looping MAXVALUE 10 CYCLE`,
      `CREATE SEQUENCE ${TAG}.unused_seq MAXVALUE 100`,
      `CREATE TABLE ${TAG}.no_key (a INT)`,
      `CREATE TABLE ${TAG}.parts (a INT) PARTITION BY RANGE (a)`,
      `CREATE TABLE ${TAG}.parts_1 PARTITION OF ${TAG}.parts FOR VALUES FROM (0) TO (10)`,
      `INSERT INTO ${TAG}.no_key VALUES (1), (1)`,
      `ALTER TABLE ${TAG}.no_key ADD CONSTRAINT ck_late CHECK (a > 5) NOT VALID`,
      `CREATE UNIQUE INDEX CONCURRENTLY ix_broken ON ${TAG}.no_key (a)`,
    ],
    teardown: [`DROP SCHEMA IF EXISTS ${TAG} CASCADE`],
    ids: { 'full_serial.id': 95, 'by_default.id': 75, 'child.parent_id': 95, 'Parent.id': 0, unused_seq: 0 },
    invalid: ['ck_late: not validated', 'ix_broken: invalid'],
    keyless: ['no_key', 'parts'],
    answers: ['transaction-wraparound'],
  },
  {
    dialect: 'yugabytedb',
    options: local(5433, 'yugabyte', 'yugabyte', setting('YSQL_PASSWORD') || 'yugabyte'),
    schema: TAG,
    setup: [
      `CREATE SCHEMA ${TAG}`,
      `CREATE TABLE ${TAG}.full_serial (id SERIAL PRIMARY KEY)`,
      `SELECT setval('${TAG}.full_serial_id_seq', 2040109465)`,
      `CREATE TABLE ${TAG}.no_key (a INT)`,
      `ALTER TABLE ${TAG}.no_key ADD CONSTRAINT ck_late CHECK (a > 5) NOT VALID`,
    ],
    teardown: [`DROP SCHEMA IF EXISTS ${TAG} CASCADE`],
    ids: { 'full_serial.id': 95 },
    invalid: ['ck_late: not validated'],
    keyless: ['no_key'],
  },
  {
    dialect: 'cockroachdb',
    options: local(26257, 'defaultdb', 'root', ''),
    schema: TAG,
    setup: [
      `CREATE SCHEMA ${TAG}`,
      `CREATE TABLE ${TAG}.keyed (id INT PRIMARY KEY)`,
      `CREATE TABLE ${TAG}.no_key (a INT)`,
      `ALTER TABLE ${TAG}.no_key ADD CONSTRAINT ck_late CHECK (a > 5) NOT VALID`,
    ],
    teardown: [`DROP SCHEMA IF EXISTS ${TAG} CASCADE`],
    invalid: ['ck_late: not validated'],
    keyless: ['no_key'],
  },
  {
    dialect: 'mysql',
    options: local(3306, 'foxdb', 'root', setting('MYSQL_ROOT_PASSWORD')),
    schema: TAG,
    setup: mysqlFamily(true),
    teardown: [`DROP DATABASE IF EXISTS ${TAG}`],
    ids: { 'full_int.id': 97, 'half_unsigned.id': 50 },
    invalid: ['ck_off: not enforced'],
    keyless: ['no_key'],
  },
  {
    dialect: 'mariadb',
    options: local(3307, 'foxdb', 'root', setting('MARIADB_ROOT_PASSWORD')),
    schema: TAG,
    setup: mysqlFamily(false),
    teardown: [`DROP DATABASE IF EXISTS ${TAG}`],
    ids: { 'full_int.id': 97, 'half_unsigned.id': 50 },
    keyless: ['no_key'],
  },
  {
    dialect: 'tidb',
    options: local(4000, 'test', 'root', ''),
    schema: TAG,
    setup: mysqlFamily(false),
    teardown: [`DROP DATABASE IF EXISTS ${TAG}`],
    ids: { 'full_int.id': 97, 'half_unsigned.id': 50 },
    keyless: ['no_key'],
  },
  {
    dialect: 'sqlserver',
    options: local(1433, 'master', 'sa', setting('SA_PASSWORD') || setting('MSSQL_SA_PASSWORD')),
    schema: TAG,
    setup: [
      `CREATE SCHEMA ${TAG}`,
      `CREATE TABLE ${TAG}.full_int (id INT IDENTITY(2040109465, 1) PRIMARY KEY, a INT)`,
      `INSERT INTO ${TAG}.full_int (a) VALUES (1)`,
      `CREATE TABLE ${TAG}.full_decimal (id DECIMAL(4, 0) IDENTITY(9000, 1) PRIMARY KEY, a INT)`,
      `INSERT INTO ${TAG}.full_decimal (a) VALUES (1)`,
      `CREATE TABLE ${TAG}.never_used (id INT IDENTITY PRIMARY KEY)`,
      `CREATE SEQUENCE ${TAG}.small_seq AS TINYINT START WITH 204 MINVALUE 0`,
      `CREATE TABLE ${TAG}.no_key (a INT, id INT)`,
      `CREATE INDEX ix_off ON ${TAG}.no_key (a)`,
      `ALTER INDEX ix_off ON ${TAG}.no_key DISABLE`,
      `ALTER TABLE ${TAG}.no_key WITH NOCHECK ADD CONSTRAINT ck_late_${TAG} CHECK (a > 5)`,
      `ALTER TABLE ${TAG}.no_key ADD CONSTRAINT fk_off_${TAG} FOREIGN KEY (id) REFERENCES ${TAG}.full_int (id)`,
      `ALTER TABLE ${TAG}.no_key NOCHECK CONSTRAINT fk_off_${TAG}`,
    ],
    teardown: [
      ...['no_key', 'full_int', 'full_decimal', 'never_used'].map((t) => `DROP TABLE IF EXISTS ${TAG}.${t}`),
      `DROP SEQUENCE IF EXISTS ${TAG}.small_seq`,
      `DROP SCHEMA IF EXISTS ${TAG}`,
    ],
    ids: { 'full_int.id': 95, 'full_decimal.id': 90, small_seq: 80 },
    invalid: [`ck_late_${TAG}: not validated`, `fk_off_${TAG}: disabled`, 'ix_off: disabled'],
    keyless: ['no_key'],
    answers: ['recent-backup'],
  },
  {
    dialect: 'oracle',
    options: { ...local(1521, 'FREEPDB1', 'system', setting('ORACLE_PASSWORD')) },
    schema: UP,
    ping: 'SELECT 1 FROM DUAL',
    setup: [
      `CREATE USER ${UP} NO AUTHENTICATION QUOTA UNLIMITED ON USERS`,
      `CREATE TABLE ${UP}.FULL_ID (ID NUMBER(4) GENERATED ALWAYS AS IDENTITY (START WITH 9001 NOCACHE) PRIMARY KEY, A NUMBER)`,
      `CREATE SEQUENCE ${UP}.SMALL_SEQ START WITH 76 MAXVALUE 100 NOCACHE`,
      `CREATE TABLE ${UP}.NO_KEY (A NUMBER)`,
      `CREATE INDEX ${UP}.IX_OFF ON ${UP}.NO_KEY (A)`,
      `ALTER INDEX ${UP}.IX_OFF UNUSABLE`,
      `ALTER TABLE ${UP}.NO_KEY ADD CONSTRAINT CK_LATE CHECK (A > 5) ENABLE NOVALIDATE`,
      `ALTER TABLE ${UP}.NO_KEY ADD CONSTRAINT CK_OFF CHECK (A > 6) DISABLE`,
    ],
    teardown: [`DROP USER ${UP} CASCADE`],
    ids: { 'FULL_ID.ID': 90, SMALL_SEQ: 75 },
    invalid: ['CK_LATE: not validated', 'CK_OFF: disabled', 'IX_OFF: unusable'],
    keyless: ['NO_KEY'],
    answers: ['recent-backup'],
  },
  {
    dialect: 'db2',
    options: local(50000, setting('DBNAME'), 'db2inst1', setting('DB2INST1_PASSWORD')),
    schema: UP,
    ping: 'SELECT 1 FROM SYSIBM.SYSDUMMY1',
    setup: [
      `CREATE SCHEMA ${UP}`,
      `CREATE TABLE ${UP}.FULL_ID (ID INTEGER NOT NULL GENERATED ALWAYS AS IDENTITY (START WITH 2040109466 NO CACHE) PRIMARY KEY, A INT)`,
      `CREATE SEQUENCE ${UP}.SMALL_SEQ AS INTEGER START WITH 76 MAXVALUE 100 NO CACHE`,
      `CREATE TABLE ${UP}.NO_KEY (A INT)`,
      `CREATE TABLE ${UP}.PENDING (ID INT NOT NULL PRIMARY KEY)`,
      `SET INTEGRITY FOR ${UP}.PENDING OFF`,
    ],
    teardown: [
      `DROP TABLE ${UP}.FULL_ID`, `DROP TABLE ${UP}.NO_KEY`, `DROP TABLE ${UP}.PENDING`,
      `DROP SEQUENCE ${UP}.SMALL_SEQ`, `DROP SCHEMA ${UP} RESTRICT`,
    ],
    ids: { 'FULL_ID.ID': 95, SMALL_SEQ: 75 },
    invalid: ['PENDING: waiting for an integrity check'],
    keyless: ['NO_KEY'],
    answers: ['recent-backup'],
  },
];

afterAll(() => {
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  fs.rmSync(duckFile, { force: true });
});

const ready = new Map<string, string>();
await Promise.all(
  ENGINES.map(async (e) => {
    if (e.dialect !== 'sqlite' && !RUN) return void ready.set(e.dialect, 'set FOX_IT_DB=1 to run it');
    try {
      await ConnectionFactory.executeQuery(e.dialect, e.options, e.ping ?? 'SELECT 1');
    } catch (error) {
      ready.set(e.dialect, `not reachable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }),
);

for (const e of ENGINES) {
  const why = ready.get(e.dialect);
  describe.skipIf(Boolean(why))(`early warnings on ${e.dialect}${why ? ` (skipped: ${why})` : ''}`, () => {
    let report: EarlyWarningReport;

    beforeAll(async () => {
      for (const sql of e.setup) {
        await ConnectionFactory.executeQuery(e.dialect, e.options, sql).catch((err: unknown) => {
          // The one statement meant to fail: a unique index over duplicates is left invalid.
          if (sql.includes('ix_broken')) return;
          throw new Error(`${err instanceof Error ? err.message : String(err)}\n${sql}`);
        });
      }
      report = await probeEarlyWarnings({ dialect: e.dialect, option: e.options, schema: e.schema });
    }, 120_000);

    afterAll(async () => {
      for (const sql of e.teardown) {
        await ConnectionFactory.executeQuery(e.dialect, e.options, sql).catch((err: unknown) => console.warn(e.dialect, sql, err));
      }
    }, 60_000);

    it('fails no query', () => {
      const failed = Object.entries(report).filter(([, a]) => a.status === 'skipped' && a.reason.startsWith('Could not'));
      expect(failed).toEqual([]);
      for (const id of e.answers ?? []) expect(report[id], id).toMatchObject({ status: 'ok' });
    });

    it('measures how full each ID is', () => {
      const answer = report['id-capacity'];
      if (!e.ids) return void expect(answer.status).toBe('skipped');
      if (answer.status !== 'ok') throw new Error(answer.reason);
      const used = Object.fromEntries(
        answer.rows
          .filter((r) => r.currentValue != null || r.sequenceName === 'unused_seq')
          .map((r) => [r.tableName ? `${r.tableName}.${r.columnName}` : r.sequenceName, Math.floor(((r.currentValue ?? 0) / r.maxValue) * 100)]),
      );
      expect(used).toEqual(e.ids);
      expect(answer.rows.every((r) => r.schemaName === e.schema)).toBe(true);
    });

    it('finds what was left unfinished', () => {
      const answer = report['invalid-objects'];
      if (!e.invalid) return void expect(answer.status).toBe('skipped');
      if (answer.status !== 'ok') throw new Error(answer.reason);
      expect(answer.rows.map((r) => `${r.objectName}: ${r.problem}`).sort()).toEqual([...e.invalid].sort());
    });

    it('finds the tables without a primary key, and only those', () => {
      const answer = report['missing-primary-key'];
      if (answer.status !== 'ok') throw new Error(answer.reason);
      expect(answer.rows.map((r) => r.tableName).sort()).toEqual([...e.keyless].sort());
    });

    it('runs with no schema chosen', async () => {
      const all = await probeEarlyWarnings({ dialect: e.dialect, option: e.options });
      const failed = Object.entries(all).filter(([, a]) => a.status === 'skipped' && a.reason.startsWith('Could not'));
      expect(failed).toEqual([]);
    }, 60_000);
  });
}
