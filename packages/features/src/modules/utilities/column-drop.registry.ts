/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which engines Drop Column covers. An engine left out answers "not yet":
 * its scan and its SQL have not been run against a real server.
 */
import type { ColumnDropDialect } from './column-drop.types.js';
import { postgresColumnDrop } from '../../providers/postgres/postgres.column-drop.js';
import { mysqlColumnDrop } from '../../providers/mysql/mysql.column-drop.js';
import { mariaDbColumnDrop } from '../../providers/mariaDb/mariadb.column-drop.js';
import { sqlServerColumnDrop } from '../../providers/sqlServer/sqlserver.column-drop.js';
import { azureSqlColumnDrop } from '../../providers/azureSql/azuresql.column-drop.js';
import { sqliteColumnDrop } from '../../providers/sqlLite/sqlite.column-drop.js';

export const COLUMN_DROP_MAP: Record<string, ColumnDropDialect> = {
  postgres: postgresColumnDrop,
  mysql: mysqlColumnDrop,
  mariadb: mariaDbColumnDrop,
  sqlserver: sqlServerColumnDrop,
  azuresql: azureSqlColumnDrop,
  sqlite: sqliteColumnDrop,
};

export function resolveColumnDrop(dialect: string): ColumnDropDialect | undefined {
  return COLUMN_DROP_MAP[(dialect || '').toLowerCase()];
}
