/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import type { SqlStatementResult } from '@/shared/api/sqlApi';

/** Whether the next page starts where this one ends. After a size limit it would skip the missing rows. */
export function hasNextPage(result: SqlStatementResult): boolean {
  return result.ok && !result.sizeLimitMb && Boolean(result.hasNext || result.truncated);
}
