/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Azure SQL early-warning checks: SQL Server's, less the backup history.
 */
import type { EarlyWarningDialect } from '../../modules/utilities/early-warning.types.js';
import { sqlServerEarlyWarning } from '../sqlServer/sqlserver.early-warning.js';

export const azureSqlEarlyWarning: EarlyWarningDialect = {
  ...sqlServerEarlyWarning,
  'recent-backup': 'Azure takes the backups itself. Check their retention in the Azure portal.',
};
