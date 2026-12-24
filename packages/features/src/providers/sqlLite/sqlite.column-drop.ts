/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column on SQLite. The table's constraints exist only in its CREATE
 * TABLE text, and ALTER TABLE cannot take one off: a column in a key, a unique
 * rule or a table-level constraint needs the table rebuilt, which is not
 * covered yet. SQLite also drops a column another table's foreign key points
 * at without an error, so that check is Fox's alone.
 */
import { COMMON_LIMITS, matchTexts, rowsOf, text, type ScannedText } from '../../modules/utilities/column-drop-scan.js';
import { afterFirst, columnsNamed, foldIdent, fromWord, hasWords, tableElements, withoutIndexColumn, withoutNotNull, withoutReferences } from '../../modules/utilities/column-drop-text.js';
import type { ColumnDropDialect, ColumnDropObject } from '../../modules/utilities/column-drop.types.js';

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const same = (a: string, b: string) => foldIdent(a, 'sqlite') === foldIdent(b, 'sqlite');
const REBUILD = 'SQLite can only remove this by rebuilding the table, which Drop Column does not do yet.';

export const sqliteColumnDrop: ColumnDropDialect = {
  queries: ({ table }) => [
    { id: 'objects', label: 'The schema', sql: 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name', params: [] },
    { id: 'columns', label: 'The columns', sql: 'SELECT name, type, "notnull" AS not_null, pk, hidden FROM pragma_table_xinfo(?)', params: [table] },
    {
      id: 'foreignKeys',
      label: 'Foreign keys',
      sql:
        'SELECT m.name AS table_name, f.id AS id, f.seq AS seq, f."table" AS parent, f."from" AS from_column, f."to" AS to_column ' +
        "FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type = 'table' ORDER BY m.name, f.id, f.seq",
      params: [],
    },
  ],

  read: (input, results) => {
    const master = rowsOf(results, 'objects');
    const row = master.find((r) => text(r.type) === 'table' && same(text(r.name), input.table));
    const infos = rowsOf(results, 'columns');
    const info = infos.find((r) => same(text(r.name), input.column));
    if (!row || !info) throw new Error(`Fox could not read the column ${input.table}.${input.column}.`);
    const name = text(info.name);
    const table = text(row.name);
    const all = infos.map((r) => text(r.name));
    const uses = (sql: string) => columnsNamed(sql, all, 'sqlite');
    const usesIt = (sql: string) => uses(sql).some((n) => same(n, name));
    const create = text(row.sql);
    const virtual = hasWords(create, 'sqlite', 'CREATE', 'VIRTUAL');
    const objects: ColumnDropObject[] = [];
    const elements = virtual ? [] : tableElements(create, 'sqlite').elements;
    const own = elements.find((e) => e.kind === 'column' && same(e.name, name));
    const spec = (e: { text: string }) => afterFirst(e.text, 'sqlite');

    if (Number(text(info.pk)) > 0) {
      objects.push({ kind: 'primary-key', name: 'PRIMARY KEY', certain: true, columns: infos.filter((r) => Number(text(r.pk)) > 0).map((r) => text(r.name)) });
    }
    if (own) {
      const rule = spec(own);
      if (hasWords(rule, 'sqlite', 'UNIQUE')) objects.push({ kind: 'unique', name: `on ${name}`, certain: true, columns: [name], refuse: REBUILD });
      if (hasWords(rule, 'sqlite', 'DEFAULT')) objects.push({ kind: 'default', name: '', certain: true, implicit: true, detail: rule });
      if (hasWords(rule, 'sqlite', 'REFERENCES')) objects.push({ kind: 'foreign-key', name: `on ${name}`, certain: true, columns: [name], implicit: true, detail: rule });
      if (hasWords(rule, 'sqlite', 'CHECK')) {
        const local = withoutReferences(rule, 'sqlite');
        objects.push({ kind: 'check', name: `on ${name}`, certain: false, columns: [name, ...uses(local).filter((n) => !same(n, name))], implicit: true, detail: rule });
      }
    }
    for (const e of elements) {
      if (e === own) continue;
      if (e.kind === 'column') {
        const rule = spec(e);
        // A REFERENCES names the parent's columns, not this table's.
        const local = withoutReferences(rule, 'sqlite');
        if (!usesIt(local)) continue;
        if (hasWords(local, 'sqlite', 'AS')) objects.push({ kind: 'generated-column', name: e.name, certain: false, detail: e.text });
        else objects.push({ kind: 'check', name: `on ${e.name}`, certain: false, columns: uses(local), refuse: REBUILD, detail: e.text });
        continue;
      }
      const check = e.kind === 'check' ? fromWord(e.text, 'CHECK', 'sqlite') : '';
      const hit = check ? usesIt(check) : e.list.some((n) => same(n, name));
      if (!hit || e.kind === 'primary-key') continue;
      objects.push({
        kind: e.kind,
        name: e.name || e.text,
        certain: e.kind !== 'check',
        columns: check ? uses(check) : e.list,
        refuse: REBUILD,
        detail: e.text,
      });
    }

    for (const i of master.filter((r) => text(r.type) === 'index' && same(text(r.tbl_name), table) && text(r.sql))) {
      const sql = text(i.sql);
      if (!usesIt(sql.slice(sql.indexOf('(')))) continue;
      const index = tableElementsOfIndex(sql);
      const rebuilt = withoutIndexColumn(sql, name, 'sqlite');
      objects.push({
        kind: 'index',
        name: text(i.name),
        certain: !index.partial && !index.keys.includes(''),
        columns: index.keys,
        unique: hasWords(sql, 'sqlite', 'CREATE', 'UNIQUE'),
        partial: index.partial,
        expression: index.keys.includes(''),
        detail: sql,
        dropSql: `DROP INDEX ${q(text(i.name))};`,
        createSql: `${sql};`,
        ...(rebuilt ? { rebuildSql: `${rebuilt};` } : {}),
      });
    }

    // One foreign key is several rows. `to` is NULL when it points at the parent's primary key.
    const isKey = Number(text(info.pk)) > 0;
    const seen = new Set<string>();
    for (const f of rowsOf(results, 'foreignKeys')) {
      if (!same(text(f.parent), table)) continue;
      const points = text(f.to_column) ? same(text(f.to_column), name) : isKey;
      const key = `${text(f.table_name)}.${text(f.id)}`;
      if (!points || seen.has(key)) continue;
      seen.add(key);
      objects.push({ kind: 'inbound-foreign-key', name: `${text(f.table_name)}.${text(f.from_column)}`, table: text(f.table_name), certain: true, columns: [text(f.from_column)] });
    }

    const bodies: ScannedText[] = master
      .filter((r) => text(r.type) === 'view' || text(r.type) === 'trigger')
      .map((r) => ({
        kind: text(r.type) === 'view' ? 'view' : 'trigger',
        name: text(r.name),
        definition: text(r.sql),
        onTable: text(r.type) === 'trigger' && same(text(r.tbl_name), table),
      }));
    const matched = matchTexts(bodies, { dialect: 'sqlite', table, column: name });

    const notNull = Number(text(info.not_null)) === 1;
    const refuse = virtual
      ? `${table} is a virtual table: its columns cannot be dropped.`
      : infos.length === 1
        ? `${name} is the only column. Drop the table instead.`
        : undefined;
    // SQLite refuses to add a NOT NULL column with no default to a table with rows.
    const back = own ? own.text : `${q(name)} ${text(info.type)}`;
    const blocked = notNull && !hasWords(back, 'sqlite', 'DEFAULT');
    return {
      schema: '',
      table,
      column: { name, type: text(info.type), nullable: !notNull },
      objects: [...objects, ...matched.objects],
      gaps: matched.gaps,
      limits: [...COMMON_LIMITS.filter((l) => !l.startsWith('SQL that a routine')), 'Temporary views and triggers of other connections.'],
      ...(refuse ? { refuse } : {}),
      style: 'statements',
      target: q(table),
      dropColumnSql: `ALTER TABLE ${q(table)} DROP COLUMN ${q(name)};`,
      addColumnSql: [
        ...(blocked ? ['-- It was NOT NULL with no default, which SQLite cannot add to a table with rows: it comes back nullable.'] : []),
        `ALTER TABLE ${q(table)} ADD COLUMN ${blocked ? withoutNotNull(back, 'sqlite') : back};`,
      ],
    };
  },
};

/** An index's key names ('' for an expression) and whether it has a WHERE. */
function tableElementsOfIndex(sql: string): { keys: string[]; partial: boolean } {
  const { elements, tail } = tableElements(sql, 'sqlite');
  // A plain key is a name, then at most COLLATE x and ASC / DESC. Anything else is an expression.
  const plain = (e: { text: string }) => {
    const words = afterFirst(e.text, 'sqlite').toUpperCase().split(/\s+/).filter(Boolean);
    if (words[0] === 'COLLATE') words.splice(0, 2);
    return !e.text.trim().startsWith("'") && (words.length === 0 || (words.length === 1 && ['ASC', 'DESC'].includes(words[0]!)));
  };
  const keys = elements.map((e) => (plain(e) ? e.name : ''));
  return { keys, partial: hasWords(tail, 'sqlite', 'WHERE') };
}
