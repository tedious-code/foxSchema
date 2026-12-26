/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { SqlStatementResult } from '@/shared/api/sqlApi';
import { buildExplainSql, parseExplainResult } from './explainPlan';

function okResult(columns: string[], rows: unknown[][]): SqlStatementResult {
  return {
    ok: true,
    columns,
    rows,
    rowCount: rows.length,
    truncated: false,
    durationMs: 4,
  };
}

describe('buildExplainSql', () => {
  it('builds dialect-specific EXPLAIN queries and trims trailing semicolons', () => {
    expect(buildExplainSql('SELECT * FROM users;;  ', 'postgres')).toEqual({
      sql: 'EXPLAIN (FORMAT JSON) SELECT * FROM users',
    });
    // CockroachDB refuses FORMAT JSON, DuckDB refuses QUERY PLAN (both checked live).
    expect(buildExplainSql('SELECT 1;', 'cockroachdb')).toEqual({
      sql: 'EXPLAIN SELECT 1',
    });
    expect(buildExplainSql('SELECT 1', 'tidb')).toEqual({ sql: 'EXPLAIN SELECT 1' });
    expect(buildExplainSql('SELECT 1', 'yugabytedb')).toEqual({
      sql: 'EXPLAIN (FORMAT JSON) SELECT 1',
    });
    expect(buildExplainSql('SELECT * FROM orders;', 'mysql')).toEqual({
      sql: 'EXPLAIN FORMAT=JSON SELECT * FROM orders',
    });
    expect(buildExplainSql('SELECT 1', 'mariadb')).toEqual({
      sql: 'EXPLAIN FORMAT=JSON SELECT 1',
    });
    expect(buildExplainSql('SELECT * FROM items;', 'sqlite')).toEqual({
      sql: 'EXPLAIN QUERY PLAN SELECT * FROM items',
    });
    expect(buildExplainSql('SELECT * FROM items', 'duckdb')).toEqual({
      sql: 'EXPLAIN SELECT * FROM items',
    });
    expect(buildExplainSql('SELECT * FROM events', 'redshift')).toEqual({
      sql: 'EXPLAIN SELECT * FROM events',
    });
    expect(buildExplainSql('SELECT count() FROM logs', 'clickhouse')).toEqual({
      sql: 'EXPLAIN PLAN SELECT count() FROM logs',
    });
  });

  it('allows read-only CTE queries', () => {
    const res = buildExplainSql(
      'WITH active AS (SELECT id FROM users WHERE active = true) SELECT * FROM active;',
      'postgres'
    );
    expect(res).toEqual({
      sql: 'EXPLAIN (FORMAT JSON) WITH active AS (SELECT id FROM users WHERE active = true) SELECT * FROM active',
    });
  });

  it('returns an unsupported message for engines without 1-click EXPLAIN', () => {
    for (const dialect of ['sqlserver', 'azuresql', 'oracle', 'db2', 'redis', 'mongodb']) {
      expect(buildExplainSql('SELECT 1', dialect)).toEqual({
        error: `1-click EXPLAIN is not supported for ${dialect} yet.`,
      });
    }
  });

  it('refuses empty, whitespace, and comment-only SQL', () => {
    for (const input of ['', '   ', ';;;', '-- just a comment']) {
      expect(buildExplainSql(input, 'postgres')).toEqual({
        error: 'Explain only runs read-only SELECT queries.',
      });
    }
  });

  it('refuses write, DDL, data-modifying CTE, and transaction statements', () => {
    const writes = [
      'INSERT INTO users (name) VALUES (\'a\')',
      'UPDATE users SET active = false',
      'DELETE FROM users WHERE id = 1',
      'DROP TABLE users',
      'CREATE TABLE t (id INT)',
      'ALTER TABLE users ADD COLUMN age INT',
      'TRUNCATE TABLE users',
      'WITH d AS (DELETE FROM users RETURNING id) SELECT * FROM d',
      'BEGIN',
      'COMMIT',
    ];
    for (const sql of writes) {
      expect(buildExplainSql(sql, 'postgres')).toEqual({
        error: 'Explain only runs read-only SELECT queries.',
      });
    }
  });

  it('always refuses EXPLAIN ANALYZE variants', () => {
    const analyzeQueries = [
      'EXPLAIN ANALYZE SELECT * FROM users',
      'EXPLAIN (ANALYZE) SELECT * FROM users',
      'EXPLAIN (FORMAT JSON, ANALYZE true) SELECT * FROM users',
      '-- leading comment\nEXPLAIN ANALYZE SELECT 1',
      '/* block */ EXPLAIN ANALYSE SELECT 1',
    ];
    for (const sql of analyzeQueries) {
      const res = buildExplainSql(sql, 'postgres');
      expect('error' in res).toBe(true);
    }
  });

  it('unwraps read-only EXPLAIN prefixes without double-wrapping and still blocks writes', () => {
    expect(buildExplainSql('EXPLAIN SELECT * FROM users;', 'postgres')).toEqual({
      sql: 'EXPLAIN (FORMAT JSON) SELECT * FROM users',
    });
    expect(buildExplainSql('EXPLAIN (FORMAT JSON) SELECT * FROM users', 'postgres')).toEqual({
      sql: 'EXPLAIN (FORMAT JSON) SELECT * FROM users',
    });
    expect(buildExplainSql('EXPLAIN QUERY PLAN SELECT * FROM users', 'sqlite')).toEqual({
      sql: 'EXPLAIN QUERY PLAN SELECT * FROM users',
    });
    expect(buildExplainSql('EXPLAIN DELETE FROM users', 'postgres')).toEqual({
      error: 'Explain only runs read-only SELECT queries.',
    });
  });
});

describe('parseExplainResult', () => {
  it('parses Postgres JSON plan with nested nodes, warnings, and index scans', () => {
    const pgPlan = [
      {
        Plan: {
          'Node Type': 'Sort',
          'Startup Cost': 25.1,
          'Total Cost': 26.35,
          'Plan Rows': 500,
          'Sort Key': ['u.created_at DESC'],
          Plans: [
            {
              'Node Type': 'Hash Join',
              'Join Type': 'Inner',
              'Startup Cost': 1.2,
              'Total Cost': 20.5,
              'Plan Rows': 500,
              'Hash Cond': '(o.user_id = u.id)',
              Plans: [
                {
                  'Node Type': 'Seq Scan',
                  'Relation Name': 'orders',
                  'Startup Cost': 0,
                  'Total Cost': 12.0,
                  'Plan Rows': 1000,
                  Filter: '(total > 100)',
                },
                {
                  'Node Type': 'Index Scan',
                  'Relation Name': 'users',
                  'Index Name': 'users_pkey',
                  'Startup Cost': 0.15,
                  'Total Cost': 8.17,
                  'Plan Rows': 1,
                  'Index Cond': '(id = 42)',
                },
              ],
            },
          ],
        },
      },
    ];

    const parsed = parseExplainResult('postgres', okResult(['QUERY PLAN'], [[JSON.stringify(pgPlan)]]));

    expect(parsed.dialect).toBe('postgres');
    expect(parsed.nodes).toHaveLength(1);
    const root = parsed.nodes[0]!;
    expect(root.label).toBe('Sort');
    expect(root.warning).toBe('temp-sort');
    expect(root.cost).toBe('25.10..26.35');
    expect(root.rows).toBe(500);
    expect(root.details).toContain('Sort Key: u.created_at DESC');

    const join = root.children[0]!;
    expect(join.label).toBe('Hash Join');
    expect(join.children).toHaveLength(2);

    const seq = join.children[0]!;
    expect(seq.label).toBe('Seq Scan');
    expect(seq.relation).toBe('orders');
    expect(seq.warning).toBe('seq-scan');

    const idx = join.children[1]!;
    expect(idx.label).toBe('Index Scan');
    expect(idx.relation).toBe('users');
    expect(idx.indexName).toBe('users_pkey');
    expect(idx.isIndexScan).toBe(true);

    expect(parsed.summary).toEqual({
      totalCost: '25.10..26.35',
      estRows: 500,
      warningCount: 2,
      indexScanCount: 1,
    });
    expect(parsed.rawText).toContain('"Node Type": "Sort"');
  });

  it('handles pre-parsed Postgres JSON arrays and Index Only / Bitmap Index Scans', () => {
    const pgPlan = [
      {
        Plan: {
          'Node Type': 'Index Only Scan',
          'Relation Name': 'accounts',
          'Index Name': 'idx_accounts_email',
          'Startup Cost': 0.29,
          'Total Cost': 4.3,
          'Plan Rows': 1,
        },
      },
    ];
    const parsed = parseExplainResult('yugabytedb', okResult(['QUERY PLAN'], [[pgPlan]]));
    expect(parsed.nodes[0]!.isIndexScan).toBe(true);
    expect(parsed.summary.indexScanCount).toBe(1);
    expect(parsed.summary.warningCount).toBe(0);
  });

  it('reads the text plans of CockroachDB, TiDB and DuckDB', () => {
    const cockroach = parseExplainResult(
      'cockroachdb',
      okResult(['info'], [['• filter'], ['│ filter: a = 1'], ['└── • scan'], ['      table: t@t_pkey'], ['      spans: FULL SCAN']])
    );
    expect(cockroach.nodes.map((n) => n.label)).toContain('table: t@t_pkey');
    expect(cockroach.summary.warningCount).toBe(1);

    const tidb = parseExplainResult(
      'tidb',
      okResult(['id', 'estRows', 'task', 'access object', 'operator info'], [['TableFullScan_5', '10000.00', 'cop[tikv]', 'table:t', '']])
    );
    expect(tidb.nodes[0]!.warning).toBe('full-scan');

    const duck = parseExplainResult(
      'duckdb',
      okResult(['explain_key', 'explain_value'], [['physical_plan', '┌───────┐\n│SEQ_SCAN│\n└───────┘']])
    );
    expect(duck.rawText).toBe('┌───────┐\n│SEQ_SCAN│\n└───────┘');
  });

  it('parses MySQL/MariaDB/TiDB JSON plan with filesort, full-scan, and index access', () => {
    const mysqlPlan = {
      query_block: {
        select_id: 1,
        cost_info: { query_cost: '42.80' },
        ordering_operation: {
          using_filesort: true,
          nested_loop: [
            {
              table: {
                table_name: 'orders',
                access_type: 'ALL',
                rows_examined_per_scan: 1200,
                cost_info: { prefix_cost: '30.00' },
              },
            },
            {
              table: {
                table_name: 'users',
                access_type: 'eq_ref',
                key: 'PRIMARY',
                rows_examined_per_scan: 1,
                using_index: true,
                cost_info: { prefix_cost: '42.80' },
              },
            },
          ],
        },
      },
    };

    const parsed = parseExplainResult('mysql', okResult(['EXPLAIN'], [[JSON.stringify(mysqlPlan)]]));
    expect(parsed.dialect).toBe('mysql');
    expect(parsed.nodes).toHaveLength(1);

    const sortNode = parsed.nodes[0]!;
    expect(sortNode.warning).toBe('temp-sort');
    expect(sortNode.children).toHaveLength(2);

    const ordersNode = sortNode.children[0]!;
    expect(ordersNode.relation).toBe('orders');
    expect(ordersNode.warning).toBe('full-scan');
    expect(ordersNode.rows).toBe(1200);

    const usersNode = sortNode.children[1]!;
    expect(usersNode.relation).toBe('users');
    expect(usersNode.indexName).toBe('PRIMARY');
    expect(usersNode.isIndexScan).toBe(true);

    expect(parsed.summary).toEqual({
      totalCost: '42.80',
      warningCount: 2,
      indexScanCount: 1,
    });
  });

  it('parses SQLite EXPLAIN QUERY PLAN 4-column rows into a tree with warnings and index flags', () => {
    const parsed = parseExplainResult(
      'sqlite',
      okResult(
        ['id', 'parent', 'notused', 'detail'],
        [
          [3, 0, 0, 'SCAN users'],
          [5, 3, 0, 'SEARCH orders USING INDEX idx_orders_user (user_id=?)'],
          [12, 0, 0, 'USE TEMP B-TREE FOR ORDER BY'],
        ]
      )
    );

    expect(parsed.nodes).toHaveLength(2);
    const scan = parsed.nodes[0]!;
    expect(scan.relation).toBe('users');
    expect(scan.warning).toBe('full-scan');
    expect(scan.children).toHaveLength(1);

    const search = scan.children[0]!;
    expect(search.relation).toBe('orders');
    expect(search.indexName).toBe('idx_orders_user');
    expect(search.isIndexScan).toBe(true);

    const tempSort = parsed.nodes[1]!;
    expect(tempSort.warning).toBe('temp-sort');

    expect(parsed.summary).toEqual({
      warningCount: 2,
      indexScanCount: 1,
    });
  });

  it('parses single-column SQLite EXPLAIN QUERY PLAN output', () => {
    const parsed = parseExplainResult(
      'sqlite',
      okResult(['detail'], [['SEARCH users USING COVERING INDEX idx_users_email (email=?)']])
    );
    expect(parsed.nodes).toHaveLength(1);
    expect(parsed.nodes[0]!.isIndexScan).toBe(true);
    expect(parsed.nodes[0]!.indexName).toBe('idx_users_email');
  });

  it('falls back cleanly to text lines for DuckDB, Redshift, ClickHouse, and unparseable output', () => {
    const ch = parseExplainResult(
      'clickhouse',
      okResult(['explain'], [['Expression ((Projection + Before ORDER BY))'], ['ReadFromMergeTree (default.events)']])
    );
    expect(ch.nodes).toHaveLength(2);
    expect(ch.nodes[0]!.label).toBe('Expression ((Projection + Before ORDER BY))');
    expect(ch.rawText).toContain('ReadFromMergeTree');

    const badPg = parseExplainResult(
      'postgres',
      okResult(['QUERY PLAN'], [['Seq Scan on users  (cost=0.00..15.00 rows=500 width=32)']])
    );
    expect(badPg.nodes).toHaveLength(1);
    expect(badPg.rawText).toContain('Seq Scan on users');
  });

  it('handles failed or empty SqlStatementResult cleanly', () => {
    const failed = parseExplainResult('postgres', {
      ok: false,
      error: 'permission denied for table secrets',
      durationMs: 2,
    });
    expect(failed.nodes).toEqual([]);
    expect(failed.rawText).toBe('permission denied for table secrets');
    expect(failed.summary).toEqual({ warningCount: 0, indexScanCount: 0 });

    const empty = parseExplainResult('postgres', okResult(['QUERY PLAN'], []));
    expect(empty.nodes).toEqual([]);
    expect(empty.rawText).toBe('');
  });
});
