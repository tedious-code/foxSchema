/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionFactory } from '@foxschema/db';
import {
  extractShowPlanXml,
  runSqlServerExplain,
  SHOWPLAN_XML_COLUMN,
  validateExplainSql,
} from './sql-explain.service';

const SAMPLE_XML =
  '<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan"><BatchSequence /></ShowPlanXML>';

const BASE_OPTION = {
  host: 'sql.internal',
  port: 1433,
  database: 'orders',
  username: 'sa',
  password: 'super-secret-password',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('validateExplainSql', () => {
  it('accepts a single SELECT or CTE query', () => {
    expect(validateExplainSql('SELECT * FROM dbo.orders', 'sqlserver')).toBeNull();
    expect(validateExplainSql('WITH cte AS (SELECT 1 AS a) SELECT * FROM cte', 'sqlserver')).toBeNull();
  });

  it('refuses writes, DDL, EXEC, multi-statements, transaction control, and empty SQL', () => {
    const refused = [
      '',
      '   -- just a comment',
      'DELETE FROM dbo.orders',
      'INSERT INTO dbo.orders VALUES (1)',
      'UPDATE dbo.orders SET total = 0',
      'DROP TABLE dbo.orders',
      'EXEC sp_help',
      'GRANT SELECT ON dbo.orders TO public',
      'BEGIN TRAN',
      'COMMIT',
      'ROLLBACK',
      'SELECT 1; SELECT 2',
      'SELECT 1; DROP TABLE dbo.orders',
      'SET SHOWPLAN_XML OFF; DROP TABLE dbo.orders',
    ];
    for (const sql of refused) {
      expect(validateExplainSql(sql, 'sqlserver'), `expected refusal for: ${sql}`).not.toBeNull();
    }
  });
});

describe('extractShowPlanXml', () => {
  it('extracts XML from the second recordset and discards data rows', () => {
    const raw = {
      recordset: [{ id: 1, name: 'Alice' }],
      recordsets: [
        [{ id: 1, name: 'Alice' }],
        [{ [SHOWPLAN_XML_COLUMN]: SAMPLE_XML }],
      ],
    };
    expect(extractShowPlanXml(raw)).toBe(SAMPLE_XML);
  });

  it('concatenates Showplan XML split across multiple rows', () => {
    const part1 = '<ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">';
    const part2 = '<BatchSequence /></ShowPlanXML>';
    const raw = [{ [SHOWPLAN_XML_COLUMN]: part1 }, { [SHOWPLAN_XML_COLUMN]: part2 }];
    expect(extractShowPlanXml(raw)).toBe(part1 + part2);
  });

  it('returns null when no Showplan XML is present', () => {
    expect(extractShowPlanXml([{ id: 1 }])).toBeNull();
    expect(extractShowPlanXml({ recordsets: [[{ id: 1 }]] })).toBeNull();
  });
});

describe('runSqlServerExplain', () => {
  it('refuses non-read-only SQL before acquiring any connection', async () => {
    const createSpy = vi.spyOn(ConnectionFactory, 'create');
    const result = await runSqlServerExplain('sqlserver', BASE_OPTION, 'DELETE FROM dbo.orders');
    expect(result.ok).toBe(false);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('refuses unsupported dialects before acquiring any connection', async () => {
    const createSpy = vi.spyOn(ConnectionFactory, 'create');
    const result = await runSqlServerExplain('postgres', BASE_OPTION, 'SELECT 1');
    expect(result.ok).toBe(false);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('runs SET SHOWPLAN_XML ON on a dedicated connection, extracts XML, resets OFF, and closes', async () => {
    const fakeConn = { _type: 'pool', dedicated: true };
    const createSpy = vi.spyOn(ConnectionFactory, 'create').mockResolvedValue(fakeConn);
    const execSpy = vi
      .spyOn(ConnectionFactory, 'executeOnConnection')
      .mockResolvedValueOnce([]) // SET SHOWPLAN_XML ON
      .mockResolvedValueOnce([{ [SHOWPLAN_XML_COLUMN]: SAMPLE_XML }]) // SELECT
      .mockResolvedValueOnce([]); // SET SHOWPLAN_XML OFF
    const closeSpy = vi.spyOn(ConnectionFactory, 'close').mockResolvedValue(undefined);

    const result = await runSqlServerExplain('sqlserver', BASE_OPTION, 'SELECT * FROM dbo.orders', {
      schema: 'dbo',
    });

    expect(createSpy).toHaveBeenCalledWith(
      'sqlserver',
      expect.objectContaining({ schema: 'dbo' }),
      { pooled: false }
    );
    expect(execSpy).toHaveBeenNthCalledWith(1, 'sqlserver', fakeConn, 'SET SHOWPLAN_XML ON', []);
    expect(execSpy).toHaveBeenNthCalledWith(2, 'sqlserver', fakeConn, 'SELECT * FROM dbo.orders', []);
    expect(execSpy).toHaveBeenNthCalledWith(3, 'sqlserver', fakeConn, 'SET SHOWPLAN_XML OFF', []);
    expect(closeSpy).toHaveBeenCalledWith('sqlserver', fakeConn);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.columns).toEqual([SHOWPLAN_XML_COLUMN]);
      expect(result.rows).toEqual([[SAMPLE_XML]]);
      expect(result.rowCount).toBe(1);
      expect(result.truncated).toBe(false);
    }
  });

  it('runs SET STATISTICS XML ON with analyze=true and extracts the 2nd recordset on azuresql', async () => {
    const batchSpy = vi.fn().mockResolvedValue({
      recordset: [{ id: 42 }],
      recordsets: [
        [{ id: 42 }],
        [{ [SHOWPLAN_XML_COLUMN]: SAMPLE_XML }],
      ],
    });
    const fakeConn = {
      _type: 'pool',
      dedicated: true,
      established: true,
      pool: { request: () => ({ batch: batchSpy }) },
    };
    const createSpy = vi.spyOn(ConnectionFactory, 'create').mockResolvedValue(fakeConn);
    const execSpy = vi
      .spyOn(ConnectionFactory, 'executeOnConnection')
      .mockResolvedValueOnce([]) // SET STATISTICS XML ON
      .mockResolvedValueOnce([]); // SET STATISTICS XML OFF
    const closeSpy = vi.spyOn(ConnectionFactory, 'close').mockResolvedValue(undefined);

    const result = await runSqlServerExplain('azuresql', BASE_OPTION, 'SELECT id FROM dbo.orders', {
      analyze: true,
    });

    expect(createSpy).toHaveBeenCalledWith('azuresql', BASE_OPTION, { pooled: false });
    expect(execSpy).toHaveBeenNthCalledWith(1, 'azuresql', fakeConn, 'SET STATISTICS XML ON', []);
    expect(batchSpy).toHaveBeenCalledWith('SELECT id FROM dbo.orders');
    expect(execSpy).toHaveBeenNthCalledWith(2, 'azuresql', fakeConn, 'SET STATISTICS XML OFF', []);
    expect(closeSpy).toHaveBeenCalledWith('azuresql', fakeConn);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.columns).toEqual([SHOWPLAN_XML_COLUMN]);
      expect(result.rows).toEqual([[SAMPLE_XML]]);
      expect(result.rowCount).toBe(1);
    }
  });

  it('redacts credentials, resets OFF, and closes the dedicated connection when execution fails', async () => {
    const fakeConn = { _type: 'pool', dedicated: true };
    vi.spyOn(ConnectionFactory, 'create').mockResolvedValue(fakeConn);
    const execSpy = vi
      .spyOn(ConnectionFactory, 'executeOnConnection')
      .mockResolvedValueOnce([]) // SET SHOWPLAN_XML ON
      .mockRejectedValueOnce(new Error('Login failed for sqlserver://sa:super-secret-password@sql.internal:1433/orders'))
      .mockRejectedValueOnce(new Error('already closed')); // SET SHOWPLAN_XML OFF fails too
    const closeSpy = vi.spyOn(ConnectionFactory, 'close').mockResolvedValue(undefined);

    const result = await runSqlServerExplain('sqlserver', BASE_OPTION, 'SELECT * FROM missing_table');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).not.toContain('super-secret-password');
    }
    expect(execSpy).toHaveBeenNthCalledWith(3, 'sqlserver', fakeConn, 'SET SHOWPLAN_XML OFF', []);
    expect(closeSpy).toHaveBeenCalledWith('sqlserver', fakeConn);
  });
});
