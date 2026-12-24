/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What depends on a column, read from the catalog for Utilities > Drop Column.
 * Read-only: the queries and the reading of them are `@foxschema/features`';
 * dropping goes through `/sql/execute` like any other statement.
 */
import { ConnectionFactory, type ConnectionOptions } from '@foxschema/db';
import {
  buildColumnDropQueries,
  readColumnDropScan,
  type ColumnDropQueryResult,
  type ColumnDropScan,
  type ColumnDropTarget,
} from '@foxschema/features';

export async function scanColumnDrop(opts: {
  dialect: string;
  option: ConnectionOptions;
  target: ColumnDropTarget;
}): Promise<{ ok: true; scan: ColumnDropScan } | { ok: false; error: string }> {
  const queries = buildColumnDropQueries(opts.dialect, opts.target);
  if ('error' in queries) return { ok: false, error: queries.error };
  const results: Record<string, ColumnDropQueryResult> = {};
  // One at a time: a scan must not take several connections from a small pool.
  for (const query of queries) {
    try {
      results[query.id] = {
        rows: await ConnectionFactory.executeQuery<Record<string, unknown>>(opts.dialect, opts.option, query.sql, query.params),
      };
    } catch (error: unknown) {
      // Not fatal, and not silent: the scan lists what it could not read.
      results[query.id] = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  try {
    return { ok: true, scan: readColumnDropScan(opts.dialect, opts.target, results) };
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    const failed = Object.values(results).flatMap((r) => ('error' in r ? [r.error] : []));
    return { ok: false, error: failed.length && !reason.includes(failed[0]!) ? `${reason} ${failed[0]}` : reason };
  }
}
