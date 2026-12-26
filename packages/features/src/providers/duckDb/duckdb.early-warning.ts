/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * DuckDB early-warning checks: an embedded file has only the primary key one.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

const missingPrimaryKey = (schema: string): EarlyWarningQuery => ({
  sql: `
SELECT schema_name, table_name
FROM duckdb_tables()
WHERE NOT internal AND NOT temporary AND NOT has_primary_key${schema ? ' AND schema_name = ?' : ''}
ORDER BY 1, 2
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: schema ? [schema] : [],
});

export const duckDbEarlyWarning: EarlyWarningDialect = {
  'id-capacity': 'DuckDB does not link sequences to the columns they fill, so Fox does not measure this.',
  'transaction-wraparound': 'Only PostgreSQL has a transaction ID limit to watch.',
  'recent-backup': 'DuckDB keeps no record of its backups. Check the tool that copies the file.',
  'invalid-objects': 'DuckDB does not report indexes or constraints that are left unfinished.',
  'missing-primary-key': missingPrimaryKey,
};
