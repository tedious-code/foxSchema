/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * CockroachDB DBA probes. Postgres-wire, but pg_stat_activity is always empty
 * here, so the Sessions tab listed nobody, the pool counted zero connections
 * and the Health Scorecard passed "idle in transaction" on no data. Sessions
 * live in crdb_internal.cluster_sessions (readable without
 * allow_unsafe_internals, verified on v26.4). Sizes and system keep the
 * Postgres shape; there is no pg_postmaster_start_time() for uptime.
 */
import { makePostgresDbaUtilities } from '../postgres/postgres.dba-utilities.js';
import type {
  DbaUtilityDialect,
  DbaUtilityKind,
  DbaUtilitySupport,
} from '../../modules/utilities/dba-utilities.types.js';

const HINTS: Record<DbaUtilityKind, string> = {
  system: 'CockroachDB: version and database size; uptime and host CPU/RAM are not readable from SQL here.',
  pool: 'CockroachDB: open sessions in crdb_internal.cluster_sessions (max_connections -1 = unlimited).',
  sessions: 'CockroachDB: crdb_internal.cluster_sessions (all nodes).',
  sizes: 'CockroachDB: estimated relation sizes.',
};

/** Open sessions only: a closed session stays in the table with a session_end. */
const OPEN = `session_end IS NULL`;

export const COCKROACH_POOL_SQL = `
SELECT
  (SELECT CASE WHEN setting::INT8 > 0 THEN setting::INT8 END FROM pg_settings WHERE name = 'max_connections') AS max_connections,
  (SELECT count(*)::INT8 FROM crdb_internal.cluster_sessions WHERE ${OPEN}) AS current_connections,
  (SELECT count(*)::INT8 FROM crdb_internal.cluster_sessions WHERE ${OPEN} AND status = 'ACTIVE') AS active_connections,
  NULL::INT8 AS wait_count
`.trim();

/**
 * A session is idle in a transaction when it runs nothing (status IDLE) but
 * holds a KV transaction; a plain idle session has kv_txn NULL (both checked live).
 */
export const COCKROACH_SESSIONS_SQL = `
SELECT
  session_id,
  user_name,
  client_address AS client_host,
  NULL AS database_name,
  CASE
    WHEN status = 'ACTIVE' THEN 'active'
    WHEN kv_txn IS NOT NULL THEN 'idle in transaction'
    ELSE 'idle'
  END AS state,
  NULL AS wait_event,
  LEFT(COALESCE(NULLIF(active_queries, ''), last_active_query), 500) AS query_text,
  session_start::STRING AS connected_at,
  application_name
FROM crdb_internal.cluster_sessions
WHERE ${OPEN}
ORDER BY session_start DESC
LIMIT 500
`.trim();

const base = makePostgresDbaUtilities({
  id: 'cockroachdb',
  mode: 'estimated',
  hasPostmasterStartTime: false,
});

export const cockroachDbDbaUtilities: DbaUtilityDialect = {
  id: 'cockroachdb',
  support(kind): DbaUtilitySupport {
    return { ...base.support(kind), hint: HINTS[kind] };
  },
  build(kind, opts) {
    if (kind === 'pool') return { mode: opts.mode, params: [], sql: COCKROACH_POOL_SQL };
    if (kind === 'sessions') return { mode: opts.mode, params: [], sql: COCKROACH_SESSIONS_SQL };
    return base.build(kind, opts);
  },
};
