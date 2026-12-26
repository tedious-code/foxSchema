/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Oracle early-warning checks. LAST_NUMBER is the first number not yet cached, so
 * usage can read up to one cache size high.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

/** Oracle folds unquoted identifiers to uppercase in ALL_TABLES.OWNER / ALL_SEQUENCES; double-quoted names keep exact case. */
const normalizeSchema = (schema: string): string => {
  const s = schema.trim();
  if (!s) return '';
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/""/g, '"');
  return s.toUpperCase();
};
const scope = (column: string, schema: string): string =>
  normalizeSchema(schema) ? `${column} = :1` : `${column} NOT IN (SELECT USERNAME FROM ALL_USERS WHERE ORACLE_MAINTAINED = 'Y')`;
const args = (schema: string): unknown[] => {
  const norm = normalizeSchema(schema);
  return norm ? [norm] : [];
};

/** An identity column stops at the smaller of its sequence and its NUMBER precision. */
const idCapacity = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT found.*, TO_CHAR(NULL) AS references_column FROM (
  SELECT q.SEQUENCE_OWNER AS schema_name, i.TABLE_NAME AS table_name, i.COLUMN_NAME AS column_name,
    q.SEQUENCE_NAME AS sequence_name, q.LAST_NUMBER - 1 AS current_value,
    LEAST(q.MAX_VALUE, CASE WHEN c.DATA_PRECISION IS NOT NULL
      THEN POWER(10, c.DATA_PRECISION - NVL(c.DATA_SCALE, 0)) - 1 ELSE q.MAX_VALUE END) AS max_value
  FROM ALL_SEQUENCES q
  LEFT JOIN ALL_TAB_IDENTITY_COLS i ON i.OWNER = q.SEQUENCE_OWNER AND i.SEQUENCE_NAME = q.SEQUENCE_NAME
  LEFT JOIN ALL_TAB_COLUMNS c ON c.OWNER = i.OWNER AND c.TABLE_NAME = i.TABLE_NAME AND c.COLUMN_NAME = i.COLUMN_NAME
  WHERE q.CYCLE_FLAG = 'N' AND q.INCREMENT_BY > 0 AND ${scope('q.SEQUENCE_OWNER', schema)}
) found
ORDER BY current_value / max_value DESC, schema_name, table_name
FETCH FIRST ${EARLY_WARNING_ROW_LIMIT} ROWS ONLY`.trim(),
  params: args(schema),
});

/** RMAN's own history. Always one row; NULL when there are none. */
const recentBackup = (): EarlyWarningQuery => ({
  sql: `
SELECT TRUNC(SYSDATE - MAX(END_TIME)) AS age_days
FROM V$RMAN_BACKUP_JOB_DETAILS
WHERE INPUT_TYPE IN ('DB FULL', 'DB INCR') AND STATUS LIKE 'COMPLETED%'`.trim(),
  params: [],
});

const invalidObjects = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT * FROM (
  SELECT TABLE_OWNER AS schema_name, TABLE_NAME AS table_name, INDEX_NAME AS object_name, 'index' AS object_type, 'unusable' AS problem
  FROM ALL_INDEXES WHERE STATUS = 'UNUSABLE'
  UNION
  SELECT i.TABLE_OWNER, i.TABLE_NAME, i.INDEX_NAME, 'index', 'unusable'
  FROM ALL_IND_PARTITIONS p JOIN ALL_INDEXES i ON i.OWNER = p.INDEX_OWNER AND i.INDEX_NAME = p.INDEX_NAME
  WHERE p.STATUS = 'UNUSABLE'
  UNION
  SELECT OWNER, TABLE_NAME, CONSTRAINT_NAME,
    CASE CONSTRAINT_TYPE WHEN 'R' THEN 'foreign key' WHEN 'C' THEN 'check' WHEN 'P' THEN 'primary key' ELSE 'unique' END,
    CASE STATUS WHEN 'DISABLED' THEN 'disabled' ELSE 'not validated' END
  FROM ALL_CONSTRAINTS
  WHERE CONSTRAINT_TYPE IN ('P', 'U', 'R', 'C') AND TABLE_NAME NOT LIKE 'BIN$%'
    AND (STATUS = 'DISABLED' OR VALIDATED = 'NOT VALIDATED')
) found
WHERE ${scope('schema_name', schema)}
ORDER BY schema_name, table_name, object_name
FETCH FIRST ${EARLY_WARNING_ROW_LIMIT} ROWS ONLY`.trim(),
  params: args(schema),
});

const missingPrimaryKey = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT t.OWNER AS schema_name, t.TABLE_NAME AS table_name
FROM ALL_TABLES t
WHERE t.TEMPORARY = 'N' AND t.NESTED = 'NO' AND t.SECONDARY = 'N' AND t.DROPPED = 'NO'
  AND (t.IOT_TYPE IS NULL OR t.IOT_TYPE = 'IOT')
  AND ${scope('t.OWNER', schema)}
  AND NOT EXISTS (SELECT 1 FROM ALL_CONSTRAINTS c WHERE c.OWNER = t.OWNER AND c.TABLE_NAME = t.TABLE_NAME AND c.CONSTRAINT_TYPE = 'P')
  AND NOT EXISTS (SELECT 1 FROM ALL_MVIEWS m WHERE m.OWNER = t.OWNER AND m.CONTAINER_NAME = t.TABLE_NAME)
  AND NOT EXISTS (SELECT 1 FROM ALL_EXTERNAL_TABLES e WHERE e.OWNER = t.OWNER AND e.TABLE_NAME = t.TABLE_NAME)
ORDER BY 1, 2
FETCH FIRST ${EARLY_WARNING_ROW_LIMIT} ROWS ONLY`.trim(),
  params: args(schema),
});

export const oracleEarlyWarning: EarlyWarningDialect = {
  'id-capacity': idCapacity,
  'transaction-wraparound': 'Only PostgreSQL has a transaction ID limit to watch.',
  'recent-backup': recentBackup,
  'invalid-objects': invalidObjects,
  'missing-primary-key': missingPrimaryKey,
};
