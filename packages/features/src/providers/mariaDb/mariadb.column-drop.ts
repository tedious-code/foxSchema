/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column on MariaDB: MySQL's, with MariaDB's DROP CONSTRAINT for a check.
 */
import { mysqlFamilyColumnDrop } from '../mysql/mysql.column-drop.js';

export const mariaDbColumnDrop = mysqlFamilyColumnDrop('mariadb');
