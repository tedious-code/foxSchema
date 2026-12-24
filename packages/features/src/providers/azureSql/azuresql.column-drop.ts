/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column on Azure SQL: SQL Server's catalog and DDL are the same here.
 */
export { sqlServerColumnDrop as azureSqlColumnDrop } from '../sqlServer/sqlserver.column-drop.js';
