/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * YugabyteDB early-warning checks: PostgreSQL's, less what YugabyteDB does not have.
 */
import type { EarlyWarningDialect } from '../../modules/utilities/early-warning.types.js';
import { postgresCompatibleEarlyWarning } from '../postgres/postgres.early-warning.js';

export const yugabyteDbEarlyWarning: EarlyWarningDialect = postgresCompatibleEarlyWarning;
