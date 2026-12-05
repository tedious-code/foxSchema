/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Slow Query / Top-SQL Profiler API client (POST /api/schema/top-sql).
 */
import { api } from '@/shared/api/client';
import type { ConnectionRef } from '@/shared/api/schemaApi';

export type TopSqlSortBy = 'totalTime' | 'meanTime' | 'calls' | 'rows';

export interface TopSqlRow {
  id: string;
  query: string;
  calls: number;
  totalTimeMs: number;
  meanTimeMs: number;
  rows: number | null;
  sharedBlksRead: number | null;
  tempBlksWritten: number | null;
}

export interface TopSqlResponse {
  dialect: string;
  supported: boolean;
  available: boolean;
  hint?: string;
  sortBy: TopSqlSortBy;
  limit: number;
  rows: TopSqlRow[];
}

export async function fetchTopSql(
  ref: ConnectionRef,
  opts?: { sortBy?: TopSqlSortBy; limit?: number; signal?: AbortSignal },
): Promise<TopSqlResponse> {
  return api.post<TopSqlResponse>(
    '/schema/top-sql',
    {
      ...ref,
      sortBy: opts?.sortBy ?? 'totalTime',
      limit: opts?.limit ?? 50,
    },
    {
      signal: opts?.signal,
      noStore: true,
    },
  );
}
