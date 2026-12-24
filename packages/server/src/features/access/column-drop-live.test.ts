/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column against real databases: only a server can say the catalog
 * queries are right and the script runs. Per engine, in a schema of its own:
 *
 * - a column with a default, a check, a foreign key and indexes is scanned,
 *   dropped by the plan's steps, put back by the rollback, and scanned again:
 *   both scans must describe the same structure. Then it is dropped once more
 *   with the script Copy and Open in editor give;
 * - everything that must stop the plan is there, and does.
 *
 *   docker compose up -d postgres mysql mariadb sqlserver
 *   FOX_IT_DB=1 npx vitest run packages/server/src/features/access/column-drop-live.test.ts
 *
 * SQLite needs no container and always runs. An engine that does not answer is
 * skipped by name; it never reports as a pass.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConnectionFactory } from '@foxschema/db';
import { splitSqlStatements, type ConnectionOptions } from '@foxschema/sql';
import { planColumnDrop, type ColumnDropScan } from '@foxschema/features';
import { runStatements } from '../sql-editor/sql-execute.service';
import { scanColumnDrop } from './column-drop-scan.service';

const RUN = process.env.FOX_IT_DB === '1';
const TAG = `fxdc_${Date.now().toString(36).slice(-5)}`;

/** The demo containers' own settings, so no password is written here. */
const compose = fs.readFileSync(path.resolve(__dirname, '../../../../../docker-compose.yml'), 'utf8');
const setting = (key: string) => new RegExp(`\\b${key}:\\s*["']?([^"'\\s]+)`).exec(compose)?.[1] ?? '';

interface Engine {
  dialect: string;
  options: ConnectionOptions;
  schema: string;
  setup: string[];
  teardown: string[];
  /** Kinds of thing the plain column carries that the plan drops or rebuilds. */
  carries: string[];
  /** Column -> what must stop it, or be listed for review. */
  stops: Array<{ table: string; column: string; kind: string; name?: string; action: 'block' | 'review' }>;
}

const pg = TAG;
const ms = TAG;
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fxdc-')), 'live.db');
fs.writeFileSync(file, '');

const mysqlSetup = (db: string) => [
  `CREATE DATABASE ${db}`,
  `CREATE TABLE ${db}.units (id INT PRIMARY KEY)`,
  `CREATE TABLE ${db}.\`Items\` (
     id INT PRIMARY KEY, a INT, b INT,
     \`Qty\` INT NOT NULL DEFAULT 1 COMMENT 'it''s, a (count)',
     code VARCHAR(40), pair_a INT, pair_b INT, gen_src INT, gen INT GENERATED ALWAYS AS (gen_src + 1) STORED,
     seen INT, viewed INT, used INT, parent_id INT, self_code INT UNIQUE,
     KEY ix_one (\`Qty\`), KEY ix_two (a DESC, \`Qty\`, code(10)) COMMENT 'with, comma',
     UNIQUE KEY uq_pair (pair_a, pair_b),
     CONSTRAINT ck_own CHECK (\`Qty\` > 0), CONSTRAINT ck_two CHECK (a < b),
     CONSTRAINT fk_unit FOREIGN KEY (\`Qty\`) REFERENCES ${db}.units (id),
     CONSTRAINT fk_self FOREIGN KEY (parent_id) REFERENCES ${db}.\`Items\` (self_code))`,
  `CREATE TABLE ${db}.other_items (id INT PRIMARY KEY, \`Qty\` INT)`,
  `CREATE VIEW ${db}.v_seen AS SELECT i.viewed AS renamed FROM ${db}.\`Items\` i`,
  `CREATE TRIGGER ${db}.tr_seen BEFORE INSERT ON ${db}.\`Items\` FOR EACH ROW SET NEW.seen = 1`,
  `CREATE PROCEDURE ${db}.p_used() BEGIN
     -- Items.Qty is only named in this comment
     SELECT 'Items Qty'; UPDATE ${db}.\`Items\` SET used = 1; END`,
  `CREATE PROCEDURE ${db}.p_other() SELECT \`Qty\` FROM ${db}.other_items`,
];
const mysqlStops: Engine['stops'] = [
  { table: 'Items', column: 'id', kind: 'primary-key', action: 'block' },
  { table: 'Items', column: 'pair_a', kind: 'index', name: 'uq_pair', action: 'block' },
  { table: 'Items', column: 'a', kind: 'check', name: 'ck_two', action: 'block' },
  { table: 'Items', column: 'gen_src', kind: 'generated-column', name: 'gen', action: 'block' },
  { table: 'Items', column: 'self_code', kind: 'inbound-foreign-key', name: 'fk_self', action: 'block' },
  { table: 'units', column: 'id', kind: 'inbound-foreign-key', name: 'fk_unit', action: 'block' },
  { table: 'Items', column: 'viewed', kind: 'view', name: 'v_seen', action: 'review' },
  { table: 'Items', column: 'seen', kind: 'trigger', name: 'tr_seen', action: 'review' },
  { table: 'Items', column: 'used', kind: 'procedure', name: 'p_used', action: 'review' },
];

const ENGINES: Engine[] = [
  {
    dialect: 'sqlite',
    options: { database: file } as ConnectionOptions,
    schema: '',
    carries: ['default', 'check', 'foreign-key', 'index', 'index'],
    setup: [
      'CREATE TABLE units (id INTEGER PRIMARY KEY, code INTEGER)',
      `CREATE TABLE "Items" (
         id INTEGER PRIMARY KEY, a INT, b INT, -- a comment, with (Qty) in it
         "Qty" INT DEFAULT 1 CHECK ("Qty" > 0) REFERENCES units (id),
         pair_a INT, pair_b INT, gen_src INT, gen INT AS (gen_src + 1), solo INT UNIQUE,
         seen INT, viewed INT, parent_code INT,
         UNIQUE (pair_a, pair_b), CONSTRAINT ck_two CHECK (a < b), FOREIGN KEY (parent_code) REFERENCES units (code))`,
      'CREATE INDEX ix_one ON "Items" ("Qty")',
      'CREATE INDEX ix_two ON "Items" (a DESC, "Qty", b COLLATE NOCASE)',
      'CREATE INDEX ix_part ON "Items" (seen) WHERE viewed > 0',
      'CREATE VIEW v_seen AS SELECT viewed FROM "Items"',
      'CREATE TRIGGER tr_seen AFTER INSERT ON "Items" BEGIN UPDATE units SET code = new.seen; END',
    ],
    teardown: [],
    stops: [
      { table: 'Items', column: 'id', kind: 'primary-key', action: 'block' },
      { table: 'Items', column: 'pair_a', kind: 'unique', action: 'block' },
      { table: 'Items', column: 'solo', kind: 'unique', action: 'block' },
      { table: 'Items', column: 'a', kind: 'check', name: 'ck_two', action: 'block' },
      { table: 'Items', column: 'gen_src', kind: 'generated-column', name: 'gen', action: 'block' },
      { table: 'Items', column: 'parent_code', kind: 'foreign-key', action: 'block' },
      { table: 'units', column: 'code', kind: 'inbound-foreign-key', action: 'block' },
      { table: 'Items', column: 'viewed', kind: 'index', name: 'ix_part', action: 'block' },
      { table: 'Items', column: 'viewed', kind: 'view', name: 'v_seen', action: 'review' },
      { table: 'Items', column: 'seen', kind: 'trigger', name: 'tr_seen', action: 'review' },
    ],
  },
  {
    dialect: 'postgres',
    options: { host: 'localhost', port: 5432, database: 'foxdb', username: 'foxuser', password: setting('POSTGRES_PASSWORD'), schema: pg } as ConnectionOptions,
    schema: pg,
    carries: ['default', 'check', 'foreign-key', 'index', 'index', 'index', 'statistics'],
    setup: [
      `CREATE SCHEMA ${pg}`,
      `CREATE TABLE ${pg}.units (id INT PRIMARY KEY)`,
      `CREATE TABLE ${pg}."Items" (
         id INT PRIMARY KEY, a INT, b INT, qty INT,
         "Qty" INT NOT NULL DEFAULT 1 CONSTRAINT ck_own CHECK ("Qty" > 0) CONSTRAINT fk_unit REFERENCES ${pg}.units (id),
         pair_a INT, pair_b INT, gen_src INT, gen INT GENERATED ALWAYS AS (gen_src + 1) STORED,
         seen INT, viewed INT, used INT, watched INT, ser SERIAL, self_code INT UNIQUE, self_two INT, p1 INT, p2 INT,
         UNIQUE (pair_a, pair_b), CONSTRAINT ck_two CHECK (a < b), UNIQUE (self_code, self_two),
         CONSTRAINT fk_self FOREIGN KEY (p1, p2) REFERENCES ${pg}."Items" (self_code, self_two))`,
      `COMMENT ON COLUMN ${pg}."Items"."Qty" IS 'it''s a count'`,
      `CREATE INDEX ix_one ON ${pg}."Items" ("Qty")`,
      `CREATE INDEX ix_two ON ${pg}."Items" (a DESC NULLS LAST, "Qty", b) WITH (fillfactor = 70)`,
      `CREATE INDEX ix_inc ON ${pg}."Items" (b) INCLUDE ("Qty")`,
      `CREATE INDEX ix_part ON ${pg}."Items" (seen) WHERE used > 0`,
      `CREATE INDEX ix_expr ON ${pg}."Items" ((watched + 1))`,
      `CREATE STATISTICS ${pg}.st_two ON a, "Qty" FROM ${pg}."Items"`,
      `CREATE TABLE ${pg}.other_items (id INT PRIMARY KEY, "Qty" INT)`,
      `CREATE VIEW ${pg}.v_seen AS SELECT viewed AS renamed FROM ${pg}."Items"`,
      `CREATE MATERIALIZED VIEW ${pg}.m_seen AS SELECT viewed FROM ${pg}."Items"`,
      `CREATE FUNCTION ${pg}.tg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.seen := 1; RETURN NEW; END $$`,
      `CREATE TRIGGER tr_seen BEFORE UPDATE OF watched ON ${pg}."Items" FOR EACH ROW EXECUTE FUNCTION ${pg}.tg()`,
      `CREATE FUNCTION ${pg}.f_other() RETURNS int LANGUAGE sql AS $$ SELECT "Qty" FROM ${pg}.other_items $$`,
      `CREATE FUNCTION ${pg}.f_lower() RETURNS int LANGUAGE sql AS $$ SELECT Qty FROM ${pg}."Items" -- "Qty"
         $$`,
      `CREATE FUNCTION ${pg}.f_used() RETURNS void LANGUAGE plpgsql AS $$ BEGIN UPDATE ${pg}."Items" SET used = 1; END $$`,
    ],
    teardown: [`DROP SCHEMA IF EXISTS ${pg} CASCADE`],
    stops: [
      { table: 'Items', column: 'id', kind: 'primary-key', action: 'block' },
      { table: 'Items', column: 'pair_a', kind: 'unique', action: 'block' },
      { table: 'Items', column: 'a', kind: 'check', name: 'ck_two', action: 'block' },
      { table: 'Items', column: 'gen_src', kind: 'generated-column', name: 'gen', action: 'block' },
      { table: 'Items', column: 'self_two', kind: 'inbound-foreign-key', name: 'fk_self', action: 'block' },
      { table: 'Items', column: 'p1', kind: 'foreign-key', name: 'fk_self', action: 'block' },
      { table: 'Items', column: 'used', kind: 'index', name: 'ix_part', action: 'block' },
      { table: 'Items', column: 'watched', kind: 'index', name: 'ix_expr', action: 'block' },
      { table: 'Items', column: 'watched', kind: 'trigger', name: 'tr_seen', action: 'block' },
      { table: 'Items', column: 'viewed', kind: 'view', name: 'v_seen', action: 'block' },
      { table: 'Items', column: 'viewed', kind: 'materialized-view', name: 'm_seen', action: 'block' },
      { table: 'Items', column: 'seen', kind: 'function', name: 'tg', action: 'review' },
      { table: 'Items', column: 'used', kind: 'function', name: 'f_used', action: 'review' },
      { table: 'Items', column: 'qty', kind: 'function', name: 'f_lower', action: 'review' },
    ],
  },
  {
    dialect: 'mysql',
    options: { host: 'localhost', port: 3306, database: TAG, username: 'root', password: setting('MYSQL_ROOT_PASSWORD') } as ConnectionOptions,
    schema: TAG,
    carries: ['default', 'check', 'foreign-key', 'index', 'index'],
    setup: [
      ...mysqlSetup(TAG),
      `CREATE INDEX ix_expr ON ${TAG}.\`Items\` ((used + 1))`,
    ],
    teardown: [`DROP DATABASE IF EXISTS ${TAG}`],
    stops: [...mysqlStops, { table: 'Items', column: 'used', kind: 'index', name: 'ix_expr', action: 'block' }],
  },
  {
    dialect: 'mariadb',
    options: { host: 'localhost', port: 3307, database: TAG, username: 'root', password: setting('MARIADB_ROOT_PASSWORD') } as ConnectionOptions,
    schema: TAG,
    carries: ['default', 'check', 'foreign-key', 'index', 'index'],
    setup: mysqlSetup(TAG),
    teardown: [`DROP DATABASE IF EXISTS ${TAG}`],
    stops: mysqlStops,
  },
  {
    dialect: 'sqlserver',
    options: {
      host: 'localhost', port: 1433, database: 'master', username: 'sa',
      password: setting('SA_PASSWORD') || setting('MSSQL_SA_PASSWORD'), ssl: { enabled: false },
    } as ConnectionOptions,
    schema: ms,
    carries: ['default', 'check', 'foreign-key', 'index', 'index', 'index', 'statistics'],
    setup: [
      `CREATE SCHEMA ${ms}`,
      `CREATE TABLE ${ms}.units (id INT PRIMARY KEY)`,
      `CREATE TABLE ${ms}.[Items] (
         id INT PRIMARY KEY, a INT, b INT,
         [Qty] INT NOT NULL CONSTRAINT df_${ms} DEFAULT 1 CONSTRAINT ck_own CHECK ([Qty] > 0)
           CONSTRAINT fk_unit REFERENCES ${ms}.units (id) ON DELETE CASCADE,
         pair_a INT, pair_b INT, gen_src INT, gen AS (gen_src + 1),
         seen INT, viewed INT, used INT, flagged INT, bound INT, self_code INT NOT NULL UNIQUE, parent_id INT,
         CONSTRAINT uq_pair UNIQUE (pair_a, pair_b), CONSTRAINT ck_two CHECK (a < b),
         CONSTRAINT fk_self FOREIGN KEY (parent_id) REFERENCES ${ms}.[Items] (self_code))`,
      `CREATE INDEX ix_one ON ${ms}.[Items] ([Qty])`,
      `CREATE INDEX ix_two ON ${ms}.[Items] (a DESC, [Qty], b) WITH (FILLFACTOR = 70)`,
      `CREATE INDEX ix_inc ON ${ms}.[Items] (b) INCLUDE ([Qty], a)`,
      `CREATE INDEX ix_part ON ${ms}.[Items] (seen) WHERE flagged > 0`,
      `CREATE STATISTICS st_two ON ${ms}.[Items] (a, [Qty])`,
      `CREATE TABLE ${ms}.other_items (id INT PRIMARY KEY, [Qty] INT)`,
      `CREATE VIEW ${ms}.v_seen AS SELECT viewed AS renamed FROM ${ms}.[Items]`,
      `CREATE VIEW ${ms}.v_bound WITH SCHEMABINDING AS SELECT bound FROM ${ms}.[Items]`,
      `CREATE TRIGGER ${ms}.tr_seen ON ${ms}.[Items] AFTER INSERT AS IF UPDATE(seen) SET NOCOUNT ON`,
      `CREATE PROCEDURE ${ms}.p_used @Qty INT AS UPDATE ${ms}.[Items] SET used = @Qty -- not [Qty]`,
      `CREATE PROCEDURE ${ms}.p_other AS SELECT [Qty] FROM ${ms}.other_items`,
      `CREATE PROCEDURE ${ms}.p_hidden WITH ENCRYPTION AS SELECT 1 AS one`,
    ],
    teardown: [
      ...['p_used', 'p_other', 'p_hidden'].map((p) => `DROP PROCEDURE IF EXISTS ${ms}.${p}`),
      ...['v_seen', 'v_bound'].map((v) => `DROP VIEW IF EXISTS ${ms}.${v}`),
      ...['[Items]', 'other_items', 'units'].map((t) => `DROP TABLE IF EXISTS ${ms}.${t}`),
      `DROP SCHEMA IF EXISTS ${ms}`,
    ],
    stops: [
      { table: 'Items', column: 'id', kind: 'primary-key', action: 'block' },
      { table: 'Items', column: 'pair_a', kind: 'unique', name: 'uq_pair', action: 'block' },
      { table: 'Items', column: 'a', kind: 'check', name: 'ck_two', action: 'block' },
      { table: 'Items', column: 'gen_src', kind: 'generated-column', name: 'gen', action: 'block' },
      { table: 'Items', column: 'self_code', kind: 'inbound-foreign-key', name: 'fk_self', action: 'block' },
      { table: 'Items', column: 'flagged', kind: 'index', name: 'ix_part', action: 'block' },
      { table: 'Items', column: 'bound', kind: 'view', name: 'v_bound', action: 'block' },
      { table: 'Items', column: 'viewed', kind: 'view', name: 'v_seen', action: 'review' },
      { table: 'Items', column: 'seen', kind: 'trigger', name: 'tr_seen', action: 'review' },
      { table: 'Items', column: 'used', kind: 'procedure', name: 'p_used', action: 'review' },
    ],
  },
];

/** Admin work, outside the schema under test, which does not exist yet at the start. */
const admin = (e: Engine): ConnectionOptions =>
  ({ ...e.options, ...(e.dialect === 'mysql' || e.dialect === 'mariadb' ? { database: 'foxdb' } : {}), schema: undefined }) as ConnectionOptions;

async function scan(e: Engine, table: string, column: string): Promise<ColumnDropScan> {
  const answer = await scanColumnDrop({ dialect: e.dialect, option: e.options, target: { schema: e.schema, table, column } });
  if (!answer.ok) throw new Error(answer.error);
  return answer.scan;
}

async function run(e: Engine, statements: string[], transaction = false): Promise<void> {
  const results = await runStatements(e.dialect, e.options, statements, 10, e.schema || undefined, 0, [], undefined, true, transaction);
  const failed = results.find((r) => !r.ok);
  if (failed && !failed.ok) throw new Error(`${failed.error}\n${statements[results.length - 1]}`);
}

const split = (sql: string, dialect: string) =>
  splitSqlStatements(sql, dialect).map((s) => s.text.trim()).filter((s) => s.replace(/--.*$/gm, '').trim());

/** What a scan says the structure is, in a form two scans can be compared by. */
const shape = (s: ColumnDropScan) => ({
  type: s.column.type,
  objects: s.objects.map((o) => [o.kind, o.name, o.detail ?? '', o.columns ?? [], o.include ?? []].join('|')).sort(),
});

afterAll(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));

const ready = new Map<string, string>();
await Promise.all(
  ENGINES.map(async (e) => {
    if (e.dialect !== 'sqlite' && !RUN) return void ready.set(e.dialect, 'set FOX_IT_DB=1 to run it');
    try {
      await ConnectionFactory.executeQuery(e.dialect, admin(e), 'SELECT 1');
    } catch (error) {
      ready.set(e.dialect, `not reachable: ${error instanceof Error ? error.message : String(error)}`);
    }
  })
);

for (const e of ENGINES) {
  const why = ready.get(e.dialect);
  describe.skipIf(Boolean(why))(`drop column on ${e.dialect}${why ? ` (skipped: ${why})` : ''}`, () => {
    afterAll(async () => {
      for (const sql of e.teardown) {
        await ConnectionFactory.executeQuery(e.dialect, admin(e), sql).catch((err: unknown) => console.warn(e.dialect, sql, err));
      }
    });

    beforeAll(async () => {
      for (const sql of e.setup) {
        await ConnectionFactory.executeQuery(e.dialect, admin(e), sql).catch((err: unknown) => {
          throw new Error(`${err instanceof Error ? err.message : String(err)}\n${sql}`);
        });
      }
    }, 60_000);

    it.each(e.stops)('$table.$column: $kind $name is a $action', async ({ table, column, kind, name, action }) => {
      const found = await scan(e, table, column);
      expect(found.gaps.filter((g) => g.includes('could not be read'))).toEqual([]);
      const plan = planColumnDrop(found);
      const item = plan.items.find((i) => i.kind === kind && (!name || i.name === name));
      expect(item, JSON.stringify(plan.items.map((i) => [i.kind, i.name]))).toBeDefined();
      expect(item!.action).toBe(action);
      if (action === 'block') expect(plan.ok).toBe(false);
    }, 30_000);

    // Last: the checks above need the column's foreign key.
    it('drops, rolls back and drops again', async () => {
      const before = await scan(e, 'Items', 'Qty');
      const plan = planColumnDrop(before);
      if (!plan.ok) throw new Error(JSON.stringify(plan.items.filter((i) => i.action === 'block'), null, 1));
      expect(plan.items.map((i) => i.kind).sort()).toEqual([...e.carries].sort());
      expect(plan.needsReview).toBe(false);
      expect([...plan.steps.map((x) => x.sql), plan.script].join('\n')).not.toMatch(/DROP[^;]*CASCADE/i);
      if (e.dialect === 'sqlserver') expect(plan.gaps.join()).toContain('p_hidden');

      await run(e, plan.steps.flatMap((s) => split(s.sql, e.dialect)), plan.transaction);
      await expect(scan(e, 'Items', 'Qty')).rejects.toThrow(/Qty/);
      // The two-column index is still there, on what is left of it.
      const rebuilt = (await scan(e, 'Items', 'b')).objects.find((o) => o.name === 'ix_two');
      if (e.dialect !== 'mysql' && e.dialect !== 'mariadb') expect(rebuilt?.columns).toEqual(['a', 'b']);

      await run(e, split(plan.rollback, e.dialect));
      const after = await scan(e, 'Items', 'Qty');
      expect(shape(after)).toEqual(shape(before));

      await run(e, split(plan.script, e.dialect));
      await expect(scan(e, 'Items', 'Qty')).rejects.toThrow(/Qty/);
    }, 60_000);
  });
}
