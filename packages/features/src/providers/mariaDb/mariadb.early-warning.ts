/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * MariaDB early-warning checks: MySQL's, less what MariaDB does not record.
 */
import type { EarlyWarningDialect } from '../../modules/utilities/early-warning.types.js';
import { mysqlEarlyWarning } from '../mysql/mysql.early-warning.js';

export const mariaDbEarlyWarning: EarlyWarningDialect = {
  ...mysqlEarlyWarning,
  'recent-backup': 'MariaDB keeps no record of its backups that Fox can read. Check the tool or service that takes them.',
  'invalid-objects': 'MariaDB does not report indexes or constraints that are left unfinished.',
};
