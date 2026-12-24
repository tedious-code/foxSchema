/**
 * Drop Column: reading names out of stored SQL, each engine's scan, and the
 * plan. The same queries and scripts run against real servers in
 * packages/server/src/features/access/column-drop-live.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { SQL_DIALECT_KEYS as KEYS } from '@foxschema/sql';
import { buildColumnDropQueries, dialectSupportsColumnDrop, planColumnDrop, readColumnDropScan } from './column-drop.js';
import { findColumnMention, tableElements, withoutIndexColumn } from './column-drop-text.js';
import type { ColumnDropItem, ColumnDropPlan, ColumnDropQueryResult, ColumnDropRow } from './column-drop.types.js';

const SQL_DIALECT_KEYS = KEYS.map((k) => k.toLowerCase());

const ok = (rows: ColumnDropRow[] = []): ColumnDropQueryResult => ({ rows });

/** A plan from catalog rows; a query left out answers with no rows. */
function plan(dialect: string, target: { schema?: string; table: string; column: string }, answers: Record<string, ColumnDropRow[] | string>): ColumnDropPlan {
  const full = { schema: '', ...target };
  const queries = buildColumnDropQueries(dialect, full);
  if ('error' in queries) throw new Error(queries.error);
  for (const id of Object.keys(answers)) expect(queries.map((x) => x.id)).toContain(id);
  const results = Object.fromEntries(
    queries.map((x) => {
      const a = answers[x.id];
      return [x.id, typeof a === 'string' ? { error: a } : ok(a)];
    })
  );
  return planColumnDrop(readColumnDropScan(dialect, full, results));
}
const brief = (p: ColumnDropPlan) => p.items.map((i: ColumnDropItem) => `${i.kind} ${i.name}: ${i.action}`);
const sql = (p: ColumnDropPlan) => (p.ok ? p.steps.map((s) => s.sql) : []);

describe('findColumnMention', () => {
  const named = (text: string, column = 'qty', dialect = 'postgres', table: string | undefined = 'items') =>
    findColumnMention(text, { dialect, column, ...(table ? { table } : {}) }).references.map((r) => r.line);

  it('ignores the name in a comment or a string', () => {
    expect(named('SELECT id -- qty\n/* items.qty */ FROM items')).toEqual([]);
    expect(named("SELECT 'qty' FROM items")).toEqual([]);
    expect(named('SELECT id # qty\nFROM items', 'qty', 'mysql')).toEqual([]);
    expect(named('SELECT id,\n  qty\nFROM items')).toEqual([2]);
  });

  it('ignores the same column name on another table', () => {
    expect(named('SELECT qty FROM other_items')).toEqual([]);
  });

  it('tells quoted names apart where the engine does', () => {
    expect(named('SELECT "Qty" FROM items')).toEqual([]);
    expect(named('SELECT QTY FROM items')).toEqual([1]);
    expect(named('SELECT Qty FROM items', 'Qty')).toEqual([]);
    expect(named('SELECT "Qty" FROM items', 'Qty')).toEqual([1]);
    expect(named('SELECT [QTY] FROM [Items]', 'qty', 'sqlserver')).toEqual([1]);
    expect(named('SELECT "a""b" FROM items', 'a"b')).toEqual([1]);
    expect(named('SELECT qty_total, my_qty FROM items')).toEqual([]);
  });

  it('does not take a variable for the column', () => {
    expect(named('UPDATE items SET used = @qty', 'qty', 'sqlserver')).toEqual([]);
  });

  it('counts a statement that takes the whole row, but not COUNT(*)', () => {
    const whole = (text: string, dialect = 'postgres') => findColumnMention(text, { dialect, column: 'qty', table: 'items' }).wholeRow;
    expect(whole('SELECT * FROM items')).toBe(true);
    expect(whole('SELECT TOP (5) * FROM items', 'sqlserver')).toBe(true);
    expect(whole('SELECT i.* FROM items i')).toBe(true);
    expect(whole('INSERT INTO shop.items VALUES (1, 2)')).toBe(true);
    expect(whole('INSERT INTO items (id) VALUES (1)')).toBe(false);
    expect(whole('SELECT COUNT(*) FROM items')).toBe(false);
    expect(whole('SELECT a * b FROM items')).toBe(false);
  });

  it('reports SQL built as text, and text it cannot lex', () => {
    const of = (text: string, dialect: string) => findColumnMention(text, { dialect, column: 'qty', table: 'items' });
    expect(of("BEGIN EXECUTE 'UPDATE items SET qty = 1'; END", 'postgres')).toMatchObject({ dynamic: true, references: [] });
    expect(of('EXEC (@sql)', 'sqlserver').dynamic).toBe(true);
    expect(of('EXEC other_proc', 'sqlserver').dynamic).toBe(false);
    expect(of("SELECT 'open", 'postgres').unreadable).toBe(true);
  });
});

describe('index and table text', () => {
  it('takes one column out of an index and leaves the rest as written', () => {
    expect(withoutIndexColumn('CREATE INDEX ix ON s.t USING btree (a DESC NULLS LAST, "Qty", b text_ops) WITH (fillfactor=70)', 'Qty', 'postgres')).toBe(
      'CREATE INDEX ix ON s.t USING btree (a DESC NULLS LAST, b text_ops) WITH (fillfactor=70)'
    );
    expect(withoutIndexColumn('CREATE INDEX ix ON t USING btree (a) INCLUDE (qty)', 'qty', 'postgres')).toBe('CREATE INDEX ix ON t USING btree (a)');
    expect(withoutIndexColumn("KEY `k` (`a`(10) DESC,`qty`) COMMENT 'x, (qty)'", 'qty', 'mysql')).toBe("KEY `k` (`a`(10) DESC) COMMENT 'x, (qty)'");
    expect(withoutIndexColumn('CREATE INDEX ix ON t (qty)', 'qty', 'sqlite')).toBeUndefined();
  });

  it('splits a CREATE TABLE on its own commas only', () => {
    const { elements } = tableElements("CREATE TABLE t (a INT, -- x, y\n b DECIMAL(5,2) DEFAULT ',', CONSTRAINT ck CHECK (a IN (1,2)), UNIQUE (a, b))", 'sqlite');
    expect(elements.map((e) => `${e.kind} ${e.name}`)).toEqual(['column a', 'column b', 'check ck', 'unique ']);
  });
});

describe('which engines', () => {
  it('covers six, and says "not yet" for the rest instead of guessing', () => {
    expect(SQL_DIALECT_KEYS.filter(dialectSupportsColumnDrop).sort()).toEqual(['azuresql', 'mariadb', 'mysql', 'postgres', 'sqlite', 'sqlserver']);
    for (const dialect of [...SQL_DIALECT_KEYS.filter((d) => !dialectSupportsColumnDrop(d)), 'redis', 'mongodb']) {
      expect(buildColumnDropQueries(dialect, { schema: '', table: 't', column: 'c' })).toEqual({ error: expect.stringMatching(/not available for .* yet/) });
    }
  });

  it('only ever reads', () => {
    for (const dialect of SQL_DIALECT_KEYS.filter(dialectSupportsColumnDrop)) {
      const queries = buildColumnDropQueries(dialect, { schema: 's', table: "t'; DROP TABLE x; --", column: 'c' });
      if ('error' in queries) throw new Error(queries.error);
      for (const x of queries) {
        expect(x.sql).toMatch(/^(SELECT|SHOW CREATE TABLE)\b/);
        // Names travel as parameters. SHOW takes none, so there it is a quoted identifier.
        if (!x.sql.startsWith('SHOW')) expect(x.sql).not.toContain('DROP TABLE');
        else expect(x.sql).toBe("SHOW CREATE TABLE `s`.`t'; DROP TABLE x; --`");
      }
    }
  });
});

const pgColumn = (extra: ColumnDropRow = {}): ColumnDropRow => ({
  name: 'Qty', type: 'integer', not_null: true, identity: '', generated: '', inherited: 0, default_expr: null, comment: null,
  collation: null, relkind: 'r', is_partition: false, has_children: false, column_count: 5, ...extra,
});
const pg = { schema: 'shop', table: 'Items', column: 'Qty' };

describe('PostgreSQL', () => {
  it('drops, rebuilds and restores in order, in one transaction and without CASCADE', () => {
    const p = plan('postgres', pg, {
      column: [pgColumn()],
      constraints: [
        { name: 'ck', type: 'c', def: 'CHECK (("Qty" > 0))', is_own: true, is_inbound: false, columns: ['Qty'] },
        { name: 'fk', type: 'f', def: 'FOREIGN KEY ("Qty") REFERENCES shop.units(id)', is_own: true, is_inbound: false, columns: '["Qty"]' },
        { name: 'nn', type: 'n', def: 'NOT NULL "Qty"', is_own: true, is_inbound: false, columns: ['Qty'] },
      ],
      indexes: [{ name: 'ix', def: 'CREATE INDEX ix ON shop."Items" USING btree (a, "Qty")', is_unique: false, has_expression: false, is_partial: false, keys: ['a', 'Qty'], include: null }],
    });
    expect(sql(p)).toEqual([
      'ALTER TABLE "shop"."Items" DROP CONSTRAINT "fk";',
      'ALTER TABLE "shop"."Items" DROP CONSTRAINT "ck";',
      'DROP INDEX "shop"."ix";',
      'ALTER TABLE "shop"."Items" DROP COLUMN "Qty";',
      'CREATE INDEX ix ON shop."Items" USING btree (a);',
    ]);
    if (!p.ok) throw new Error(p.error);
    expect(p.transaction).toBe(true);
    expect(p.script).toMatch(/^BEGIN;[\s\S]*COMMIT;\n$/);
    expect(p.script).not.toMatch(/CASCADE/i);
    expect(p.warnings.join()).toMatch(/data is lost for good/);
    // The index comes back whole, the foreign key last, and the lost NOT NULL is said.
    expect(p.rollback).toMatch(/DROP INDEX "shop"\."ix";\nALTER TABLE .* ADD COLUMN "Qty" integer;\n-- It was NOT NULL[^\n]*\nCREATE INDEX ix ON shop\."Items" USING btree \(a, "Qty"\);\n.*"ck".*\n.*"fk"/);
    expect(p.rollback).toMatch(/values are gone/);
  });

  it('stops on what would change meaning or belongs to someone else', () => {
    const p = plan('postgres', pg, {
      column: [pgColumn()],
      constraints: [
        { name: 'uq', type: 'u', def: 'UNIQUE (a, "Qty")', is_own: true, is_inbound: false, columns: ['a', 'Qty'] },
        { name: 'fk2', type: 'f', def: 'FOREIGN KEY (a, "Qty") REFERENCES x(a, b)', is_own: true, is_inbound: false, columns: ['a', 'Qty'] },
        // A self-reference is inbound, though it sits on the same table.
        { name: 'fk_self', type: 'f', def: '', table_schema: 'shop', table_name: 'Items', is_own: false, is_inbound: true, columns: ['p1', 'p2'] },
        { name: 'ex', type: 'x', def: 'EXCLUDE', is_own: true, is_inbound: false, columns: ['Qty'] },
      ],
      indexes: [
        { name: 'part', def: 'CREATE INDEX part ON t (a) WHERE ("Qty" > 0)', is_unique: false, has_expression: false, is_partial: true, keys: ['a'], include: null },
        { name: 'uix', def: 'CREATE UNIQUE INDEX uix ON t (a, "Qty")', is_unique: true, has_expression: false, is_partial: false, keys: ['a', 'Qty'], include: null },
      ],
      dependents: [
        { class: 'pg_rewrite', deptype: 'n', name: 'v', schema_name: 'reports', view_kind: 'v' },
        { class: 'pg_attrdef', deptype: 'a', name: 'gen', is_own_default: false },
        { class: 'pg_policy', deptype: 'n', name: 'pol' },
        { class: 'pg_publication_rel', deptype: 'n', name: null, description: 'publication of table items' },
      ],
    });
    expect(p.ok).toBe(false);
    expect(p.items.every((i) => i.action === 'block' && i.certain)).toBe(true);
    expect(brief(p)).toHaveLength(10);
    expect(p.items.find((i) => i.name === 'v')?.schema).toBe('reports');
  });

  it('matches a trigger function on the column alone, others on the table too', () => {
    const p = plan('postgres', pg, {
      column: [pgColumn()],
      routines: [
        { name: 'tg', schema_name: 'shop', kind: 'f', language: 'plpgsql', source: 'BEGIN NEW."Qty" := 1; RETURN NEW; END', triggers: 'tr' },
        { name: 'elsewhere', schema_name: 'shop', kind: 'f', language: 'sql', source: 'SELECT "Qty" FROM other', triggers: null },
        { name: 'dyn', schema_name: 'shop', kind: 'p', language: 'plpgsql', source: "BEGIN EXECUTE 'x'; END", triggers: null },
        { name: 'py', schema_name: 'shop', kind: 'f', language: 'plpython3u', source: 'plpy.execute("select 1 from Items")', triggers: null },
      ],
    });
    expect(brief(p)).toEqual(['function tg: review']);
    expect(p.ok && p.needsReview).toBe(true);
    expect(p.gaps.join('\n')).toMatch(/run, which Fox cannot check: dyn/);
    expect(p.gaps.join('\n')).toMatch(/does not read: py \(plpython3u\)/);
  });

  it('never goes quiet when a query fails, and refuses a partitioned table', () => {
    const p = plan('postgres', pg, { column: [pgColumn()], routines: 'permission denied' });
    expect(p.items).toEqual([]);
    expect(p.gaps).toEqual(['Functions and procedures could not be read: permission denied']);
    expect(p.limits.length).toBeGreaterThan(0);
    expect(plan('postgres', pg, { column: [pgColumn({ relkind: 'p' })] })).toMatchObject({ ok: false, error: expect.stringMatching(/not covered yet/) });
    expect(plan('postgres', pg, { column: [pgColumn({ column_count: 1 })] })).toMatchObject({ ok: false, error: expect.stringMatching(/only column/) });
    expect(() => plan('postgres', pg, { column: 'timeout' })).toThrow(/could not read the column/);
  });
});

const my = { schema: 'shop', table: 'items', column: 'qty' };
const create = (lines: string[], tail = ' ENGINE=InnoDB') => [{ Table: 'items', 'Create Table': `CREATE TABLE \`items\` (\n  ${lines.join(',\n  ')}\n)${tail}` }];
const allPrivileges = ['SELECT', 'TRIGGER', 'SHOW VIEW', 'EVENT', 'EXECUTE', 'REFERENCES'].map((privilege) => ({ privilege, is_global: 1 }));

describe('MySQL and MariaDB', () => {
  const lines = [
    '`id` int NOT NULL',
    "`qty` int NOT NULL DEFAULT '1' COMMENT 'a, b (c)'",
    '`note` varchar(40) DEFAULT NULL',
    'PRIMARY KEY (`id`)',
    'KEY `ix_one` (`qty`)',
    "KEY `ix_two` (`note`(10) DESC,`qty`) COMMENT 'with, comma'",
    'CONSTRAINT `fk` FOREIGN KEY (`qty`) REFERENCES `units` (`id`)',
    'CONSTRAINT `ck` CHECK ((`qty` > 0))',
  ];

  it.each([
    ['mysql', 'DROP CHECK `ck`'],
    ['mariadb', 'DROP CONSTRAINT `ck`'],
  ])('writes one ALTER on %s, since DDL commits as it runs', (dialect, dropCheck) => {
    const p = plan(dialect, my, { table: create(lines), privileges: allPrivileges });
    if (!p.ok) throw new Error(p.error);
    expect(p.transaction).toBe(false);
    expect(sql(p)).toEqual([
      `ALTER TABLE \`shop\`.\`items\`
  DROP FOREIGN KEY \`fk\`,
  DROP INDEX \`ix_one\`,
  ${dropCheck},
  DROP INDEX \`ix_two\`,
  DROP COLUMN \`qty\`,
  ADD KEY \`ix_two\` (\`note\`(10) DESC) COMMENT 'with, comma';`,
    ]);
    expect(p.rollback).toContain("ADD COLUMN `qty` int NOT NULL DEFAULT '1' COMMENT 'a, b (c)' AFTER `id`");
    expect(p.gaps).toEqual([]);
  });

  it('is not misled by a constraint named after the column, or a word in a comment', () => {
    const p = plan('mysql', my, {
      table: create(['`id` int', "`qty` int COMMENT 'default check'", '`a` int', '`b` int', 'CONSTRAINT `qty` CHECK ((`a` < `b`))', 'CONSTRAINT `check_qty` CHECK ((`a` > 1))']),
      privileges: allPrivileges,
    });
    expect(brief(p)).toEqual([]);
  });

  it('stops on shared rules, other tables, and partitioning', () => {
    const p = plan('mysql', my, {
      table: create(['`id` int', '`qty` int', '`a` int', '`g` int GENERATED ALWAYS AS ((`qty` + 1)) STORED', 'UNIQUE KEY `uq` (`a`,`qty`)', 'KEY `ex` ((`qty` + 1))', 'CONSTRAINT `two` CHECK ((`a` < `qty`))']),
      inbound: [
        { name: 'fk_in', table_schema: 'shop', table_name: 'lines', column_name: 'x', referenced_column: 'a' },
        { name: 'fk_in', table_schema: 'shop', table_name: 'lines', column_name: 'y', referenced_column: 'qty' },
        { name: 'fk_a', table_schema: 'shop', table_name: 'lines', column_name: 'x', referenced_column: 'a' },
      ],
    });
    expect(brief(p).sort()).toEqual(['check two: block', 'generated-column g: block', 'inbound-foreign-key fk_in: block', 'index ex: block', 'index uq: block']);
    expect(plan('mysql', my, { table: create(['`id` int', '`qty` int'], '\n/*!50100 PARTITION BY HASH (`qty`) */') })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/partitioned/),
    });
  });

  it('reads triggers on the table by column alone, and says what the login cannot see', () => {
    const p = plan('mysql', my, {
      table: create(['`id` int', '`qty` int']),
      triggers: [
        { name: 'here', table_name: 'items', definition: 'SET NEW.qty = 1' },
        { name: 'there', table_name: 'other', definition: 'SET NEW.qty = 1' },
      ],
      routines: [{ name: 'hidden', type: 'PROCEDURE', definition: null }],
      privileges: [{ privilege: 'SELECT', is_global: 0 }],
    });
    expect(brief(p)).toEqual(['trigger here: review']);
    expect(p.gaps.join('\n')).toMatch(/not be allowed to see all triggers, functions and procedures, views, scheduled events/);
    expect(p.gaps.join('\n')).toMatch(/cannot read, or that are encrypted: hidden/);
  });
});

const ssColumn = { name: 'Qty', type: 'int', is_nullable: 0, can_view: 1, default_name: 'df', default_definition: '((1))' };
const ss = { schema: 'shop', table: 'Items', column: 'Qty' };
const ssColumns = ['id', 'a', 'Qty'].map((name) => ({ name, computed: null }));

describe.each(['sqlserver', 'azuresql'])('SQL Server (%s)', (dialect) => {
  it('drops constraints by name first and keeps an index’s order, includes and fill factor', () => {
    const p = plan(dialect, ss, {
      column: [ssColumn],
      columns: ssColumns,
      indexes: [
        { name: 'ix', type: 2, type_desc: 'NONCLUSTERED', space_type: 'FG', key_columns: '["a","Qty"]', descending: '["1","0"]', include_columns: '["id"]', fill_factor: 70 },
        { name: 'inc', type: 2, type_desc: 'NONCLUSTERED', space_type: 'FG', is_unique: 1, key_columns: '["a"]', descending: '["0"]', include_columns: '["Qty"]', fill_factor: 0 },
      ],
      statistics: [{ name: 'st', columns: '["Qty"]', filter_definition: null }],
    });
    expect(sql(p)).toEqual([
      'ALTER TABLE [shop].[Items] DROP CONSTRAINT [df];',
      'DROP STATISTICS [shop].[Items].[st];',
      'DROP INDEX [ix] ON [shop].[Items];',
      'DROP INDEX [inc] ON [shop].[Items];',
      'ALTER TABLE [shop].[Items] DROP COLUMN [Qty];',
      'CREATE NONCLUSTERED INDEX [ix] ON [shop].[Items] ([a] DESC) INCLUDE ([id]) WITH (FILLFACTOR = 70);',
      'CREATE UNIQUE NONCLUSTERED INDEX [inc] ON [shop].[Items] ([a]);',
    ]);
    // One batch: SQL Server refuses a batch that ends inside a transaction.
    expect(p.ok && p.script.match(/;/g)).toHaveLength(1);
  });

  it('stops on a schema-bound view, a filtered index and an index it cannot script', () => {
    const p = plan(dialect, ss, {
      column: [{ ...ssColumn, default_name: null, can_view: 0 }],
      columns: ssColumns,
      indexes: [
        { name: 'filtered', type: 2, type_desc: 'NONCLUSTERED', space_type: 'FG', key_columns: '["a"]', filter_definition: '([Qty]>(0))' },
        { name: 'cs', type: 6, type_desc: 'NONCLUSTERED COLUMNSTORE', space_type: 'FG', key_columns: null, include_columns: '["Qty"]' },
      ],
      bound: [{ name: 'v', schema_name: 'shop', type: 'V' }],
      modules: [
        { name: 'v', schema_name: 'shop', type: 'V', definition: 'CREATE VIEW v AS SELECT Qty FROM shop.Items' },
        { name: 'p', schema_name: 'shop', type: 'P', definition: 'CREATE PROC p @Qty int AS UPDATE shop.Items SET a = @Qty' },
      ],
    });
    expect(brief(p).sort()).toEqual(['index cs: block', 'index filtered: block', 'view v: block']);
    expect(p.gaps.join()).toMatch(/VIEW DEFINITION/);
  });
});

describe('SQLite', () => {
  const table = 'CREATE TABLE "Items" (id INTEGER PRIMARY KEY, a INT, Qty INT NOT NULL REFERENCES units CHECK (Qty > 0), -- Qty, a\n note TEXT)';
  const columns = [
    { name: 'id', type: 'INTEGER', not_null: 0, pk: 1 },
    { name: 'a', type: 'INT', not_null: 0, pk: 0 },
    { name: 'Qty', type: 'INT', not_null: 1, pk: 0 },
    { name: 'note', type: 'TEXT', not_null: 0, pk: 0 },
  ];
  const lite = { table: 'Items', column: 'Qty' };

  it('drops the column with its own rules and rebuilds a shared index', () => {
    const p = plan('sqlite', lite, {
      columns,
      objects: [
        { type: 'table', name: 'Items', tbl_name: 'Items', sql: table },
        { type: 'index', name: 'ix', tbl_name: 'Items', sql: 'CREATE INDEX ix ON "Items" (a COLLATE NOCASE, "Qty" DESC)' },
        { type: 'index', name: 'ix_other', tbl_name: 'Other', sql: 'CREATE INDEX ix_other ON Other (Qty)' },
        { type: 'view', name: 'v', tbl_name: 'v', sql: "CREATE VIEW v AS SELECT id, 'Qty' FROM Items" },
      ],
    });
    expect(brief(p)).toEqual(['index ix: rebuild', 'foreign-key on Qty: drop', 'check on Qty: drop']);
    expect(sql(p)).toEqual(['DROP INDEX "ix";', 'ALTER TABLE "Items" DROP COLUMN "Qty";', 'CREATE INDEX ix ON "Items" (a COLLATE NOCASE);']);
    expect(p.ok && p.rollback).toMatch(/comes back nullable[^\n]*\nALTER TABLE "Items" ADD COLUMN Qty INT\s+REFERENCES units CHECK \(Qty > 0\);/);
  });

  it('tells an index key from an index expression, and keeps a CHECK whole in the rollback', () => {
    const own = 'CREATE TABLE Items (id INTEGER PRIMARY KEY, a INT, Qty INT CHECK (Qty IS NOT NULL) CONSTRAINT nn NOT NULL, note TEXT)';
    const p = plan('sqlite', lite, {
      columns,
      objects: [
        { type: 'table', name: 'Items', tbl_name: 'Items', sql: own },
        { type: 'index', name: 'plain', tbl_name: 'Items', sql: 'CREATE INDEX plain ON Items (Qty COLLATE NOCASE DESC, a)' },
      ],
    });
    expect(p.ok && p.rollback).toMatch(/ADD COLUMN Qty INT CHECK \(Qty IS NOT NULL\);/);
    for (const key of ['Qty + 1', '(Qty)', 'abs(Qty)', "a || 'Qty', Qty"]) {
      const refused = plan('sqlite', lite, {
        columns,
        objects: [
          { type: 'table', name: 'Items', tbl_name: 'Items', sql: own },
          { type: 'index', name: 'ex', tbl_name: 'Items', sql: `CREATE INDEX ex ON Items (${key})` },
        ],
      });
      expect(brief(refused), key).toContain('index ex: block');
    }
  });

  it('says "not yet" where only a table rebuild would do', () => {
    const sqlText = 'CREATE TABLE Items (id INTEGER PRIMARY KEY, a INT, Qty INT, note TEXT, UNIQUE (Qty), CONSTRAINT Qty_ck CHECK (Qty > 0))';
    const p = plan('sqlite', lite, { columns, objects: [{ type: 'table', name: 'Items', tbl_name: 'Items', sql: sqlText }] });
    expect(p.items.map((i) => i.effect)).toEqual([expect.stringMatching(/rebuilding the table.*not do yet/), expect.stringMatching(/rebuilding/)]);
    expect(p.ok).toBe(false);
  });

  it('does not take another table’s column in REFERENCES for this one', () => {
    const own = 'CREATE TABLE Items (id INTEGER PRIMARY KEY, a INT CHECK (a > 0) REFERENCES units (Qty), Qty INT, note TEXT)';
    const p = plan('sqlite', lite, { columns, objects: [{ type: 'table', name: 'Items', tbl_name: 'Items', sql: own }] });
    expect(brief(p)).toEqual([]);
  });

  it('finds the foreign key SQLite itself would let the drop break', () => {
    const p = plan('sqlite', lite, {
      columns,
      objects: [{ type: 'table', name: 'Items', tbl_name: 'Items', sql: 'CREATE TABLE Items (id INTEGER PRIMARY KEY, a INT, Qty INT, note TEXT)' }],
      foreignKeys: [
        { table_name: 'lines', id: 0, seq: 0, parent: 'items', from_column: 'x', to_column: 'a' },
        { table_name: 'lines', id: 0, seq: 1, parent: 'items', from_column: 'y', to_column: 'qty' },
        { table_name: 'lines', id: 1, seq: 0, parent: 'items', from_column: 'item', to_column: null },
      ],
    });
    expect(brief(p)).toEqual(['inbound-foreign-key lines.y: block']);
  });
});
