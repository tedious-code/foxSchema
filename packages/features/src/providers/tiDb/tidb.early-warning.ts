/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * TiDB early-warning checks: MySQL's, less what TiDB does not record.
 */
import type { EarlyWarningDialect } from '../../modules/utilities/early-warning.types.js';
import { mysqlEarlyWarning } from '../mysql/mysql.early-warning.js';

export const tiDbEarlyWarning: EarlyWarningDialect = {
  ...mysqlEarlyWarning,
  'recent-backup': 'TiDB keeps no record of its backups that Fox can read. Check the tool or service that takes them.',
  'invalid-objects': 'TiDB does not report indexes or constraints that are left unfinished.',
};
