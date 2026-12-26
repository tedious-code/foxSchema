/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Maps a dialect id to its early-warning checks. An engine left out reports every
 * check as skipped.
 */
import type { EarlyWarningDialect } from './early-warning.types.js';
import { postgresEarlyWarning } from '../../providers/postgres/postgres.early-warning.js';
import { yugabyteDbEarlyWarning } from '../../providers/yugabyteDb/yugabytedb.early-warning.js';
import { cockroachDbEarlyWarning } from '../../providers/cockroachDb/cockroachdb.early-warning.js';
import { mysqlEarlyWarning } from '../../providers/mysql/mysql.early-warning.js';
import { mariaDbEarlyWarning } from '../../providers/mariaDb/mariadb.early-warning.js';
import { tiDbEarlyWarning } from '../../providers/tiDb/tidb.early-warning.js';
import { sqlServerEarlyWarning } from '../../providers/sqlServer/sqlserver.early-warning.js';
import { azureSqlEarlyWarning } from '../../providers/azureSql/azuresql.early-warning.js';
import { oracleEarlyWarning } from '../../providers/oracle/oracle.early-warning.js';
import { db2EarlyWarning } from '../../providers/db2/db2.early-warning.js';
import { sqliteEarlyWarning } from '../../providers/sqlLite/sqlite.early-warning.js';
import { duckDbEarlyWarning } from '../../providers/duckDb/duckdb.early-warning.js';

export const EARLY_WARNING_MAP: Record<string, EarlyWarningDialect> = {
  postgres: postgresEarlyWarning,
  yugabytedb: yugabyteDbEarlyWarning,
  cockroachdb: cockroachDbEarlyWarning,
  mysql: mysqlEarlyWarning,
  mariadb: mariaDbEarlyWarning,
  tidb: tiDbEarlyWarning,
  sqlserver: sqlServerEarlyWarning,
  azuresql: azureSqlEarlyWarning,
  oracle: oracleEarlyWarning,
  db2: db2EarlyWarning,
  sqlite: sqliteEarlyWarning,
  duckdb: duckDbEarlyWarning,
};

export function resolveEarlyWarning(dialect: string): EarlyWarningDialect | undefined {
  return EARLY_WARNING_MAP[(dialect || '').trim().toLowerCase()];
}
