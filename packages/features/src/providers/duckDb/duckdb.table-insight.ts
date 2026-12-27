/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * DuckDB: catalog row estimate from duckdb_tables(). DuckDB does not have
 * sqlite_stat1 and does not expose per-column n_distinct without scanning.
 */
import type {
  TableInsightDialect,
  TableInsightQuery,
  TableInsightSupport,
  TableInsightTarget,
} from '../../modules/utilities/table-insight.types.js';

const SUPPORT: TableInsightSupport = {
  mode: 'catalog',
  query: true,
  hint: 'DuckDB: duckdb_tables() estimated row count (DuckDB does not expose per-column catalog stats).',
};

const SQL = `
SELECT
  NULL AS column_name,
  NULL AS n_distinct,
  NULL AS null_frac,
  estimated_size AS estimated_rows,
  NULL AS size_bytes
FROM duckdb_tables()
WHERE schema_name = ?
  AND table_name = ?
`.trim();

export const duckDbTableInsight: TableInsightDialect = {
  id: 'duckdb',
  support: SUPPORT,
  probe(target: TableInsightTarget): TableInsightQuery {
    return {
      mode: 'catalog',
      sql: SQL,
      params: [target.schema || 'main', target.table],
    };
  },
};
