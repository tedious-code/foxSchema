/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column on PostgreSQL. pg_depend, pg_constraint and pg_index record
 * every dependency except what sits in a routine's body, so only those are
 * text matches. DROP COLUMN here takes the table's own indexes and constraints
 * with it without a word, so the plan names and drops each one itself.
 */
import { COMMON_LIMITS, flag, matchTexts, names, rowsOf, text, type ScannedText } from '../../modules/utilities/column-drop-scan.js';
import { withoutIndexColumn } from '../../modules/utilities/column-drop-text.js';
import type { ColumnDropDialect, ColumnDropObject } from '../../modules/utilities/column-drop.types.js';

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** The table and the column as `t.oid` and `a.attnum`. Every query starts from it. */
const TARGET = `
  FROM pg_catalog.pg_class t
  JOIN pg_catalog.pg_namespace tn ON tn.oid = t.relnamespace
  JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND NOT a.attisdropped AND a.attnum > 0`;
const WHERE = `WHERE tn.nspname = $1::text AND t.relname = $2::text AND a.attname = $3::text`;
/** Column names of an attnum array, in its order, as JSON. */
const attNames = (rel: string, nums: string) =>
  `(SELECT json_agg(x.attname ORDER BY k.n) FROM unnest(${nums}) WITH ORDINALITY AS k(num, n) ` +
  `LEFT JOIN pg_catalog.pg_attribute x ON x.attrelid = ${rel} AND x.attnum = k.num)`;

const SQL = {
  column: `
SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null,
  a.attidentity::text AS identity, a.attgenerated::text AS generated, a.attinhcount AS inherited,
  pg_get_expr(d.adbin, d.adrelid) AS default_expr, col_description(t.oid, a.attnum) AS comment,
  CASE WHEN a.attcollation <> ty.typcollation THEN quote_ident(cn.nspname) || '.' || quote_ident(co.collname) END AS collation,
  t.relkind::text AS relkind, t.relispartition AS is_partition,
  EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhparent = t.oid) AS has_children,
  (SELECT count(*)::int FROM pg_catalog.pg_attribute c WHERE c.attrelid = t.oid AND c.attnum > 0 AND NOT c.attisdropped) AS column_count
${TARGET}
  JOIN pg_catalog.pg_type ty ON ty.oid = a.atttypid
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
  LEFT JOIN pg_catalog.pg_collation co ON co.oid = a.attcollation
  LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = co.collnamespace
${WHERE}`,
  constraints: `
SELECT c.conname AS name, c.contype::text AS type, pg_get_constraintdef(c.oid) AS def,
  cn.nspname AS table_schema, cr.relname AS table_name,
  (c.conrelid = t.oid AND a.attnum = ANY(c.conkey)) AS is_own,
  (c.contype = 'f' AND c.confrelid = t.oid AND a.attnum = ANY(c.confkey)) AS is_inbound,
  ${attNames('c.conrelid', 'c.conkey')} AS columns
${TARGET}
  JOIN pg_catalog.pg_constraint c
    ON (c.conrelid = t.oid AND a.attnum = ANY(c.conkey)) OR (c.confrelid = t.oid AND a.attnum = ANY(c.confkey))
  JOIN pg_catalog.pg_class cr ON cr.oid = c.conrelid
  JOIN pg_catalog.pg_namespace cn ON cn.oid = cr.relnamespace
${WHERE}
ORDER BY c.conname`,
  indexes: `
SELECT ic.relname AS name, pg_get_indexdef(i.indexrelid) AS def, i.indisunique AS is_unique,
  i.indexprs IS NOT NULL AS has_expression, i.indpred IS NOT NULL AS is_partial, i.indisreplident AS is_replica_identity,
  ${attNames('t.oid', '(i.indkey::int2[])[0:i.indnkeyatts - 1]')} AS keys,
  ${attNames('t.oid', '(i.indkey::int2[])[i.indnkeyatts:]')} AS include
${TARGET}
  JOIN pg_catalog.pg_index i ON i.indrelid = t.oid
  JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
${WHERE}
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid = i.indexrelid AND c.conrelid = t.oid AND c.contype IN ('p', 'u', 'x'))
  AND (a.attnum = ANY(i.indkey::int2[]) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = i.indexrelid
      AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = t.oid AND d.refobjsubid = a.attnum))
ORDER BY ic.relname`,
  dependents: `
SELECT DISTINCT cls.relname AS class, d.deptype::text AS deptype,
  pg_describe_object(d.classid, d.objid, d.objsubid) AS description,
  COALESCE(rc.relname, tg.tgname, fn.proname, pol.polname, st.stxname, seq.relname, ga.attname) AS name,
  COALESCE(rn.nspname, fnn.nspname, seqn.nspname, stn.nspname) AS schema_name,
  rc.relkind::text AS view_kind, fn.prokind::text AS routine_kind,
  (ad.adrelid = t.oid AND ad.adnum = a.attnum) AS is_own_default, ga.attgenerated::text AS other_generated,
  CASE WHEN cls.relname = 'pg_statistic_ext' THEN pg_get_statisticsobjdef(d.objid) END AS def,
  seq.relkind::text AS rel_kind
${TARGET}
  JOIN pg_catalog.pg_depend d ON d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = t.oid AND d.refobjsubid = a.attnum
  JOIN pg_catalog.pg_class cls ON cls.oid = d.classid
  LEFT JOIN pg_catalog.pg_rewrite r ON cls.relname = 'pg_rewrite' AND r.oid = d.objid
  LEFT JOIN pg_catalog.pg_class rc ON rc.oid = r.ev_class
  LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
  LEFT JOIN pg_catalog.pg_trigger tg ON cls.relname = 'pg_trigger' AND tg.oid = d.objid
  LEFT JOIN pg_catalog.pg_proc fn ON cls.relname = 'pg_proc' AND fn.oid = d.objid
  LEFT JOIN pg_catalog.pg_namespace fnn ON fnn.oid = fn.pronamespace
  LEFT JOIN pg_catalog.pg_policy pol ON cls.relname = 'pg_policy' AND pol.oid = d.objid
  LEFT JOIN pg_catalog.pg_statistic_ext st ON cls.relname = 'pg_statistic_ext' AND st.oid = d.objid
  LEFT JOIN pg_catalog.pg_namespace stn ON stn.oid = st.stxnamespace
  LEFT JOIN pg_catalog.pg_class seq ON cls.relname = 'pg_class' AND seq.oid = d.objid
  LEFT JOIN pg_catalog.pg_namespace seqn ON seqn.oid = seq.relnamespace
  LEFT JOIN pg_catalog.pg_attrdef ad ON cls.relname = 'pg_attrdef' AND ad.oid = d.objid
  LEFT JOIN pg_catalog.pg_attribute ga ON ga.attrelid = ad.adrelid AND ga.attnum = ad.adnum
${WHERE}`,
  routines: `
SELECT fn.proname AS name, n.nspname AS schema_name, fn.prokind::text AS kind, l.lanname AS language, fn.prosrc AS source,
  (SELECT string_agg(tg.tgname, ', ' ORDER BY tg.tgname) FROM pg_catalog.pg_trigger tg
    JOIN pg_catalog.pg_class t ON t.oid = tg.tgrelid JOIN pg_catalog.pg_namespace tn ON tn.oid = t.relnamespace
    WHERE tg.tgfoid = fn.oid AND NOT tg.tgisinternal AND tn.nspname = $1::text AND t.relname = $2::text) AS triggers
FROM pg_catalog.pg_proc fn
JOIN pg_catalog.pg_namespace n ON n.oid = fn.pronamespace
JOIN pg_catalog.pg_language l ON l.oid = fn.prolang
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND l.lanname NOT IN ('c', 'internal') AND fn.prosrc <> ''
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend e WHERE e.classid = 'pg_catalog.pg_proc'::regclass AND e.objid = fn.oid AND e.deptype = 'e')
ORDER BY n.nspname, fn.proname`,
};

const LABELS: Record<keyof typeof SQL, string> = {
  column: 'The column',
  constraints: 'Keys and constraints',
  indexes: 'Indexes',
  dependents: 'Views, generated columns, triggers and policies',
  routines: 'Functions and procedures',
};

export const postgresColumnDrop: ColumnDropDialect = {
  queries: ({ schema, table, column }) =>
    (Object.keys(SQL) as Array<keyof typeof SQL>).map((id) => ({
      id,
      label: LABELS[id],
      sql: SQL[id].trim(),
      params: id === 'routines' ? [schema || 'public', table] : [schema || 'public', table, column],
    })),

  read: (input, results) => {
    const schema = input.schema || 'public';
    const col = rowsOf(results, 'column')[0];
    if (!col) throw new Error(`Fox could not read the column ${schema}.${input.table}.${input.column}.`);
    const name = text(col.name);
    const target = `${q(schema)}.${q(input.table)}`;
    const defaultExpr = text(col.default_expr);
    const generated = text(col.generated) !== '';
    const objects: ColumnDropObject[] = [];
    const elsewhere = (s: unknown) => (text(s) && text(s) !== schema ? { schema: text(s) } : {});

    if (defaultExpr && !generated) {
      objects.push({ kind: 'default', name: defaultExpr, certain: true, implicit: true });
    }

    for (const c of rowsOf(results, 'constraints')) {
      const conname = text(c.name);
      const columns = names(c.columns);
      const type = text(c.type);
      if (flag(c.is_inbound)) {
        const from = text(c.table_schema) === schema ? text(c.table_name) : `${text(c.table_schema)}.${text(c.table_name)}`;
        objects.push({ kind: 'inbound-foreign-key', name: conname, table: from, certain: true, columns });
        continue;
      }
      if (type === 'n' || type === 't') continue; // NOT NULL goes with the column; a constraint trigger is listed as a trigger
      const kind = type === 'p' ? 'primary-key' : type === 'u' ? 'unique' : type === 'f' ? 'foreign-key' : type === 'c' ? 'check' : 'other';
      objects.push({
        kind,
        name: conname,
        certain: true,
        columns,
        detail: text(c.def),
        dropSql: `ALTER TABLE ${target} DROP CONSTRAINT ${q(conname)};`,
        createSql: `ALTER TABLE ${target} ADD CONSTRAINT ${q(conname)} ${text(c.def)};`,
      });
    }

    for (const i of rowsOf(results, 'indexes')) {
      const def = text(i.def);
      const rebuilt = withoutIndexColumn(def, name, 'postgres');
      objects.push({
        kind: 'index',
        name: text(i.name),
        certain: true,
        columns: names(i.keys),
        include: names(i.include),
        unique: flag(i.is_unique),
        partial: flag(i.is_partial),
        expression: flag(i.has_expression),
        detail: def,
        dropSql: `DROP INDEX ${q(schema)}.${q(text(i.name))};`,
        createSql: `${def};`,
        ...(rebuilt ? { rebuildSql: `${rebuilt};` } : {}),
        ...(flag(i.is_replica_identity) ? { refuse: 'Replication identifies rows by this index. Choose another replica identity first.' } : {}),
      });
    }

    const sequences: string[] = [];
    for (const d of rowsOf(results, 'dependents')) {
      const cls = text(d.class);
      const base = { name: text(d.name) || text(d.description), certain: true, ...elsewhere(d.schema_name) };
      if (cls === 'pg_constraint' || flag(d.is_own_default)) continue;
      if (cls === 'pg_class') {
        // 'a' is a sequence the column owns (serial). 'i' is an identity's, which is part of the column.
        if (text(d.rel_kind) === 'S' && text(d.deptype) === 'a') {
          const sequence = `${q(text(d.schema_name) || schema)}.${q(text(d.name))}`;
          sequences.push(`ALTER SEQUENCE ${sequence} OWNED BY ${target}.${q(name)};`);
          objects.push({ kind: 'sequence', ...base, implicit: true, createSql: `CREATE SEQUENCE ${sequence};` });
        }
        continue;
      }
      if (cls === 'pg_rewrite') {
        const view = text(d.view_kind);
        if (view === 'v') objects.push({ kind: 'view', ...base });
        else if (view === 'm') objects.push({ kind: 'materialized-view', ...base });
        else objects.push({ kind: 'other', ...base, name: text(d.description) });
      } else if (cls === 'pg_attrdef') objects.push({ kind: 'generated-column', ...base });
      else if (cls === 'pg_trigger') objects.push({ kind: 'trigger', ...base, detail: 'Named in its UPDATE OF list or its WHEN rule.' });
      else if (cls === 'pg_proc') objects.push({ kind: text(d.routine_kind) === 'p' ? 'procedure' : 'function', ...base });
      else if (cls === 'pg_policy') objects.push({ kind: 'policy', ...base });
      else if (cls === 'pg_statistic_ext') {
        objects.push({ kind: 'statistics', ...base, implicit: true, detail: text(d.def), createSql: `${text(d.def)};` });
      } else objects.push({ kind: 'other', ...base, name: text(d.description) });
    }

    const gaps: string[] = [];
    const foreign: string[] = [];
    const bodies: ScannedText[] = [];
    for (const r of rowsOf(results, 'routines')) {
      const label = text(r.schema_name) === schema ? text(r.name) : `${text(r.schema_name)}.${text(r.name)}`;
      if (!['sql', 'plpgsql'].includes(text(r.language))) {
        // SQL inside another language is a string there, so only the raw text can hint at the table.
        if (text(r.triggers) || text(r.source).toLowerCase().includes(input.table.toLowerCase())) {
          foreign.push(`${label} (${text(r.language)})`);
        }
        continue;
      }
      const triggers = text(r.triggers);
      bodies.push({
        kind: text(r.kind) === 'p' ? 'procedure' : 'function',
        name: text(r.name),
        ...elsewhere(r.schema_name),
        definition: text(r.source),
        onTable: Boolean(triggers),
        ...(triggers ? { detail: `Runs from the trigger ${triggers} on this table.` } : {}),
      });
    }
    if (foreign.length) gaps.push(`Routines in a language Fox does not read: ${foreign.join(', ')}.`);
    const matched = matchTexts(bodies, { dialect: 'postgres', table: input.table, column: name });

    const identity = text(col.identity);
    const tail = generated
      ? ` GENERATED ALWAYS AS (${defaultExpr}) ${text(col.generated) === 'v' ? 'VIRTUAL' : 'STORED'}`
      : identity
        ? ` GENERATED ${identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`
        : defaultExpr
          ? ` DEFAULT ${defaultExpr}`
          : '';
    const notNull = flag(col.not_null);
    const collate = text(col.collation) ? ` COLLATE ${text(col.collation)}` : '';
    const addColumnSql = [
      `ALTER TABLE ${target} ADD COLUMN ${q(name)} ${text(col.type)}${collate}${tail}${notNull && tail ? ' NOT NULL' : ''};`,
      ...sequences,
      ...(notNull && !tail
        ? [`-- It was NOT NULL. Once it is filled: ALTER TABLE ${target} ALTER COLUMN ${q(name)} SET NOT NULL;`]
        : []),
      ...(text(col.comment) ? [`COMMENT ON COLUMN ${target}.${q(name)} IS ${lit(text(col.comment))};`] : []),
    ];

    const refuse =
      text(col.relkind) === 'p' || flag(col.is_partition) || flag(col.has_children) || Number(text(col.inherited)) > 0
        ? 'Partitioned and inherited tables are not covered yet: the drop reaches the other tables of the family too.'
        : text(col.relkind) !== 'r'
          ? `${input.table} is not an ordinary table.`
          : Number(text(col.column_count)) === 1
            ? `${name} is the only column. Drop the table instead.`
            : undefined;

    return {
      schema,
      table: input.table,
      column: { name, type: text(col.type), nullable: !notNull },
      objects: [...objects, ...matched.objects],
      gaps: [...gaps, ...matched.gaps],
      limits: [
        ...COMMON_LIMITS,
        'Privileges granted on the column alone, and the column’s position in the table: the rollback does not restore them.',
        'A rebuilt index’s comment and tablespace, which are not carried over.',
      ],
      ...(refuse ? { refuse } : {}),
      style: 'statements',
      target,
      dropColumnSql: `ALTER TABLE ${target} DROP COLUMN ${q(name)};`,
      addColumnSql,
    };
  },
};
