/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SQL Server early-warning checks. SQL Server refuses a foreign key whose type
 * differs from the key it points at, so there is no "foreign key too small" case.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

const scope = (column: string, schema: string): string => (schema ? `${column} = @p0` : `${column} <> 'sys'`);
const args = (schema: string): unknown[] => (schema ? [schema] : []);

const typeMax = (type: string, precision: string): string =>
  `CASE ${type} WHEN 'tinyint' THEN 255e0 WHEN 'smallint' THEN 32767e0 WHEN 'int' THEN 2147483647e0
      WHEN 'bigint' THEN 9223372036854775807e0 ELSE POWER(10e0, ${precision}) - 1 END`;

const idCapacity = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT TOP ${EARLY_WARNING_ROW_LIMIT} *, NULL AS references_column FROM (
  SELECT s.name AS schema_name, t.name AS table_name, c.name AS column_name, NULL AS sequence_name,
    CAST(c.last_value AS FLOAT) AS current_value,
    ${typeMax('ty.name', 'c.precision')} AS max_value
  FROM sys.identity_columns c
  JOIN sys.tables t ON t.object_id = c.object_id AND t.is_ms_shipped = 0
  JOIN sys.schemas s ON s.schema_id = t.schema_id
  JOIN sys.types ty ON ty.user_type_id = c.system_type_id
  WHERE CAST(c.increment_value AS FLOAT) > 0
  UNION ALL
  SELECT s.name, NULL, NULL, q.name, CAST(q.current_value AS FLOAT), CAST(q.maximum_value AS FLOAT)
  FROM sys.sequences q
  JOIN sys.schemas s ON s.schema_id = q.schema_id
  WHERE q.is_cycling = 0 AND CAST(q.increment AS FLOAT) > 0
) found
WHERE ${scope('schema_name', schema)}
ORDER BY current_value / NULLIF(max_value, 0) DESC, schema_name, table_name`.trim(),
  params: args(schema),
});

/** msdb records the backups this server took. Always one row; NULL when there are none. */
const recentBackup = (): EarlyWarningQuery => ({
  sql: `
SELECT DATEDIFF(HOUR, MAX(backup_finish_date), GETDATE()) / 24 AS age_days
FROM msdb.dbo.backupset
WHERE database_name = DB_NAME() AND type = 'D'`.trim(),
  params: [],
});

/** NOT FOR REPLICATION constraints are never trusted, by design, so they are left out. */
const invalidObjects = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT TOP ${EARLY_WARNING_ROW_LIMIT} * FROM (
  SELECT s.name AS schema_name, t.name AS table_name, i.name AS object_name, 'index' AS object_type, 'disabled' AS problem
  FROM sys.indexes i
  JOIN sys.tables t ON t.object_id = i.object_id AND t.is_ms_shipped = 0
  JOIN sys.schemas s ON s.schema_id = t.schema_id
  WHERE i.is_disabled = 1 AND i.name IS NOT NULL
  UNION ALL
  SELECT s.name, t.name, k.name, k.kind, CASE WHEN k.is_disabled = 1 THEN 'disabled' ELSE 'not validated' END
  FROM (
    SELECT parent_object_id, name, 'foreign key' AS kind, is_disabled, is_not_trusted, is_not_for_replication FROM sys.foreign_keys
    UNION ALL
    SELECT parent_object_id, name, 'check', is_disabled, is_not_trusted, is_not_for_replication FROM sys.check_constraints
  ) k
  JOIN sys.tables t ON t.object_id = k.parent_object_id AND t.is_ms_shipped = 0
  JOIN sys.schemas s ON s.schema_id = t.schema_id
  WHERE k.is_disabled = 1 OR (k.is_not_trusted = 1 AND k.is_not_for_replication = 0)
) found
WHERE ${scope('schema_name', schema)}
ORDER BY schema_name, table_name, object_name`.trim(),
  params: args(schema),
});

/** A temporal table's history table cannot have a primary key. */
const missingPrimaryKey = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT TOP ${EARLY_WARNING_ROW_LIMIT} s.name AS schema_name, t.name AS table_name
FROM sys.tables t
JOIN sys.schemas s ON s.schema_id = t.schema_id
WHERE t.is_ms_shipped = 0 AND t.temporal_type <> 1 AND t.is_external = 0
  AND OBJECTPROPERTY(t.object_id, 'TableHasPrimaryKey') = 0
  AND ${scope('s.name', schema)}
ORDER BY s.name, t.name`.trim(),
  params: args(schema),
});

export const sqlServerEarlyWarning: EarlyWarningDialect = {
  'id-capacity': idCapacity,
  'transaction-wraparound': 'Only PostgreSQL has a transaction ID limit to watch.',
  'recent-backup': recentBackup,
  'invalid-objects': invalidObjects,
  'missing-primary-key': missingPrimaryKey,
};
