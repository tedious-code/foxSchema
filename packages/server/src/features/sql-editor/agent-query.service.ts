/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One read, for a caller that must never write: the AI tool behind
 * `foxschema mcp`. The same two gates as a Viewer in the SQL Editor — the
 * classifier, then a session the database itself keeps read-only — with a
 * connection of its own and a time limit.
 */
import type { ConnectionOptions } from '@foxschema/db';
import { dialectFamily, isTransactionControl, sqlStatementCategories, sqlStatementCount } from '@foxschema/sql';
import { readOnlySessionSql } from './read-only-session.service';
import { clampMaxRows, isRunnableStatement, runStatements, type StatementResult } from './sql-execute.service';

export const AGENT_QUERY_SECONDS = 30;

/** Who refuses a write Fox did not recognise: the database, or nobody (Fox's own check is the only one). */
export const databaseKeepsReadOnly = (dialect: string): boolean => readOnlySessionSql(dialect) !== null;

/** Why `sql` may not run as a read, or null when it may. */
export function readRefusal(sql: unknown, dialect: string): string | null {
  if (!isRunnableStatement(sql)) return 'Send one SQL statement of at most 100,000 characters.';
  if (sqlStatementCount(sql, dialect) !== 1) return 'Send one statement at a time.';
  if (isTransactionControl(sql) || sqlStatementCategories(sql, dialect).some((category) => category !== 'read')) {
    return 'This connection is read-only here. Only statements that read, such as SELECT, can run.';
  }
  return null;
}

/** Ends the query on the database's side. SQL Server's driver already stops at 30 s; the rest have no such setting. */
function timeLimitSql(dialect: string): string | null {
  const d = dialect.toLowerCase();
  if (d === 'mariadb') return `SET SESSION max_statement_time = ${AGENT_QUERY_SECONDS}`;
  if (dialectFamily(d) === 'mysql') return `SET SESSION max_execution_time = ${AGENT_QUERY_SECONDS * 1000}`;
  if (dialectFamily(d) === 'postgres') return `SET statement_timeout = ${AGENT_QUERY_SECONDS * 1000}`;
  return null;
}

export async function runAgentQuery(
  connection: { dialect: string; option: ConnectionOptions; schema?: string },
  sql: string,
  maxRows: number,
): Promise<StatementResult> {
  const { dialect, option, schema } = connection;
  const refusal = readRefusal(sql, dialect);
  if (refusal) return { ok: false, error: refusal, durationMs: 0 };
  const limit = timeLimitSql(dialect);
  const results = await runStatements(
    dialect, option, limit ? [limit, sql] : [sql], clampMaxRows(maxRows), schema,
    0, [], undefined, false, false, undefined,
    // Its own connection: the time limit must not outlive this query in a pool.
    { readOnly: true, dedicated: true },
  );
  const result = results.at(-1)!;
  // The page wrap is Fox's, not the caller's: hand back what the database said.
  return result.ok ? result : { ...result, error: result.error.replace(/^Paging failed: (.*)\nWrapped SQL: .*$/s, '$1') };
}
