/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe, read-only SQL Server & Azure SQL EXPLAIN execution via Showplan XML.
 *
 * Uses a dedicated (non-pooled) connection so session-level SHOWPLAN_XML /
 * STATISTICS XML settings can never leak into the shared connection pool.
 */
import { ConnectionFactory, type ConnectionOptions } from '@foxschema/db';
import {
  errorMessage,
  isTransactionControl,
  isWriteStatement,
  sqlStatementCategories,
  sqlStatementCount,
} from '@foxschema/sql';
import { redactCredentials } from '../../platform/http/redact';
import type { StatementResult } from './sql-execute.service';

/** Column name SQL Server returns for XML Showplan output. */
export const SHOWPLAN_XML_COLUMN = 'Microsoft SQL Server 2005 XML Showplan';

const SQL_SERVER_EXPLAIN_DIALECTS = new Set(['sqlserver', 'azuresql']);

/** True when `dialect` uses SQL Server Showplan XML for EXPLAIN. */
export function isSqlServerExplainDialect(dialect: string): boolean {
  return SQL_SERVER_EXPLAIN_DIALECTS.has(dialect.trim().toLowerCase());
}

/**
 * Fail-closed server-side validation for EXPLAIN input.
 * Returns a plain-language refusal string if the statement is not provably a
 * single read-only query, or `null` when it is safe to explain.
 */
export function validateExplainSql(sql: string, dialect: string): string | null {
  if (typeof sql !== 'string' || !sql.trim()) {
    return 'A single read-only SQL statement is required for EXPLAIN.';
  }
  if (sqlStatementCount(sql, dialect) !== 1) {
    return 'EXPLAIN only supports a single read-only statement.';
  }
  if (isTransactionControl(sql)) {
    return 'EXPLAIN cannot run transaction control statements.';
  }
  if (isWriteStatement(sql, dialect)) {
    return 'EXPLAIN only allows read-only statements; writes and side-effect calls are refused.';
  }
  const categories = sqlStatementCategories(sql, dialect);
  if (categories.length === 0 || !categories.every((c) => c === 'read')) {
    return 'EXPLAIN only allows read-only statements.';
  }
  return null;
}

function findShowPlanInRows(rows: readonly unknown[]): string | null {
  // Prefer the standard SQL Server Showplan column first (concatenating if split across rows).
  const namedParts: string[] = [];
  for (const row of rows) {
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      const val = (row as Record<string, unknown>)[SHOWPLAN_XML_COLUMN];
      if (typeof val === 'string' && val.length > 0) namedParts.push(val);
    }
  }
  if (namedParts.length > 0) {
    const joined = namedParts.join('');
    if (joined.includes('<ShowPlanXML')) return joined;
  }

  // Fallback: scan any string cell in the recordset for `<ShowPlanXML`.
  for (const row of rows) {
    if (typeof row === 'string' && row.includes('<ShowPlanXML')) return row;
    if (Array.isArray(row)) {
      for (const cell of row) {
        if (typeof cell === 'string' && cell.includes('<ShowPlanXML')) return cell;
      }
    } else if (row && typeof row === 'object') {
      for (const val of Object.values(row as Record<string, unknown>)) {
        if (typeof val === 'string' && val.includes('<ShowPlanXML')) return val;
      }
    }
  }
  return null;
}

/**
 * Extract the `<ShowPlanXML ...>` document from either an `mssql` result object
 * (`{ recordsets, recordset }`) or a flat row array. Searches `recordsets` in
 * reverse order so `SET STATISTICS XML ON` picks the Showplan recordset and
 * discards the query's data rows.
 */
export function extractShowPlanXml(raw: unknown): string | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    return findShowPlanInRows(raw);
  }
  if (typeof raw === 'object') {
    const obj = raw as { recordsets?: unknown; recordset?: unknown };
    if (Array.isArray(obj.recordsets)) {
      for (let i = obj.recordsets.length - 1; i >= 0; i--) {
        const rs = obj.recordsets[i];
        if (Array.isArray(rs)) {
          const found = findShowPlanInRows(rs);
          if (found) return found;
        }
      }
    }
    if (Array.isArray(obj.recordset)) {
      return findShowPlanInRows(obj.recordset);
    }
  }
  return null;
}

interface MssqlDedicatedHandle {
  pool?: {
    request?: () => {
      batch: (sql: string) => Promise<{ recordsets?: unknown; recordset?: unknown }>;
    };
  };
  replaced?: boolean;
  established?: boolean;
  session?: { closed?: boolean; hasError?: boolean };
}

function hasPoolRequest(
  conn: unknown
): conn is MssqlDedicatedHandle & {
  pool: {
    request: () => {
      batch: (sql: string) => Promise<{ recordsets?: unknown; recordset?: unknown }>;
    };
  };
} {
  if (!conn || typeof conn !== 'object') return false;
  const pool = (conn as MssqlDedicatedHandle).pool;
  return Boolean(pool && typeof pool === 'object' && typeof pool.request === 'function');
}

function isSessionReplaced(conn: MssqlDedicatedHandle): boolean {
  if (conn.replaced) return true;
  if (conn.established && conn.session && (conn.session.closed === true || conn.session.hasError === true)) {
    return true;
  }
  return false;
}

/**
 * Execute an estimated (`SET SHOWPLAN_XML ON`) or actual (`SET STATISTICS XML ON`)
 * execution plan on SQL Server / Azure SQL using an isolated dedicated connection.
 */
export async function runSqlServerExplain(
  dialect: string,
  option: ConnectionOptions,
  sql: string,
  opts?: { analyze?: boolean; schema?: string }
): Promise<StatementResult> {
  const started = Date.now();
  if (!isSqlServerExplainDialect(dialect)) {
    return {
      ok: false,
      error: `SQL Server EXPLAIN is not supported for dialect "${dialect}".`,
      durationMs: Date.now() - started,
    };
  }

  const refusal = validateExplainSql(sql, dialect);
  if (refusal) {
    return {
      ok: false,
      error: refusal,
      durationMs: Date.now() - started,
    };
  }

  const schemaName = (opts?.schema ?? option.schema)?.trim() || '';
  const optionWithSchema: ConnectionOptions = schemaName
    ? { ...option, schema: schemaName }
    : option;

  const analyze = opts?.analyze === true;
  const setOn = analyze ? 'SET STATISTICS XML ON' : 'SET SHOWPLAN_XML ON';
  const setOff = analyze ? 'SET STATISTICS XML OFF' : 'SET SHOWPLAN_XML OFF';

  let connection: unknown;
  let settingEnabled = false;
  try {
    connection = await ConnectionFactory.create(dialect, optionWithSchema, { pooled: false });
    await ConnectionFactory.executeOnConnection(dialect, connection, setOn, []);
    settingEnabled = true;

    let rawResult: unknown;
    if (analyze && hasPoolRequest(connection)) {
      // SET STATISTICS XML ON returns multiple recordsets: data rows first,
      // XML Showplan second. MssqlAdapter.query() only returns the first
      // recordset, so run batch() on the dedicated pool to read recordsets.
      if (isSessionReplaced(connection)) {
        throw new Error('The dedicated SQL Server session was lost before running EXPLAIN.');
      }
      rawResult = await connection.pool.request().batch(sql);
    } else {
      rawResult = await ConnectionFactory.executeOnConnection(dialect, connection, sql, []);
    }

    const xml = extractShowPlanXml(rawResult);
    if (!xml) {
      return {
        ok: false,
        error: 'SQL Server did not return an XML execution plan.',
        durationMs: Date.now() - started,
      };
    }

    return {
      ok: true,
      columns: [SHOWPLAN_XML_COLUMN],
      rows: [[xml]],
      rowCount: 1,
      truncated: false,
      hasNext: false,
      durationMs: Date.now() - started,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: redactCredentials(errorMessage(error)),
      durationMs: Date.now() - started,
    };
  } finally {
    if (connection) {
      if (settingEnabled) {
        await ConnectionFactory.executeOnConnection(dialect, connection, setOff, []).catch(() => undefined);
      }
      await ConnectionFactory.close(dialect, connection).catch(() => undefined);
    }
  }
}
