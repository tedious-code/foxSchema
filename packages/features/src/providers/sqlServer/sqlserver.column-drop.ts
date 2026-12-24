/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column on SQL Server (Azure SQL re-exports it). DROP COLUMN is refused
 * while a constraint, an index, a default or hand-made statistics uses the
 * column, so each is dropped by name first. Views and routines are matched by
 * text, except those bound to the schema, which the catalog ties to the column.
 */
import { COMMON_LIMITS, flag, matchTexts, names, rowsOf, text, type ScannedText } from '../../modules/utilities/column-drop-scan.js';
import { columnsNamed } from '../../modules/utilities/column-drop-text.js';
import type { ColumnDropDialect, ColumnDropObject, ColumnDropRow } from '../../modules/utilities/column-drop.types.js';

const q = (name: string) => `[${name.replace(/]/g, ']]')}]`;
const T = `(SELECT o.object_id FROM sys.objects AS o WHERE o.schema_id = SCHEMA_ID(@p0) AND o.name = @p1 AND o.type = 'U')`;
const COL = `(SELECT c.column_id FROM sys.columns AS c WHERE c.object_id = ${T} AND c.name = @p2)`;
/** A JSON array of quoted strings, built by hand: FOR JSON makes objects. */
const agg = (expr: string, order: string) =>
  `N'[' + STRING_AGG(CONVERT(nvarchar(max), N'"' + STRING_ESCAPE(${expr}, 'json') + N'"'), N',') WITHIN GROUP (ORDER BY ${order}) + N']'`;

const TYPE = `ty.name + CASE
    WHEN ty.is_user_defined = 1 THEN N''
    WHEN ty.name IN (N'nvarchar', N'nchar') THEN N'(' + CASE WHEN c.max_length = -1 THEN N'max' ELSE CONVERT(nvarchar(10), c.max_length / 2) END + N')'
    WHEN ty.name IN (N'varchar', N'char', N'varbinary', N'binary') THEN N'(' + CASE WHEN c.max_length = -1 THEN N'max' ELSE CONVERT(nvarchar(10), c.max_length) END + N')'
    WHEN ty.name IN (N'decimal', N'numeric') THEN N'(' + CONVERT(nvarchar(10), c.precision) + N',' + CONVERT(nvarchar(10), c.scale) + N')'
    WHEN ty.name IN (N'datetime2', N'datetimeoffset', N'time') THEN N'(' + CONVERT(nvarchar(10), c.scale) + N')'
    ELSE N'' END`;

const SQL = {
  column: `
SELECT c.name, ${TYPE} AS type, SCHEMA_NAME(ty.schema_id) AS type_schema, ty.is_user_defined, c.is_nullable, c.is_identity, c.is_computed, c.is_rowguidcol,
  CASE WHEN c.collation_name <> CONVERT(sysname, DATABASEPROPERTYEX(DB_NAME(), 'Collation')) THEN c.collation_name END AS collation_name,
  CONVERT(nvarchar(40), ic.seed_value) AS seed, CONVERT(nvarchar(40), ic.increment_value) AS increment,
  cc.definition AS computed, cc.is_persisted, dc.name AS default_name, dc.definition AS default_definition,
  HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'VIEW DEFINITION') AS can_view
FROM sys.columns AS c
JOIN sys.types AS ty ON ty.user_type_id = c.user_type_id
LEFT JOIN sys.identity_columns AS ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
LEFT JOIN sys.computed_columns AS cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
LEFT JOIN sys.default_constraints AS dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
WHERE c.object_id = ${T} AND c.name = @p2`,
  columns: `
SELECT c.name, cc.definition AS computed FROM sys.columns AS c
LEFT JOIN sys.computed_columns AS cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
WHERE c.object_id = ${T} ORDER BY c.column_id`,
  indexes: `
SELECT i.name, i.type, i.type_desc, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.filter_definition, i.is_padded, i.fill_factor,
  ds.type AS space_type, k.cols AS key_columns, k.descending, inc.cols AS include_columns
FROM sys.indexes AS i
JOIN sys.data_spaces AS ds ON ds.data_space_id = i.data_space_id
OUTER APPLY (SELECT ${agg('c.name', 'ic.key_ordinal')} AS cols, ${agg('CONVERT(nvarchar(1), ic.is_descending_key)', 'ic.key_ordinal')} AS descending
  FROM sys.index_columns AS ic JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
  WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 AND (ic.key_ordinal > 0 OR i.type NOT IN (1, 2))) AS k
OUTER APPLY (SELECT ${agg('c.name', 'ic.index_column_id')} AS cols
  FROM sys.index_columns AS ic JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
  WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 1) AS inc
WHERE i.object_id = ${T} AND i.type > 0 AND i.is_hypothetical = 0
ORDER BY i.name`,
  foreignKeys: `
SELECT fk.name, OBJECT_SCHEMA_NAME(fk.parent_object_id) AS table_schema, OBJECT_NAME(fk.parent_object_id) AS table_name,
  OBJECT_SCHEMA_NAME(fk.referenced_object_id) AS parent_schema, OBJECT_NAME(fk.referenced_object_id) AS parent_table,
  CASE WHEN fk.parent_object_id = ${T} AND EXISTS (SELECT 1 FROM sys.foreign_key_columns AS x WHERE x.constraint_object_id = fk.object_id AND x.parent_column_id = ${COL}) THEN 1 ELSE 0 END AS is_own,
  CASE WHEN fk.referenced_object_id = ${T} AND EXISTS (SELECT 1 FROM sys.foreign_key_columns AS x WHERE x.constraint_object_id = fk.object_id AND x.referenced_column_id = ${COL}) THEN 1 ELSE 0 END AS is_inbound,
  fk.delete_referential_action_desc AS on_delete, fk.update_referential_action_desc AS on_update,
  fk.is_disabled, fk.is_not_trusted, k.cols AS columns, k.parents AS parent_columns
FROM sys.foreign_keys AS fk
CROSS APPLY (SELECT ${agg('COL_NAME(fc.parent_object_id, fc.parent_column_id)', 'fc.constraint_column_id')} AS cols,
  ${agg('COL_NAME(fc.referenced_object_id, fc.referenced_column_id)', 'fc.constraint_column_id')} AS parents
  FROM sys.foreign_key_columns AS fc WHERE fc.constraint_object_id = fk.object_id) AS k
WHERE fk.parent_object_id = ${T} OR fk.referenced_object_id = ${T}
ORDER BY fk.name`,
  checks: `SELECT ck.name, ck.definition FROM sys.check_constraints AS ck WHERE ck.parent_object_id = ${T} ORDER BY ck.name`,
  statistics: `
SELECT s.name, k.cols AS columns, s.filter_definition FROM sys.stats AS s
CROSS APPLY (SELECT ${agg('COL_NAME(sc.object_id, sc.column_id)', 'sc.stats_column_id')} AS cols
  FROM sys.stats_columns AS sc WHERE sc.object_id = s.object_id AND sc.stats_id = s.stats_id) AS k
WHERE s.object_id = ${T} AND s.user_created = 1 ORDER BY s.name`,
  bound: `
SELECT DISTINCT o.name, SCHEMA_NAME(o.schema_id) AS schema_name, RTRIM(o.type) AS type
FROM sys.sql_expression_dependencies AS d JOIN sys.objects AS o ON o.object_id = d.referencing_id
WHERE d.referenced_id = ${T} AND d.referenced_minor_id = ${COL} AND d.is_schema_bound_reference = 1 AND o.type IN ('V', 'FN', 'IF', 'TF', 'P', 'TR')`,
  modules: `
SELECT o.name, SCHEMA_NAME(o.schema_id) AS schema_name, RTRIM(o.type) AS type, m.definition,
  CASE WHEN o.parent_object_id = ${T} THEN 1 ELSE 0 END AS on_table
FROM sys.sql_modules AS m JOIN sys.objects AS o ON o.object_id = m.object_id
WHERE o.is_ms_shipped = 0 AND o.type IN ('V', 'FN', 'IF', 'TF', 'P', 'TR')
  AND (m.definition IS NULL OR o.parent_object_id = ${T} OR CHARINDEX(LOWER(@p1), LOWER(m.definition)) > 0
    OR LOWER(m.definition) LIKE '%sp_executesql%' OR LOWER(m.definition) LIKE '%exec%(%')
ORDER BY o.name`,
};

const LABELS: Record<keyof typeof SQL, string> = {
  column: 'The column',
  columns: 'The other columns',
  indexes: 'Indexes and keys',
  foreignKeys: 'Foreign keys',
  checks: 'Check constraints',
  statistics: 'Statistics',
  bound: 'Schema-bound views and routines',
  modules: 'Views, triggers, functions and procedures',
};

const kindOf = (type: string): ColumnDropObject['kind'] =>
  type === 'V' ? 'view' : type === 'P' ? 'procedure' : type === 'TR' ? 'trigger' : 'function';

export const sqlServerColumnDrop: ColumnDropDialect = {
  queries: ({ schema, table, column }) =>
    (Object.keys(SQL) as Array<keyof typeof SQL>).map((id) => ({
      id,
      label: LABELS[id],
      sql: SQL[id].trim(),
      params: SQL[id].includes('@p2') ? [schema || 'dbo', table, column] : [schema || 'dbo', table],
    })),

  read: (input, results) => {
    const schema = input.schema || 'dbo';
    const col = rowsOf(results, 'column')[0];
    if (!col) throw new Error(`Fox could not read the column ${schema}.${input.table}.${input.column}.`);
    const name = text(col.name);
    const target = `${q(schema)}.${q(input.table)}`;
    const same = (a: string) => a.toLowerCase() === name.toLowerCase();
    const all = rowsOf(results, 'columns').map((r) => text(r.name));
    const uses = (sql: string) => columnsNamed(sql, all, 'sqlserver');
    const elsewhere = (s: unknown) => (text(s) && text(s) !== schema ? { schema: text(s) } : {});
    const objects: ColumnDropObject[] = [];

    if (text(col.default_name)) {
      const constraint = text(col.default_name);
      objects.push({
        kind: 'default',
        name: constraint,
        certain: true,
        detail: text(col.default_definition),
        dropSql: `ALTER TABLE ${target} DROP CONSTRAINT ${q(constraint)};`,
        createSql: `ALTER TABLE ${target} ADD CONSTRAINT ${q(constraint)} DEFAULT ${text(col.default_definition)} FOR ${q(name)};`,
      });
    }
    for (const c of rowsOf(results, 'columns')) {
      if (!same(text(c.name)) && text(c.computed) && uses(text(c.computed)).some(same)) {
        objects.push({ kind: 'generated-column', name: text(c.name), certain: true, detail: text(c.computed) });
      }
    }

    for (const i of rowsOf(results, 'indexes')) {
      const keys = i.key_columns ? names(i.key_columns) : [];
      const include = i.include_columns ? names(i.include_columns) : [];
      const filter = text(i.filter_definition);
      if (![...keys, ...include].some(same) && !(filter && uses(filter).some(same))) continue;
      const indexName = text(i.name);
      if (flag(i.is_primary_key)) {
        objects.push({ kind: 'primary-key', name: indexName, certain: true, columns: keys });
        continue;
      }
      const constraint = flag(i.is_unique_constraint);
      const descending = i.descending ? names(i.descending) : [];
      const options = Number(text(i.fill_factor)) > 0 ? ` WITH (FILLFACTOR = ${Number(text(i.fill_factor))}${flag(i.is_padded) ? ', PAD_INDEX = ON' : ''})` : '';
      const createSql = (skip: boolean) => {
        const keep = (list: string[]) => list.map((c, n) => ({ c, n })).filter(({ c }) => !skip || !same(c));
        const keyList = keep(keys).map(({ c, n }) => `${q(c)}${descending[n] === '1' ? ' DESC' : ''}`).join(', ');
        if (constraint) return `ALTER TABLE ${target} ADD CONSTRAINT ${q(indexName)} UNIQUE ${text(i.type_desc)} (${keyList})${options};`;
        const carried = keep(include).map(({ c }) => q(c)).join(', ');
        return (
          `CREATE ${flag(i.is_unique) ? 'UNIQUE ' : ''}${text(i.type_desc)} INDEX ${q(indexName)} ON ${target} (${keyList})` +
          `${carried ? ` INCLUDE (${carried})` : ''}${filter ? ` WHERE ${filter}` : ''}${options};`
        );
      };
      const ordinary = Number(text(i.type)) === 1 || Number(text(i.type)) === 2;
      const refuse = !ordinary
        ? `Fox does not script this kind of index (${text(i.type_desc).toLowerCase()}) yet. Drop it first.`
        : text(i.space_type).trim() === 'PS'
          ? 'This index is partitioned, which Fox does not script yet. Drop it first.'
          : undefined;
      objects.push({
        kind: constraint ? 'unique' : 'index',
        name: indexName,
        certain: true,
        columns: keys,
        include,
        unique: flag(i.is_unique),
        partial: Boolean(filter),
        ...(refuse
          ? { refuse }
          : {
              detail: createSql(false),
              dropSql: constraint ? `ALTER TABLE ${target} DROP CONSTRAINT ${q(indexName)};` : `DROP INDEX ${q(indexName)} ON ${target};`,
              createSql: createSql(false),
              ...(keys.every(same) ? {} : { rebuildSql: createSql(true) }),
            }),
      });
    }

    const foreignKeySql = (f: ColumnDropRow) => {
      const action = (when: string, value: unknown) => (text(value) && text(value) !== 'NO_ACTION' ? ` ON ${when} ${text(value).replace('_', ' ')}` : '');
      const off = flag(f.is_disabled) || flag(f.is_not_trusted);
      return (
        `ALTER TABLE ${target}${off ? ' WITH NOCHECK' : ''} ADD CONSTRAINT ${q(text(f.name))} FOREIGN KEY (${names(f.columns).map(q).join(', ')}) ` +
        `REFERENCES ${q(text(f.parent_schema))}.${q(text(f.parent_table))} (${names(f.parent_columns).map(q).join(', ')})` +
        `${action('DELETE', f.on_delete)}${action('UPDATE', f.on_update)};` +
        (flag(f.is_disabled) ? `\nALTER TABLE ${target} NOCHECK CONSTRAINT ${q(text(f.name))};` : '')
      );
    };
    for (const f of rowsOf(results, 'foreignKeys')) {
      if (flag(f.is_inbound)) {
        const from = text(f.table_schema) === schema ? text(f.table_name) : `${text(f.table_schema)}.${text(f.table_name)}`;
        objects.push({ kind: 'inbound-foreign-key', name: text(f.name), table: from, certain: true, columns: names(f.columns) });
      } else if (flag(f.is_own)) {
        objects.push({
          kind: 'foreign-key',
          name: text(f.name),
          certain: true,
          columns: names(f.columns),
          detail: `References ${text(f.parent_schema)}.${text(f.parent_table)}.`,
          dropSql: `ALTER TABLE ${target} DROP CONSTRAINT ${q(text(f.name))};`,
          createSql: foreignKeySql(f),
        });
      }
    }

    for (const c of rowsOf(results, 'checks')) {
      const columns = uses(text(c.definition));
      if (!columns.some(same)) continue;
      objects.push({
        kind: 'check',
        name: text(c.name),
        certain: true,
        columns,
        detail: text(c.definition),
        dropSql: `ALTER TABLE ${target} DROP CONSTRAINT ${q(text(c.name))};`,
        createSql: `ALTER TABLE ${target} ADD CONSTRAINT ${q(text(c.name))} CHECK ${text(c.definition)};`,
      });
    }
    for (const s of rowsOf(results, 'statistics')) {
      const columns = names(s.columns);
      const filter = text(s.filter_definition);
      if (!columns.some(same) && !(filter && uses(filter).some(same))) continue;
      objects.push({
        kind: 'statistics',
        name: text(s.name),
        certain: true,
        columns,
        dropSql: `DROP STATISTICS ${target}.${q(text(s.name))};`,
        createSql: `CREATE STATISTICS ${q(text(s.name))} ON ${target} (${columns.map(q).join(', ')})${filter ? ` WHERE ${filter}` : ''};`,
      });
    }

    const boundRows = rowsOf(results, 'bound');
    const key = (r: ColumnDropRow) => `${text(r.schema_name)}.${text(r.name)}`;
    for (const b of boundRows) {
      objects.push({ kind: kindOf(text(b.type)), name: text(b.name), certain: true, ...elsewhere(b.schema_name), detail: 'Bound to the table with SCHEMABINDING.' });
    }
    const bound = new Set(boundRows.map(key));
    const bodies: ScannedText[] = rowsOf(results, 'modules')
      .filter((m) => !bound.has(key(m)))
      .map((m) => ({
        kind: kindOf(text(m.type)),
        name: text(m.name),
        ...elsewhere(m.schema_name),
        definition: text(m.definition),
        onTable: flag(m.on_table),
      }));
    const matched = matchTexts(bodies, { dialect: 'sqlserver', table: input.table, column: name });
    const gaps = flag(col.can_view)
      ? []
      : ['This login may not view every definition in the database (VIEW DEFINITION), so some objects may exist that are not listed here.'];

    const type = flag(col.is_user_defined) ? `${q(text(col.type_schema))}.${q(text(col.type))}` : text(col.type);
    const nullable = flag(col.is_nullable);
    const identity = flag(col.is_identity);
    const needsFilling = !nullable && !identity && !flag(col.is_computed);
    const spec = flag(col.is_computed)
      ? `AS ${text(col.computed)}${flag(col.is_persisted) ? ' PERSISTED' : ''}`
      : `${type}${text(col.collation_name) ? ` COLLATE ${text(col.collation_name)}` : ''}` +
        `${identity ? ` IDENTITY(${text(col.seed)},${text(col.increment)})` : ''}${flag(col.is_rowguidcol) ? ' ROWGUIDCOL' : ''} ${nullable || needsFilling ? 'NULL' : 'NOT NULL'}`;
    const refuse = all.length === 1 ? `${name} is the only column. Drop the table instead.` : undefined;
    return {
      schema,
      table: input.table,
      column: { name, type, nullable },
      objects: [...objects, ...matched.objects],
      gaps: [...gaps, ...matched.gaps],
      limits: [
        ...COMMON_LIMITS,
        'CLR routines, and index options such as compression: a rebuilt index keeps its order, includes and fill factor only.',
      ],
      ...(refuse ? { refuse } : {}),
      style: 'statements',
      target,
      dropColumnSql: `ALTER TABLE ${target} DROP COLUMN ${q(name)};`,
      addColumnSql: [
        `ALTER TABLE ${target} ADD ${q(name)} ${spec};`,
        ...(needsFilling
          ? [`-- It was NOT NULL. Once it is filled: ALTER TABLE ${target} ALTER COLUMN ${q(name)} ${type} NOT NULL;`]
          : []),
      ],
    };
  },
};
