/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * CockroachDB early-warning checks.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

import { postgresCompatibleEarlyWarning } from '../postgres/postgres.early-warning.js';

/**
 * A table created without a primary key gets a hidden `rowid` one, which the
 * PostgreSQL query would count as a key: to the user the table still has none.
 */
const missingPrimaryKey = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT t.table_schema AS schema_name, t.table_name
FROM information_schema.tables t
WHERE t.table_type = 'BASE TABLE'
  AND ${schema ? 't.table_schema = $1' : "t.table_schema NOT IN ('information_schema', 'pg_catalog', 'crdb_internal', 'pg_extension')"}
  AND NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints c
    JOIN information_schema.key_column_usage k
      ON k.constraint_schema = c.constraint_schema AND k.constraint_name = c.constraint_name AND k.table_name = c.table_name
    JOIN information_schema.columns col
      ON col.table_schema = k.table_schema AND col.table_name = k.table_name AND col.column_name = k.column_name
    WHERE c.constraint_type = 'PRIMARY KEY' AND c.table_schema = t.table_schema AND c.table_name = t.table_name
      AND col.is_hidden = 'NO'
  )
ORDER BY 1, 2
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: schema ? [schema] : [],
});

export const cockroachDbEarlyWarning: EarlyWarningDialect = {
  ...postgresCompatibleEarlyWarning,
  'id-capacity': 'CockroachDB generates 64-bit IDs that are not counted up from 1, so there is no usage to measure.',
  'missing-primary-key': missingPrimaryKey,
};
