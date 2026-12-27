/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Db2 early-warning checks. NEXTCACHEFIRSTVALUE is the first number not yet
 * cached, so usage can read up to one cache size high.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

/** Db2 folds unquoted identifiers to uppercase in SYSCAT.TABLES.TABSCHEMA; double-quoted names keep exact case. */
const normalizeSchema = (schema: string): string => {
  const s = schema.trim();
  if (!s) return '';
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/""/g, '"');
  return s.toUpperCase();
};
const scope = (column: string, schema: string): string => (normalizeSchema(schema) ? `${column} = ?` : `${column} NOT LIKE 'SYS%'`);
const args = (schema: string): unknown[] => {
  const norm = normalizeSchema(schema);
  return norm ? [norm] : [];
};

const idCapacity = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT found.*, CAST(NULL AS VARCHAR(128)) AS references_column FROM (
  SELECT RTRIM(TABSCHEMA) AS schema_name, TABNAME AS table_name, COLNAME AS column_name,
    CAST(NULL AS VARCHAR(128)) AS sequence_name,
    CAST(NEXTCACHEFIRSTVALUE AS DOUBLE) - 1 AS current_value, CAST(MAXVALUE AS DOUBLE) AS max_value
  FROM SYSCAT.COLIDENTATTRIBUTES
  WHERE CYCLE = 'N' AND INCREMENT > 0
  UNION ALL
  SELECT RTRIM(SEQSCHEMA), CAST(NULL AS VARCHAR(128)), CAST(NULL AS VARCHAR(128)), SEQNAME,
    CAST(NEXTCACHEFIRSTVALUE AS DOUBLE) - 1, CAST(MAXVALUE AS DOUBLE)
  FROM SYSCAT.SEQUENCES
  WHERE SEQTYPE = 'S' AND CYCLE = 'N' AND INCREMENT > 0
) found
WHERE max_value > 0 AND ${scope('schema_name', schema)}
ORDER BY current_value / max_value DESC, schema_name, table_name
FETCH FIRST ${EARLY_WARNING_ROW_LIMIT} ROWS ONLY`.trim(),
  params: args(schema),
});

/** The database's history file. Always one row; NULL when there are none. */
const recentBackup = (): EarlyWarningQuery => ({
  sql: `
SELECT DAYS(CURRENT TIMESTAMP) - DAYS(TIMESTAMP_FORMAT(MAX(START_TIME), 'YYYYMMDDHH24MISS')) AS age_days
FROM SYSIBMADM.DB_HISTORY
WHERE OPERATION = 'B' AND OBJECTTYPE = 'D' AND COALESCE(SQLCODE, 0) >= 0`.trim(),
  params: [],
});

/** Status C: a load or an unchecked constraint left the table pending SET INTEGRITY. */
const invalidObjects = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT RTRIM(TABSCHEMA) AS schema_name, TABNAME AS table_name, TABNAME AS object_name,
  'table' AS object_type, 'waiting for an integrity check' AS problem
FROM SYSCAT.TABLES
WHERE TYPE = 'T' AND STATUS = 'C' AND ${scope('TABSCHEMA', schema)}
ORDER BY 1, 2
FETCH FIRST ${EARLY_WARNING_ROW_LIMIT} ROWS ONLY`.trim(),
  params: args(schema),
});

const missingPrimaryKey = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT RTRIM(t.TABSCHEMA) AS schema_name, t.TABNAME AS table_name
FROM SYSCAT.TABLES t
WHERE t.TYPE = 'T' AND ${scope('t.TABSCHEMA', schema)}
  AND NOT EXISTS (SELECT 1 FROM SYSCAT.TABCONST c WHERE c.TABSCHEMA = t.TABSCHEMA AND c.TABNAME = t.TABNAME AND c.TYPE = 'P')
ORDER BY 1, 2
FETCH FIRST ${EARLY_WARNING_ROW_LIMIT} ROWS ONLY`.trim(),
  params: args(schema),
});

export const db2EarlyWarning: EarlyWarningDialect = {
  'id-capacity': idCapacity,
  'transaction-wraparound': 'Only PostgreSQL has a transaction ID limit to watch.',
  'recent-backup': recentBackup,
  'invalid-objects': invalidObjects,
  'missing-primary-key': missingPrimaryKey,
};
