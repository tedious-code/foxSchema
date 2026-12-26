/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * PostgreSQL early-warning checks. Shared with YugabyteDB, which speaks the same
 * catalog, and in part with CockroachDB.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

const scope = (column: string, schema: string): string =>
  schema ? `${column} = $1` : `${column} NOT LIKE 'pg\\_%' AND ${column} <> 'information_schema'`;
const args = (schema: string): unknown[] => (schema ? [schema] : []);

/**
 * Every sequence with the column it fills: the owning column (serial, identity)
 * or any column whose default calls it. The limit is the smaller of the
 * sequence's own and the column type's: an int4 column behind a bigint sequence
 * stops at 2,147,483,647. The second half adds foreign keys declared smaller
 * than the ids they point at, which fail first.
 */
const idCapacity = (schema: string): EarlyWarningQuery => ({
  sql: `
WITH links AS (
  SELECT d.objid AS seq_oid, d.refobjid AS rel_oid, d.refobjsubid AS attnum
  FROM pg_depend d
  WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
    AND d.deptype IN ('a', 'i') AND d.refobjsubid > 0
  UNION
  SELECT d.refobjid, ad.adrelid, ad.adnum
  FROM pg_depend d
  JOIN pg_attrdef ad ON ad.oid = d.objid
  WHERE d.classid = 'pg_attrdef'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'n'
), ids AS (
  SELECT
    COALESCE(tn.nspname, sn.nspname)::text AS schema_name,
    t.relname::text AS table_name,
    a.attname::text AS column_name,
    s.relname::text AS sequence_name,
    q.last_value AS current_value,
    q.max_value AS sequence_max,
    LEAST(q.max_value, CASE a.atttypid WHEN 'int2'::regtype THEN 32767 WHEN 'int4'::regtype THEN 2147483647 ELSE q.max_value END) AS max_value,
    t.oid AS rel_oid,
    a.attnum
  FROM pg_class s
  JOIN pg_namespace sn ON sn.oid = s.relnamespace
  JOIN pg_sequences q ON q.schemaname = sn.nspname AND q.sequencename = s.relname
  LEFT JOIN links l ON l.seq_oid = s.oid
  LEFT JOIN pg_class t ON t.oid = l.rel_oid
  LEFT JOIN pg_namespace tn ON tn.oid = t.relnamespace
  LEFT JOIN pg_attribute a ON a.attrelid = l.rel_oid AND a.attnum = l.attnum
  WHERE s.relkind = 'S' AND NOT q.cycle AND q.increment_by > 0
    AND COALESCE(t.relispartition, false) = false
), found AS (
  SELECT schema_name, table_name, column_name, sequence_name, NULL::text AS references_column, current_value, max_value
  FROM ids
  UNION ALL
  SELECT cn.nspname::text, c.relname::text, ca.attname::text, ids.sequence_name,
    ids.schema_name || '.' || ids.table_name || '.' || ids.column_name,
    ids.current_value,
    CASE ca.atttypid WHEN 'int2'::regtype THEN 32767 ELSE 2147483647 END
  FROM pg_constraint fk
  CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey) AS k(child_att, parent_att)
  JOIN ids ON ids.rel_oid = fk.confrelid AND ids.attnum = k.parent_att
  JOIN pg_class c ON c.oid = fk.conrelid AND NOT c.relispartition
  JOIN pg_namespace cn ON cn.oid = c.relnamespace
  JOIN pg_attribute ca ON ca.attrelid = fk.conrelid AND ca.attnum = k.child_att
  WHERE fk.contype = 'f'
    AND ca.atttypid IN ('int2'::regtype, 'int4'::regtype)
    AND CASE ca.atttypid WHEN 'int2'::regtype THEN 32767 ELSE 2147483647 END < ids.max_value
)
SELECT * FROM found
WHERE ${scope('schema_name', schema)}
ORDER BY current_value::numeric / max_value DESC NULLS LAST, schema_name, table_name
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: args(schema),
});

/** Every database: one that reaches the limit stops writes on the whole server. */
const wraparound = (): EarlyWarningQuery => ({
  sql: `
SELECT datname::text AS database_name, 'transaction' AS kind, age(datfrozenxid)::bigint AS age,
  current_setting('autovacuum_freeze_max_age')::bigint AS freeze_max_age
FROM pg_database
UNION ALL
SELECT datname::text, 'multixact', mxid_age(datminmxid)::bigint,
  current_setting('autovacuum_multixact_freeze_max_age')::bigint
FROM pg_database
ORDER BY age DESC
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: [],
});

/** @param skipRunningBuilds leave out indexes being built now (needs pg_stat_progress_create_index). */
const invalidObjects = (skipRunningBuilds: boolean) => (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT * FROM (
  SELECT n.nspname::text AS schema_name, t.relname::text AS table_name, i.relname::text AS object_name,
    'index' AS object_type, 'invalid' AS problem
  FROM pg_index x
  JOIN pg_class i ON i.oid = x.indexrelid
  JOIN pg_class t ON t.oid = x.indrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE NOT x.indisvalid${
    skipRunningBuilds
      ? `
    AND NOT EXISTS (SELECT 1 FROM pg_stat_progress_create_index p WHERE p.index_relid = x.indexrelid)`
      : ''
  }
  UNION ALL
  SELECT n.nspname::text, t.relname::text, c.conname::text,
    CASE c.contype WHEN 'f' THEN 'foreign key' WHEN 'c' THEN 'check' ELSE 'constraint' END, 'not validated'
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE NOT c.convalidated
) found
WHERE ${scope('schema_name', schema)}
ORDER BY schema_name, table_name, object_name
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: args(schema),
});

/** Partitions follow their parent, and an extension's tables are not the user's to change. */
const missingPrimaryKey = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT n.nspname::text AS schema_name, t.relname::text AS table_name
FROM pg_class t
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE t.relkind IN ('r', 'p') AND NOT t.relispartition AND t.relpersistence <> 't'
  AND ${scope('n.nspname', schema)}
  AND NOT EXISTS (SELECT 1 FROM pg_index x WHERE x.indrelid = t.oid AND x.indisprimary)
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = t.oid AND d.deptype = 'e')
ORDER BY 1, 2
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: args(schema),
});

export const postgresEarlyWarning: EarlyWarningDialect = {
  'id-capacity': idCapacity,
  'transaction-wraparound': wraparound,
  'recent-backup': 'PostgreSQL keeps no record of its backups. Check the tool or service that takes them.',
  'invalid-objects': invalidObjects(true),
  'missing-primary-key': missingPrimaryKey,
};

/** YugabyteDB: the same catalog, no transaction ID limit, and no view of running index builds. */
export const postgresCompatibleEarlyWarning: EarlyWarningDialect = {
  ...postgresEarlyWarning,
  'transaction-wraparound': 'Only PostgreSQL has a transaction ID limit to watch.',
  'recent-backup': 'This engine keeps no record of its backups in SQL. Check the tool or service that takes them.',
  'invalid-objects': invalidObjects(false),
};
