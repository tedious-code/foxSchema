/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * MySQL early-warning checks. MariaDB and TiDB share the ID and primary key
 * queries.
 *
 * MySQL refuses a foreign key whose integer size differs from the key it points
 * at, so there is no "foreign key too small" case to look for.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

const SYSTEM = "'mysql', 'information_schema', 'performance_schema', 'sys', 'metrics_schema', 'lightning_task_info'";
const scope = (column: string, schema: string): string => (schema ? `${column} = ?` : `LOWER(${column}) NOT IN (${SYSTEM})`);
const args = (schema: string): unknown[] => (schema ? [schema] : []);

/**
 * AUTO_INCREMENT is the next number, so the last one used is one less. TiDB
 * reports 0 until the first row is inserted: that is unknown, not empty.
 */
export const mysqlIdCapacity = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT found.*, NULL AS sequence_name, NULL AS references_column FROM (
  SELECT
    t.TABLE_SCHEMA AS schema_name,
    t.TABLE_NAME AS table_name,
    c.COLUMN_NAME AS column_name,
    CAST(NULLIF(t.AUTO_INCREMENT, 0) AS DECIMAL(20)) - 1 AS current_value,
    CASE
      WHEN c.COLUMN_TYPE LIKE '%unsigned%' THEN
        CASE LOWER(c.DATA_TYPE) WHEN 'tinyint' THEN 255 WHEN 'smallint' THEN 65535 WHEN 'mediumint' THEN 16777215
          WHEN 'int' THEN 4294967295 WHEN 'bigint' THEN 18446744073709551615 END
      ELSE
        CASE LOWER(c.DATA_TYPE) WHEN 'tinyint' THEN 127 WHEN 'smallint' THEN 32767 WHEN 'mediumint' THEN 8388607
          WHEN 'int' THEN 2147483647 WHEN 'bigint' THEN 9223372036854775807 END
    END AS max_value
  FROM information_schema.TABLES t
  JOIN information_schema.COLUMNS c ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
  WHERE t.TABLE_TYPE = 'BASE TABLE' AND LOWER(c.EXTRA) LIKE '%auto_increment%' AND ${scope('t.TABLE_SCHEMA', schema)}
) found
WHERE max_value IS NOT NULL
ORDER BY current_value / max_value DESC, schema_name, table_name
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: args(schema),
});

export const mysqlMissingPrimaryKey = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT t.TABLE_SCHEMA AS schema_name, t.TABLE_NAME AS table_name
FROM information_schema.TABLES t
LEFT JOIN information_schema.TABLE_CONSTRAINTS c
  ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME AND c.CONSTRAINT_TYPE = 'PRIMARY KEY'
WHERE t.TABLE_TYPE = 'BASE TABLE' AND c.CONSTRAINT_NAME IS NULL AND ${scope('t.TABLE_SCHEMA', schema)}
ORDER BY 1, 2
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: args(schema),
});

/** MySQL has no invalid indexes; a check can be declared and then not enforced (8.0.16+). */
const invalidObjects = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT TABLE_SCHEMA AS schema_name, TABLE_NAME AS table_name, CONSTRAINT_NAME AS object_name,
  'check' AS object_type, 'not enforced' AS problem
FROM information_schema.TABLE_CONSTRAINTS
WHERE ENFORCED = 'NO' AND ${scope('TABLE_SCHEMA', schema)}
ORDER BY 1, 2, 3
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: args(schema),
});

export const mysqlEarlyWarning: EarlyWarningDialect = {
  'id-capacity': mysqlIdCapacity,
  'transaction-wraparound': 'Only PostgreSQL has a transaction ID limit to watch.',
  'recent-backup': 'MySQL keeps no record of its backups. Check the tool or service that takes them.',
  'invalid-objects': invalidObjects,
  'missing-primary-key': mysqlMissingPrimaryKey,
};
