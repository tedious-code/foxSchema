/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * SQLite early-warning checks: an embedded file has only the primary key one.
 */
import { EARLY_WARNING_ROW_LIMIT } from '../../modules/utilities/early-warning.limit.js';
import type { EarlyWarningDialect, EarlyWarningQuery } from '../../modules/utilities/early-warning.types.js';

const missingPrimaryKey = (): EarlyWarningQuery => ({
  sql: `
SELECT 'main' AS schema_name, m.name AS table_name
FROM sqlite_master m
WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.sql NOT LIKE 'CREATE VIRTUAL TABLE%'
  AND NOT EXISTS (SELECT 1 FROM pragma_table_info(m.name) c WHERE c.pk > 0)
ORDER BY m.name
LIMIT ${EARLY_WARNING_ROW_LIMIT}`.trim(),
  params: [],
});

export const sqliteEarlyWarning: EarlyWarningDialect = {
  'id-capacity': 'SQLite row IDs are 64-bit, so they do not run out.',
  'transaction-wraparound': 'Only PostgreSQL has a transaction ID limit to watch.',
  'recent-backup': 'SQLite keeps no record of its backups. Check the tool that copies the file.',
  'invalid-objects': 'SQLite does not report indexes or constraints that are left unfinished.',
  'missing-primary-key': missingPrimaryKey,
};
