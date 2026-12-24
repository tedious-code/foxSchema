/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column on MySQL and MariaDB. SHOW CREATE TABLE is the engine's own
 * account of the table, so constraints and indexes are read from it and put
 * back word for word. DDL commits as it runs here, so the whole change is one
 * ALTER TABLE. Left alone, DROP COLUMN quietly shortens every index the column
 * is in; the plan does it in the open, and stops where that changes a rule.
 */
import { COMMON_LIMITS, flag, matchTexts, rowsOf, text, type ScannedText } from '../../modules/utilities/column-drop-scan.js';
import { afterFirst, columnsNamed, foldIdent, fromWord, hasWords, tableElements, withoutIndexColumn, type TableElement } from '../../modules/utilities/column-drop-text.js';
import type { ColumnDropDialect, ColumnDropObject, ColumnDropQuery, ColumnDropRow } from '../../modules/utilities/column-drop.types.js';

const q = (name: string) => `\`${name.replace(/`/g, '``')}\``;
const ME = `CONCAT('''', SUBSTRING_INDEX(CURRENT_USER(), '@', 1), '''@''', SUBSTRING_INDEX(CURRENT_USER(), '@', -1), '''')`;

/** SHOW CREATE TABLE names its columns `Create Table`; a view has `Create View` instead. */
const createTable = (row: ColumnDropRow | undefined): string => {
  const key = Object.keys(row ?? {}).find((k) => k.toLowerCase() === 'create table');
  return key ? text(row![key]) : '';
};

/** MySQL drops a check with DROP CHECK (8.0.16 on), MariaDB with DROP CONSTRAINT. */
export function mysqlFamilyColumnDrop(dialect: 'mysql' | 'mariadb'): ColumnDropDialect {
  const dropCheck = dialect === 'mysql' ? 'DROP CHECK' : 'DROP CONSTRAINT';
  return {
    queries: ({ schema, table }) => {
      const named = (id: string, label: string, sql: string, params: unknown[]): ColumnDropQuery => ({ id, label, sql, params });
      return [
        named('table', 'The table', `SHOW CREATE TABLE ${schema ? `${q(schema)}.` : ''}${q(table)}`, []),
        named(
          'inbound',
          'Foreign keys from other tables',
          `SELECT CONSTRAINT_NAME AS name, TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, COLUMN_NAME AS column_name, REFERENCED_COLUMN_NAME AS referenced_column
FROM information_schema.KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME = ?
ORDER BY TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
          [schema, table]
        ),
        named('views', 'Views', 'SELECT TABLE_NAME AS name, VIEW_DEFINITION AS definition FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME', [schema]),
        named(
          'triggers',
          'Triggers',
          'SELECT TRIGGER_NAME AS name, EVENT_OBJECT_TABLE AS table_name, ACTION_STATEMENT AS definition FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = ? ORDER BY TRIGGER_NAME',
          [schema]
        ),
        named(
          'routines',
          'Functions and procedures',
          'SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS type, ROUTINE_DEFINITION AS definition FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME',
          [schema]
        ),
        named('events', 'Scheduled events', 'SELECT EVENT_NAME AS name, EVENT_DEFINITION AS definition FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME', [schema]),
        // The catalog leaves out what a login may not see, without saying so. Ask what it may see.
        named(
          'privileges',
          'What this login may see',
          `SELECT PRIVILEGE_TYPE AS privilege, 1 AS is_global FROM information_schema.USER_PRIVILEGES WHERE GRANTEE = ${ME}
UNION ALL SELECT PRIVILEGE_TYPE, 0 FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE = ${ME} AND ? LIKE TABLE_SCHEMA`,
          [schema]
        ),
      ];
    },

    read: (input, results) => {
      const create = createTable(rowsOf(results, 'table')[0]);
      if (!create) {
        const why = results.table && 'error' in results.table ? `: ${results.table.error}` : '';
        throw new Error(`Fox could not read the table ${input.table}${why}.`);
      }
      const { elements, tail } = tableElements(create, dialect);
      const same = (a: string, b: string) => foldIdent(a, dialect) === foldIdent(b, dialect);
      const columns = elements.filter((e) => e.kind === 'column');
      const at = columns.findIndex((c) => same(c.name, input.column));
      const own = columns[at];
      if (!own) throw new Error(`${input.table} has no column ${input.column}.`);
      const name = own.name;
      const all = columns.map((c) => c.name);
      const uses = (sql: string) => columnsNamed(sql, all, dialect);
      const target = `${input.schema ? `${q(input.schema)}.` : ''}${q(input.table)}`;
      /** What the column's definition says after its name. */
      const spec = afterFirst(own.text, dialect);
      const objects: ColumnDropObject[] = [];

      if (hasWords(spec, dialect, 'DEFAULT') && !hasWords(spec, dialect, 'DEFAULT', 'NULL')) {
        objects.push({ kind: 'default', name: '', certain: true, implicit: true, detail: spec });
      }
      for (const c of columns) {
        if (c !== own && uses(afterFirst(c.text, dialect)).some((n) => same(n, name))) {
          objects.push({ kind: 'generated-column', name: c.name, certain: false, detail: c.text });
        }
      }
      // MariaDB keeps a check written on the column as part of the column.
      const ruleOnColumn = uses(spec).filter((n) => !same(n, name));
      if (hasWords(spec, dialect, 'CHECK') && ruleOnColumn.length > 0) {
        objects.push({ kind: 'check', name: `on ${name}`, certain: false, columns: [name, ...ruleOnColumn], detail: spec });
      }

      const element = (e: TableElement): ColumnDropObject | undefined => {
        const drop = { dropSql: `DROP INDEX ${q(e.name)}`, createSql: `ADD ${e.text}`, detail: e.text };
        const inList = e.list.some((n) => same(n, name));
        switch (e.kind) {
          case 'primary-key':
            return inList ? { kind: 'primary-key', name: 'PRIMARY KEY', certain: true, columns: e.list } : undefined;
          case 'foreign-key':
            return inList
              ? { kind: 'foreign-key', name: e.name, certain: true, columns: e.list, ...drop, dropSql: `DROP FOREIGN KEY ${q(e.name)}` }
              : undefined;
          case 'check': {
            const named = uses(fromWord(e.text, 'CHECK', dialect));
            return named.some((n) => same(n, name))
              ? { kind: 'check', name: e.name, certain: false, columns: named, ...drop, dropSql: `${dropCheck} ${q(e.name)}` }
              : undefined;
          }
          case 'unique':
          case 'index': {
            const expression = e.list.includes('');
            if (!inList && !(expression && uses(e.text).some((n) => same(n, name)))) return undefined;
            const rebuilt = withoutIndexColumn(e.text, name, dialect);
            return {
              kind: 'index',
              name: e.name,
              certain: !expression,
              columns: e.list,
              unique: e.kind === 'unique',
              expression,
              ...drop,
              ...(rebuilt ? { rebuildSql: `ADD ${rebuilt}` } : {}),
            };
          }
          default:
            return undefined;
        }
      };
      objects.push(...elements.flatMap((e) => element(e) ?? []));

      const inbound = new Map<string, ColumnDropObject & { hit: boolean }>();
      for (const r of rowsOf(results, 'inbound')) {
        const from = same(text(r.table_schema), input.schema) ? text(r.table_name) : `${text(r.table_schema)}.${text(r.table_name)}`;
        const key = `${from}.${text(r.name)}`;
        const fk = inbound.get(key) ?? { kind: 'inbound-foreign-key' as const, name: text(r.name), table: from, certain: true, columns: [], hit: false };
        fk.columns!.push(text(r.column_name));
        if (same(text(r.referenced_column), name)) fk.hit = true;
        inbound.set(key, fk);
      }
      for (const { hit, ...fk } of inbound.values()) if (hit) objects.push(fk);

      const bodies: ScannedText[] = [
        ...rowsOf(results, 'views').map((r) => ({ kind: 'view' as const, name: text(r.name), definition: text(r.definition) })),
        ...rowsOf(results, 'triggers').map((r) => ({
          kind: 'trigger' as const,
          name: text(r.name),
          definition: text(r.definition),
          onTable: same(text(r.table_name), input.table),
        })),
        ...rowsOf(results, 'routines').map((r) => ({
          kind: text(r.type).toUpperCase() === 'PROCEDURE' ? ('procedure' as const) : ('function' as const),
          name: text(r.name),
          definition: text(r.definition),
        })),
        ...rowsOf(results, 'events').map((r) => ({ kind: 'event' as const, name: text(r.name), definition: text(r.definition) })),
      ];
      const matched = matchTexts(bodies, { dialect, table: input.table, column: name });

      const gaps: string[] = [];
      if (results.privileges && 'rows' in results.privileges) {
        const rows = rowsOf(results, 'privileges');
        const has = (...wanted: string[]) => rows.some((r) => wanted.includes(text(r.privilege).toUpperCase()));
        const hasGlobal = (...wanted: string[]) =>
          rows.some((r) => flag(r.is_global) && wanted.includes(text(r.privilege).toUpperCase()));
        const unseen = [
          has('TRIGGER') ? '' : 'triggers',
          hasGlobal('SELECT', 'SHOW_ROUTINE') || has('ALTER ROUTINE', 'CREATE ROUTINE', 'EXECUTE') ? '' : 'functions and procedures',
          has('SHOW VIEW') ? '' : 'views',
          has('EVENT') ? '' : 'scheduled events',
        ].filter(Boolean);
        if (unseen.length) gaps.push(`This login may not be allowed to see all ${unseen.join(', ')}. Some may exist that are not listed here.`);
        if (!hasGlobal('SELECT', 'REFERENCES')) gaps.push('Foreign keys from databases this login cannot see are not listed.');
      }

      const refuse =
        columns.length === 1
          ? `${name} is the only column. Drop the table instead.`
          : uses(tail).some((n) => same(n, name))
            ? 'The table is partitioned by this column. Change the partitioning first.'
            : undefined;
      const previous = columns[at - 1];
      return {
        schema: input.schema,
        table: input.table,
        column: { name, type: spec.split(/\s/)[0] ?? '', nullable: !hasWords(spec, dialect, 'NOT', 'NULL') },
        objects: [...objects, ...matched.objects],
        gaps: [...gaps, ...matched.gaps],
        limits: [...COMMON_LIMITS, 'Views, triggers and routines of other databases on this server.'],
        ...(refuse ? { refuse } : {}),
        style: 'one-alter',
        target,
        dropColumnSql: `DROP COLUMN ${q(name)}`,
        addColumnSql: [`ADD COLUMN ${own.text} ${previous ? `AFTER ${q(previous.name)}` : 'FIRST'}`],
      };
    },
  };
}

export const mysqlColumnDrop = mysqlFamilyColumnDrop('mysql');
