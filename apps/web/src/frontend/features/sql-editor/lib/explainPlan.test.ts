/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { SqlStatementResult } from '@/shared/api/sqlApi';
import {
  buildExplainSql,
  findSqlHighlightRanges,
  inferSuggestedIndexes,
  parseExplainResult,
  supportsExplainAnalyze,
  usesServerExplainEndpoint,
  type ExplainHotspot,
} from './explainPlan';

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

describe('supportsExplainAnalyze & usesServerExplainEndpoint', () => {
  it('returns true only for dialects with EXPLAIN ANALYZE / actual-plan support', () => {
    for (const d of [
      'postgres',
      'yugabytedb',
      'mysql',
      'duckdb',
      'sqlserver',
      'azuresql',
    ]) {
      expect(supportsExplainAnalyze(d)).toBe(true);
    }
    for (const d of [
      'sqlite',
      // MariaDB has ANALYZE <stmt> instead; CockroachDB takes no FORMAT JSON. Both checked live.
      'mariadb',
      'cockroachdb',
      'tidb',
      'redshift',
      'clickhouse',
      'oracle',
      'db2',
      'redis',
      'mongodb',
      '',
    ]) {
      expect(supportsExplainAnalyze(d)).toBe(false);
    }
  });

  it('usesServerExplainEndpoint returns true only for SQL Server & Azure SQL', () => {
    expect(usesServerExplainEndpoint('sqlserver')).toBe(true);
    expect(usesServerExplainEndpoint('azuresql')).toBe(true);
    expect(usesServerExplainEndpoint('SQLSERVER')).toBe(true);
    for (const d of ['postgres', 'mysql', 'sqlite', 'duckdb', 'oracle', '']) {
      expect(usesServerExplainEndpoint(d)).toBe(false);
    }
  });
});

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

  it('builds opt-in read-only EXPLAIN ANALYZE queries for supported dialects', () => {
    expect(buildExplainSql('SELECT * FROM users;', 'postgres', { analyze: true })).toEqual({
      sql: 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM users',
    });
    expect(buildExplainSql('SELECT 1', 'yugabytedb', { analyze: true })).toEqual({
      sql: 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1',
    });
    expect(buildExplainSql('SELECT * FROM orders;', 'mysql', { analyze: true })).toEqual({
      sql: 'EXPLAIN ANALYZE SELECT * FROM orders',
    });
    expect(buildExplainSql('SELECT * FROM items', 'duckdb', { analyze: true })).toEqual({
      sql: 'EXPLAIN ANALYZE SELECT * FROM items',
    });
  });

  it('returns a clear error when EXPLAIN ANALYZE is requested on unsupported dialects', () => {
    for (const dialect of ['sqlite', 'mariadb', 'cockroachdb', 'tidb', 'redshift', 'clickhouse']) {
      expect(buildExplainSql('SELECT 1', dialect, { analyze: true })).toEqual({
        error: `Actual execution timing (EXPLAIN ANALYZE) is not supported for ${dialect}.`,
      });
    }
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

  it('returns clean validated SQL for SQL Server & Azure SQL (both estimated and analyze)', () => {
    expect(buildExplainSql('SELECT * FROM dbo.orders;', 'sqlserver')).toEqual({
      sql: 'SELECT * FROM dbo.orders',
    });
    expect(buildExplainSql('SELECT * FROM dbo.orders;', 'azuresql', { analyze: true })).toEqual({
      sql: 'SELECT * FROM dbo.orders',
    });
    expect(buildExplainSql('DELETE FROM dbo.orders', 'sqlserver')).toEqual({
      error: 'Explain only runs read-only SELECT queries.',
    });
    expect(buildExplainSql('UPDATE dbo.orders SET status = 1', 'azuresql', { analyze: true })).toEqual({
      error: 'Explain only runs read-only SELECT queries.',
    });
  });

  it('returns an unsupported message for engines without 1-click EXPLAIN', () => {
    for (const dialect of ['oracle', 'db2', 'redis', 'mongodb']) {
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

  it('refuses write, DDL, data-modifying CTE, and transaction statements (including with analyze: true)', () => {
    const writes = [
      "INSERT INTO users (name) VALUES ('a')",
      'UPDATE users SET active = false',
      'DELETE FROM users WHERE id = 1',
      'DELETE FROM t',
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
      expect(buildExplainSql(sql, 'postgres', { analyze: true })).toEqual({
        error: 'Explain only runs read-only SELECT queries.',
      });
    }
  });

  it('always refuses raw EXPLAIN ANALYZE variants pasted in user SQL', () => {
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
  it('parses Postgres JSON plan with nested nodes, warnings, cost heat, and index scans', () => {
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
    expect(root.category).toBe('sort');
    expect(root.warning).toBe('temp-sort');
    expect(root.cost).toBe('25.10..26.35');
    // Exclusive self-cost: Sort (26.35) minus Hash Join (20.50) = 5.85 / 26.35 = 22.2%
    expect(root.costPct).toBe(22.2);
    expect(root.rows).toBe(500);
    expect(root.details).toContain('Sort Key: u.created_at DESC');

    const join = root.children[0]!;
    expect(join.label).toBe('Hash Join');
    expect(join.category).toBe('join');
    expect(join.warning).toBe('costly-join');
    expect(join.heat).toBe('hot');
    expect(join.children).toHaveLength(2);

    const seq = join.children[0]!;
    expect(seq.label).toBe('Seq Scan');
    expect(seq.category).toBe('scan');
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
      warningCount: 3,
      indexScanCount: 1,
      joinCount: 1,
      subqueryCount: 0,
    });
    expect(parsed.hotspots.length).toBeGreaterThan(0);
    expect(parsed.hotspots.length).toBeLessThanOrEqual(5);
    expect(parsed.rawText).toContain('"Node Type": "Sort"');
  });

  it('parses Postgres EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) with Nested Loop, Correlated SubPlan, row mismatch, hotspots & SQL highlights', () => {
    const sql =
      'SELECT u.id, (SELECT count(*) FROM audit_logs a WHERE a.user_id = u.id) AS cnt ' +
      'FROM users u INNER JOIN orders o ON o.user_id = u.id WHERE u.active = true';

    const pgAnalyzePlan = [
      {
        Plan: {
          'Node Type': 'Nested Loop',
          'Join Type': 'Inner',
          'Startup Cost': 0.5,
          'Total Cost': 420.0,
          'Plan Rows': 50,
          'Actual Startup Time': 1.2,
          'Actual Total Time': 180.0,
          'Actual Rows': 1200,
          'Actual Loops': 1,
          'Shared Hit Blocks': 410,
          'Shared Read Blocks': 25,
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Relation Name': 'users',
              'Startup Cost': 0.0,
              'Total Cost': 120.0,
              'Plan Rows': 10,
              'Actual Startup Time': 0.1,
              'Actual Total Time': 45.0,
              'Actual Rows': 500,
              'Actual Loops': 1,
              Filter: '(active = true)',
            },
            {
              'Node Type': 'Index Scan',
              'Relation Name': 'orders',
              'Index Name': 'idx_orders_user_id',
              'Startup Cost': 0.25,
              'Total Cost': 80.0,
              'Plan Rows': 2,
              'Actual Startup Time': 0.05,
              'Actual Total Time': 0.12,
              'Actual Rows': 2,
              'Actual Loops': 500,
            },
            {
              'Node Type': 'Aggregate',
              'Parent Relationship': 'SubPlan',
              'Subplan Name': 'SubPlan 1',
              'Startup Cost': 0.1,
              'Total Cost': 150.0,
              'Plan Rows': 1,
              'Actual Startup Time': 0.2,
              'Actual Total Time': 0.22,
              'Actual Rows': 1,
              'Actual Loops': 500,
              Plans: [
                {
                  'Node Type': 'Seq Scan',
                  'Relation Name': 'audit_logs',
                  'Startup Cost': 0.0,
                  'Total Cost': 140.0,
                  'Plan Rows': 200,
                  'Actual Startup Time': 0.1,
                  'Actual Total Time': 0.2,
                  'Actual Rows': 25,
                  'Actual Loops': 500,
                  Filter: '(user_id = u.id)',
                },
              ],
            },
          ],
        },
        'Planning Time': 0.45,
        'Execution Time': 200.0,
      },
    ];

    const parsed = parseExplainResult(
      'postgres',
      okResult(['QUERY PLAN'], [[JSON.stringify(pgAnalyzePlan)]])
    );

    expect(parsed.analyzed).toBe(true);
    expect(parsed.summary.actualTotalMs).toBe(200);
    expect(parsed.summary.joinCount).toBe(1);
    expect(parsed.summary.subqueryCount).toBe(1);

    const root = parsed.nodes[0]!;
    expect(root.category).toBe('join');
    expect(root.warning).toBe('costly-join');
    expect(root.heat).toBe('hot');
    expect(root.costPct).toBe(16.7);
    expect(root.actualMs).toBe(180);
    // Exclusive self-time: children (45 + 60 + 110) exceed parent cumulative 180 -> 0% self time
    expect(root.timePct).toBe(0);
    expect(root.rowEstimateMismatch).toBe(true); // 50 est vs 1200 actual (>=10x & >=100 diff)
    expect(root.tuningTip).toContain('Nested Loop');
    expect(root.details).toContain('Buffers: hit=410 read=25');

    const seqUsers = root.children[0]!;
    expect(seqUsers.warning).toBe('seq-scan');
    expect(seqUsers.rowEstimateMismatch).toBe(true); // 10 est vs 500 actual
    expect(seqUsers.timePct).toBe(22.5);

    const subPlan = root.children[2]!;
    expect(subPlan.category).toBe('subquery');
    expect(subPlan.warning).toBe('correlated-subquery');
    expect(subPlan.heat).toBe('hot');
    expect(subPlan.actualLoops).toBe(500);
    expect(subPlan.actualMs).toBe(110); // 0.22 * 500
    // Exclusive self-time: 110ms minus child Seq Scan (0.2 * 500 = 100ms) = 10ms / 200ms = 5%
    expect(subPlan.timePct).toBe(5);

    // Hotspots ranked hottest + highest timePct first, capped at 5
    expect(parsed.hotspots.length).toBeGreaterThanOrEqual(3);
    expect(parsed.hotspots.length).toBeLessThanOrEqual(5);
    expect(parsed.hotspots[0]!.heat).toBe('hot');
    expect(parsed.hotspots.some((h) => h.category === 'join')).toBe(true);
    expect(parsed.hotspots.some((h) => h.category === 'subquery')).toBe(true);

    // Verify SQL highlight spans cover both the correlated subquery `(SELECT ...)` and `INNER JOIN orders`
    const spans = findSqlHighlightRanges(sql, parsed.hotspots);
    const highlightedTexts = spans.map((s) => sql.slice(s.start, s.end));
    expect(highlightedTexts.some((t) => t.startsWith('(SELECT count(*)') && t.endsWith(')'))).toBe(
      true
    );
    expect(highlightedTexts.some((t) => t === 'INNER JOIN orders')).toBe(true);

    // Ensure spans are sorted and non-overlapping
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i]!.start).toBeGreaterThanOrEqual(spans[i - 1]!.end);
    }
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
    expect(parsed.summary.joinCount).toBe(0);
    expect(parsed.summary.subqueryCount).toBe(0);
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

  it('parses MySQL/MariaDB/TiDB JSON plan with filesort, nested_loop join, full-scan, and dependent subquery', () => {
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
                attached_subqueries: [
                  {
                    dependent: true,
                    query_block: {
                      select_id: 2,
                      table: {
                        table_name: 'payments',
                        access_type: 'ref',
                        key: 'idx_pay_order',
                        rows_examined_per_scan: 3,
                      },
                    },
                  },
                ],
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
    expect(sortNode.children).toHaveLength(1);

    const joinNode = sortNode.children[0]!;
    expect(joinNode.category).toBe('join');
    expect(joinNode.label).toBe('Nested Loop');
    expect(joinNode.warning).toBe('costly-join');
    expect(joinNode.heat).toBe('hot');
    expect(joinNode.children).toHaveLength(2);

    const ordersNode = joinNode.children[0]!;
    expect(ordersNode.relation).toBe('orders');
    expect(ordersNode.warning).toBe('full-scan');
    expect(ordersNode.rows).toBe(1200);
    expect(ordersNode.children).toHaveLength(1);
    expect(ordersNode.children[0]!.category).toBe('subquery');
    expect(ordersNode.children[0]!.warning).toBe('correlated-subquery');
    expect(ordersNode.children[0]!.heat).toBe('hot');

    const usersNode = joinNode.children[1]!;
    expect(usersNode.relation).toBe('users');
    expect(usersNode.indexName).toBe('PRIMARY');
    expect(usersNode.isIndexScan).toBe(true);

    expect(parsed.summary).toEqual({
      totalCost: '42.80',
      warningCount: 4,
      indexScanCount: 2,
      joinCount: 1,
      subqueryCount: 1,
    });
  });

  it('parses MySQL EXPLAIN ANALYZE tree text into a structured plan with actualMs, timePct, and loops', () => {
    const treeOutput = [
      '-> Nested loop inner join  (cost=12.5 rows=40) (actual time=0.2..60.0 rows=38 loops=1)',
      '    -> Filter: (o.total > 100)  (cost=4.2 rows=40) (actual time=0.05..12.0 rows=38 loops=1)',
      '        -> Table scan on orders  (cost=4.2 rows=100) (actual time=0.03..9.0 rows=100 loops=1)',
      '    -> Single-row index lookup on users using PRIMARY (id=o.user_id)  (cost=0.25 rows=1) (actual time=0.04..0.5 rows=1 loops=38)',
    ].join('\n');

    const parsed = parseExplainResult('mysql', okResult(['EXPLAIN'], [[treeOutput]]));

    expect(parsed.analyzed).toBe(true);
    expect(parsed.nodes).toHaveLength(1);
    expect(parsed.summary.actualTotalMs).toBe(60);
    expect(parsed.summary.joinCount).toBe(1);
    expect(parsed.summary.indexScanCount).toBe(1);

    const root = parsed.nodes[0]!;
    expect(root.category).toBe('join');
    expect(root.warning).toBe('costly-join');
    expect(root.heat).toBe('hot');
    expect(root.actualMs).toBe(60);
    // Exclusive self-time: 60ms minus children (12ms + 19ms = 31ms) = 29ms / 60ms = 48.3%
    expect(root.timePct).toBe(48.3);
    expect(root.actualRows).toBe(38);
    expect(root.actualLoops).toBe(1);
    expect(root.children).toHaveLength(2);

    const filterNode = root.children[0]!;
    expect(filterNode.actualMs).toBe(12);
    // Exclusive self-time: 12ms minus child Table scan (9ms) = 3ms / 60ms = 5%
    expect(filterNode.timePct).toBe(5);
    expect(filterNode.children).toHaveLength(1);

    const scanNode = filterNode.children[0]!;
    expect(scanNode.relation).toBe('orders');
    expect(scanNode.warning).toBe('full-scan');
    expect(scanNode.actualMs).toBe(9);
    expect(scanNode.timePct).toBe(15);

    const lookupNode = root.children[1]!;
    expect(lookupNode.relation).toBe('users');
    expect(lookupNode.indexName).toBe('PRIMARY');
    expect(lookupNode.isIndexScan).toBe(true);
    expect(lookupNode.actualLoops).toBe(38);
    expect(lookupNode.actualMs).toBe(19); // 0.5 * 38
    expect(lookupNode.timePct).toBe(31.7);
  });

  it('parses SQLite EXPLAIN QUERY PLAN 4-column rows with joins and warnings', () => {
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
    expect(search.category).toBe('join');

    const tempSort = parsed.nodes[1]!;
    expect(tempSort.warning).toBe('temp-sort');

    expect(parsed.summary).toEqual({
      warningCount: 2,
      indexScanCount: 1,
      joinCount: 1,
      subqueryCount: 0,
    });
  });

  it('parses SQLite CORRELATED SCALAR SUBQUERY and unindexed SCAN join with SQL highlight spans', () => {
    const sql =
      'SELECT u.name, (SELECT max(total) FROM invoices i WHERE i.user_id = u.id) ' +
      'FROM users u JOIN orders o ON o.user_id = u.id';

    const parsed = parseExplainResult(
      'sqlite',
      okResult(
        ['id', 'parent', 'notused', 'detail'],
        [
          [2, 0, 0, 'SCAN users'],
          [4, 0, 0, 'SCAN orders'],
          [8, 0, 0, 'CORRELATED SCALAR SUBQUERY 1'],
          [11, 8, 0, 'SEARCH invoices USING INDEX idx_inv_user (user_id=?)'],
        ]
      )
    );

    expect(parsed.summary.joinCount).toBe(1);
    expect(parsed.summary.subqueryCount).toBe(1);

    const ordersJoin = parsed.nodes[1]!;
    expect(ordersJoin.category).toBe('join');
    expect(ordersJoin.warning).toBe('costly-join');
    expect(ordersJoin.heat).toBe('hot');

    const subNode = parsed.nodes[2]!;
    expect(subNode.category).toBe('subquery');
    expect(subNode.warning).toBe('correlated-subquery');
    expect(subNode.heat).toBe('hot');

    const spans = findSqlHighlightRanges(sql, parsed.hotspots);
    const texts = spans.map((s) => sql.slice(s.start, s.end));
    expect(texts.some((t) => t === '(SELECT max(total) FROM invoices i WHERE i.user_id = u.id)')).toBe(
      true
    );
    expect(texts.some((t) => t === 'JOIN orders')).toBe(true);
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
    expect(failed.hotspots).toEqual([]);
    expect(failed.rawText).toBe('permission denied for table secrets');
    expect(failed.summary).toEqual({
      warningCount: 0,
      indexScanCount: 0,
      joinCount: 0,
      subqueryCount: 0,
    });

    const empty = parseExplainResult('postgres', okResult(['QUERY PLAN'], []));
    expect(empty.nodes).toEqual([]);
    expect(empty.hotspots).toEqual([]);
    expect(empty.rawText).toBe('');
  });
});

describe('findSqlHighlightRanges', () => {
  it('ignores string literals and comments, prefers hot over warm on overlap, and balances nested parens', () => {
    const sql =
      "-- JOIN orders comment\nSELECT '(SELECT 1)' AS lit, (SELECT id FROM (SELECT id FROM orders) sub) FROM users JOIN orders ON orders.user_id = users.id";

    const hotspots: ExplainHotspot[] = [
      {
        nodeId: 'n1',
        title: 'Correlated Subquery',
        category: 'subquery',
        heat: 'hot',
        metricLabel: '60% time',
        reason: 'Correlated subquery',
        tuningTip: 'Rewrite as JOIN',
        sqlNeedle: '(SELECT',
      },
      {
        nodeId: 'n2',
        title: 'Nested Loop (orders)',
        category: 'join',
        heat: 'hot',
        metricLabel: '80% cost',
        reason: 'Costly join',
        tuningTip: 'Index join key',
        relation: 'orders',
        sqlNeedle: 'JOIN orders',
      },
      {
        nodeId: 'n3',
        title: 'Seq Scan (orders)',
        category: 'scan',
        heat: 'warm',
        metricLabel: '30% cost',
        reason: 'Seq scan',
        tuningTip: 'Add index',
        relation: 'orders',
        sqlNeedle: 'orders',
      },
    ];

    const spans = findSqlHighlightRanges(sql, hotspots);
    const texts = spans.map((s) => ({ text: sql.slice(s.start, s.end), heat: s.heat }));

    expect(texts).toEqual([
      { text: '(SELECT id FROM (SELECT id FROM orders) sub)', heat: 'hot' },
      { text: 'JOIN orders', heat: 'hot' },
    ]);
  });

  it('returns an empty array when sql or hotspots are empty', () => {
    expect(findSqlHighlightRanges('', [])).toEqual([]);
    expect(findSqlHighlightRanges('SELECT 1', [])).toEqual([]);
  });
});

describe('SQL Server & Azure SQL XML Showplan parsing', () => {
  const sampleShowPlanXml = `
    <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">
      <BatchSequence>
        <Batch>
          <Statements>
            <StmtSimple StatementText="SELECT c.name, o.total FROM dbo.customers c INNER JOIN dbo.orders o ON o.customer_id = c.id WHERE o.status = 'open' ORDER BY o.created_at DESC">
              <QueryPlan>
                <MissingIndexes>
                  <MissingIndexGroup Impact="84.65">
                    <MissingIndex Database="[ShopDB]" Schema="[dbo]" Table="[orders]">
                      <ColumnGroup Usage="EQUALITY">
                        <Column Name="[customer_id]" ColumnId="2" />
                        <Column Name="[status]" ColumnId="3" />
                      </ColumnGroup>
                      <ColumnGroup Usage="INEQUALITY">
                        <Column Name="[created_at]" ColumnId="5" />
                      </ColumnGroup>
                      <ColumnGroup Usage="INCLUDE">
                        <Column Name="[total]" ColumnId="4" />
                      </ColumnGroup>
                    </MissingIndex>
                  </MissingIndexGroup>
                </MissingIndexes>
                <RelOp NodeId="0" PhysicalOp="Sort" LogicalOp="Sort" EstimateRows="250" EstimatedTotalSubtreeCost="14.50" EstimatedCPU="0.12" EstimatedIO="0.05">
                  <RunTimeInformation>
                    <RunTimeCountersPerThread Thread="0" ActualRows="240" ActualElapsedms="55" ActualExecutions="1" />
                  </RunTimeInformation>
                  <Sort>
                    <RelOp NodeId="1" PhysicalOp="Nested Loops" LogicalOp="Inner Join" EstimateRows="250" EstimatedTotalSubtreeCost="12.00" EstimatedCPU="0.08" EstimatedIO="0.00">
                      <RunTimeInformation>
                        <RunTimeCountersPerThread Thread="0" ActualRows="240" ActualElapsedms="42" ActualExecutions="1" />
                      </RunTimeInformation>
                      <NestedLoops>
                        <RelOp NodeId="2" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="5000" EstimatedTotalSubtreeCost="8.00" EstimatedCPU="0.05" EstimatedIO="7.95">
                          <RunTimeInformation>
                            <RunTimeCountersPerThread Thread="0" ActualRows="5000" ActualElapsedms="25" ActualExecutions="1" />
                          </RunTimeInformation>
                          <IndexScan>
                            <Object Database="[ShopDB]" Schema="[dbo]" Table="[customers]" Index="[PK_customers]" />
                          </IndexScan>
                        </RelOp>
                        <RelOp NodeId="3" PhysicalOp="Index Seek" LogicalOp="Index Seek" EstimateRows="240" EstimatedTotalSubtreeCost="1.50" EstimatedCPU="0.01" EstimatedIO="0.02">
                          <RunTimeInformation>
                            <RunTimeCountersPerThread Thread="0" ActualRows="240" ActualElapsedms="4" ActualExecutions="5000" />
                          </RunTimeInformation>
                          <IndexScan>
                            <Object Database="[ShopDB]" Schema="[dbo]" Table="[orders]" Index="[IX_orders_customer]" />
                          </IndexScan>
                        </RelOp>
                      </NestedLoops>
                    </RelOp>
                  </Sort>
                </RelOp>
              </QueryPlan>
            </StmtSimple>
          </Statements>
        </Batch>
      </BatchSequence>
    </ShowPlanXML>
  `;

  it('parses RelOp hierarchy, runtime counters, warnings, friendly copy, and native MissingIndexes SQL', () => {
    const parsed = parseExplainResult(
      'sqlserver',
      okResult(['Microsoft SQL Server 2005 XML Showplan'], [[sampleShowPlanXml]])
    );

    expect(parsed.dialect).toBe('sqlserver');
    expect(parsed.analyzed).toBe(true);
    expect(parsed.summary.actualTotalMs).toBe(55);
    expect(parsed.summary.joinCount).toBe(1);
    expect(parsed.summary.indexScanCount).toBe(1);
    expect(parsed.nodes).toHaveLength(1);

    const sortNode = parsed.nodes[0]!;
    expect(sortNode.id).toBe('mssql-0');
    expect(sortNode.label).toBe('Sort');
    expect(sortNode.category).toBe('sort');
    expect(sortNode.warning).toBe('temp-sort');
    expect(sortNode.actualRows).toBe(240);
    expect(sortNode.actualMs).toBe(55);
    expect(sortNode.friendlyTitle).toBe('Sorts rows in memory/temp');

    const joinNode = sortNode.children[0]!;
    expect(joinNode.id).toBe('mssql-1');
    expect(joinNode.label).toBe('Nested Loops');
    expect(joinNode.category).toBe('join');
    expect(joinNode.warning).toBe('costly-join');
    expect(joinNode.heat).toBe('hot');
    expect(joinNode.friendlyTitle).toBe('Joins customers with orders (Nested Loop)');

    const scanNode = joinNode.children[0]!;
    expect(scanNode.id).toBe('mssql-2');
    expect(scanNode.label).toBe('Clustered Index Scan');
    expect(scanNode.relation).toBe('customers');
    expect(scanNode.indexName).toBe('PK_customers');
    expect(scanNode.warning).toBe('full-scan');
    expect(scanNode.heat).toBe('hot'); // 8.0 / 14.5 = 55.2% >= 40%
    expect(scanNode.friendlyTitle).toBe('Reads every row in customers');
    expect(scanNode.friendlyDescription).toContain('entire table');

    const seekNode = joinNode.children[1]!;
    expect(seekNode.id).toBe('mssql-3');
    expect(seekNode.label).toBe('Index Seek');
    expect(seekNode.relation).toBe('orders');
    expect(seekNode.indexName).toBe('IX_orders_customer');
    expect(seekNode.isIndexScan).toBe(true);
    expect(seekNode.actualLoops).toBe(5000);
    expect(seekNode.heat).toBe('normal');
    expect(seekNode.friendlyTitle).toBe('Fast index lookup on orders');
    expect(seekNode.friendlyDescription).toContain('Fast');

    // Native <MissingIndexes> generates exact T-SQL CREATE NONCLUSTERED INDEX ... INCLUDE (...)
    expect(parsed.suggestedIndexes).toHaveLength(1);
    const sug = parsed.suggestedIndexes[0]!;
    expect(sug.table).toBe('dbo.orders');
    expect(sug.columns).toEqual(['customer_id', 'status', 'created_at']);
    expect(sug.includeColumns).toEqual(['total']);
    expect(sug.impactPct).toBe(84.7);
    expect(sug.createIndexSql).toBe(
      'CREATE NONCLUSTERED INDEX [IX_orders_customer_id_status_created_at] ON [dbo].[orders] ([customer_id], [status], [created_at]) INCLUDE ([total]);'
    );
    expect(sug.reason).toContain('84.7%');
  });

  it('classifies Key Lookup and Hash Match (Aggregate) accurately on Azure SQL', () => {
    const xml = `
      <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">
        <BatchSequence><Batch><Statements><StmtSimple>
          <QueryPlan>
            <RelOp NodeId="0" PhysicalOp="Hash Match" LogicalOp="Aggregate" EstimateRows="10" EstimatedTotalSubtreeCost="5.0">
              <Hash>
                <RelOp NodeId="1" PhysicalOp="Key Lookup" LogicalOp="Key Lookup" EstimateRows="200" EstimatedTotalSubtreeCost="4.0">
                  <IndexScan Lookup="1">
                    <Object Database="[App]" Schema="[dbo]" Table="[invoices]" Index="[PK_invoices]" />
                  </IndexScan>
                </RelOp>
              </Hash>
            </RelOp>
          </QueryPlan>
        </StmtSimple></Statements></Batch></BatchSequence>
      </ShowPlanXML>
    `;

    const parsed = parseExplainResult('azuresql', okResult(['XML'], [[xml]]));
    expect(parsed.nodes[0]!.category).toBe('aggregate');
    expect(parsed.nodes[0]!.label).toBe('Hash Match (Aggregate)');

    const lookup = parsed.nodes[0]!.children[0]!;
    expect(lookup.category).toBe('scan');
    expect(lookup.warning).toBe('costly-join');
    expect(lookup.tuningTip).toContain('INCLUDE');
    expect(lookup.friendlyTitle).toBe('Extra table lookup on invoices');
  });
});

describe('Cross-Dialect Missing Index Advisor & Fresher-Friendly Summaries', () => {
  it('generates Postgres CREATE INDEX CONCURRENTLY IF NOT EXISTS for correlated subquery & aliased join', () => {
    const sql =
      'SELECT c.name, (SELECT count(*) FROM demo_b.order_items oi WHERE oi.order_id = o.id) AS item_cnt ' +
      'FROM demo_b.customers c INNER JOIN demo_b.orders o ON o.customer_id = c.id ' +
      "WHERE o.status = 'pending'";

    const pgPlan = [
      {
        Plan: {
          'Node Type': 'Hash Join',
          'Join Type': 'Inner',
          'Startup Cost': 1.0,
          'Total Cost': 250.0,
          'Plan Rows': 400,
          'Hash Cond': '(o.customer_id = c.id)',
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Relation Name': 'orders',
              'Startup Cost': 0,
              'Total Cost': 120.0,
              'Plan Rows': 5000,
              Filter: "(status = 'pending'::text)",
            },
            {
              'Node Type': 'Index Scan',
              'Relation Name': 'customers',
              'Index Name': 'customers_pkey',
              'Startup Cost': 0.15,
              'Total Cost': 12.0,
              'Plan Rows': 200,
            },
            {
              'Node Type': 'Aggregate',
              'Parent Relationship': 'SubPlan',
              'Subplan Name': 'SubPlan 1',
              'Startup Cost': 0.1,
              'Total Cost': 110.0,
              'Plan Rows': 1,
              Plans: [
                {
                  'Node Type': 'Seq Scan',
                  'Relation Name': 'order_items',
                  'Startup Cost': 0,
                  'Total Cost': 105.0,
                  'Plan Rows': 300,
                  Filter: '(order_id = o.id)',
                },
              ],
            },
          ],
        },
      },
    ];

    const parsed = parseExplainResult(
      'postgres',
      okResult(['QUERY PLAN'], [[JSON.stringify(pgPlan)]]),
      sql
    );

    // Friendly summaries present on every node
    const rootJoin = parsed.nodes[0]!;
    expect(rootJoin.friendlyTitle).toBe('Joins orders with customers (Hash Join)');
    expect(rootJoin.friendlyDescription).toContain('Slow join');
    expect(rootJoin.children[0]!.friendlyTitle).toBe('Reads every row in orders');
    expect(rootJoin.children[1]!.friendlyTitle).toBe('Fast index lookup on customers');
    expect(rootJoin.children[2]!.friendlyTitle).toBe('Runs subquery once per row');
    expect(rootJoin.children[2]!.friendlyDescription).toContain('Slow');

    // Missing index suggestions sorted with correlated subquery first
    expect(parsed.suggestedIndexes.length).toBe(2);

    const subSug = parsed.suggestedIndexes[0]!;
    expect(subSug.table).toBe('demo_b.order_items');
    expect(subSug.columns).toEqual(['order_id']);
    expect(subSug.createIndexSql).toBe(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_order_items_order_id" ON "demo_b"."order_items" ("order_id");'
    );
    expect(subSug.reason).toContain('correlated subquery');

    const ordersSug = parsed.suggestedIndexes[1]!;
    expect(ordersSug.table).toBe('demo_b.orders');
    expect(ordersSug.columns).toContain('status');
    expect(ordersSug.columns).toContain('customer_id');
    expect(ordersSug.createIndexSql).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_orders_'
    );
    expect(ordersSug.createIndexSql).toContain('ON "demo_b"."orders"');
  });

  it('generates SQLite CREATE INDEX IF NOT EXISTS for correlated subquery & unindexed join', () => {
    const sql =
      'SELECT c.name, (SELECT count(*) FROM order_items WHERE order_id = o.id) ' +
      'FROM customers c JOIN orders o ON o.customer_id = c.id';

    const parsed = parseExplainResult(
      'sqlite',
      okResult(
        ['id', 'parent', 'notused', 'detail'],
        [
          [2, 0, 0, 'SCAN customers'],
          [4, 0, 0, 'SCAN orders'],
          [8, 0, 0, 'CORRELATED SCALAR SUBQUERY 1'],
          [11, 8, 0, 'SCAN order_items'],
        ]
      ),
      sql
    );

    expect(parsed.suggestedIndexes.length).toBeGreaterThanOrEqual(2);
    const itemsSug = parsed.suggestedIndexes.find((s) => s.table === 'order_items');
    expect(itemsSug).toBeDefined();
    expect(itemsSug!.columns).toEqual(['order_id']);
    expect(itemsSug!.createIndexSql).toBe(
      'CREATE INDEX IF NOT EXISTS "idx_order_items_order_id" ON "order_items" ("order_id");'
    );
    expect(itemsSug!.reason).toContain('correlated subquery');

    const ordersSug = parsed.suggestedIndexes.find((s) => s.table === 'orders');
    expect(ordersSug).toBeDefined();
    expect(ordersSug!.columns).toEqual(['customer_id']);
    expect(ordersSug!.createIndexSql).toBe(
      'CREATE INDEX IF NOT EXISTS "idx_orders_customer_id" ON "orders" ("customer_id");'
    );
  });

  it('formats dialect-specific CREATE INDEX syntax for CockroachDB and MySQL', () => {
    const sql = 'SELECT * FROM orders o WHERE o.customer_id = 42';
    const fakeNodes = [
      {
        id: 'n1',
        label: 'Seq Scan',
        relation: 'orders',
        warning: 'seq-scan' as const,
        children: [],
      },
    ];

    const crdb = inferSuggestedIndexes('cockroachdb', sql, fakeNodes);
    expect(crdb).toHaveLength(1);
    expect(crdb[0]!.createIndexSql).toBe(
      'CREATE INDEX IF NOT EXISTS "idx_orders_customer_id" ON "orders" ("customer_id");'
    );

    const mysql = inferSuggestedIndexes('mysql', sql, fakeNodes);
    expect(mysql).toHaveLength(1);
    expect(mysql[0]!.createIndexSql).toBe(
      'CREATE INDEX `idx_orders_customer_id` ON `orders` (`customer_id`);'
    );
  });

  it('skips suggesting indexes on columns already covered by a Primary Key or existing index', () => {
    const sql =
      "SELECT c.id, c.name, o.id AS order_id, o.total FROM demo_a.customers c JOIN demo_a.orders o ON o.customer_id = c.id WHERE o.status = 'pending';";
    const pgPlan = [
      {
        Plan: {
          'Node Type': 'Hash Join',
          'Join Type': 'Inner',
          'Hash Cond': '(o.customer_id = c.id)',
          'Total Cost': 25.0,
          'Plan Rows': 5,
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Relation Name': 'orders',
              Alias: 'o',
              Filter: "(status = 'pending'::text)",
              'Total Cost': 15.0,
              'Plan Rows': 5,
            },
            {
              'Node Type': 'Hash',
              'Total Cost': 8.0,
              'Plan Rows': 10,
              Plans: [
                {
                  'Node Type': 'Seq Scan',
                  'Relation Name': 'customers',
                  Alias: 'c',
                  'Total Cost': 8.0,
                  'Plan Rows': 10,
                },
              ],
            },
          ],
        },
      },
    ];

    const schemaTables = [
      {
        name: 'customers',
        schema: 'demo_a',
        primaryKey: { columns: ['id'] },
        columns: [
          { name: 'id', primaryKey: true },
          { name: 'name', primaryKey: false },
        ],
        indices: [],
      },
      {
        name: 'orders',
        schema: 'demo_a',
        primaryKey: { columns: ['id'] },
        columns: [
          { name: 'id', primaryKey: true },
          { name: 'customer_id', primaryKey: false },
          { name: 'status', primaryKey: false },
          { name: 'total', primaryKey: false },
        ],
        indices: [
          { columns: ['customer_id', 'created_at'] },
          { columns: ['total'], filter: 'total > 0' },
        ],
      },
    ];

    const parsed = parseExplainResult(
      'postgres',
      okResult(['QUERY PLAN'], [[JSON.stringify(pgPlan)]]),
      sql,
      { schemaTables }
    );

    // customers.id is already the Primary Key — must NOT be suggested
    expect(parsed.suggestedIndexes.find((s) => s.table.includes('customers'))).toBeUndefined();
    // orders(status, customer_id) is NOT covered by (customer_id, created_at) because leading column differs
    const ordersSug = parsed.suggestedIndexes.find((s) => s.table.includes('orders'));
    expect(ordersSug).toBeDefined();
    expect(ordersSug!.columns).toContain('status');

    // Leading-column prefix match on existing index (customer_id, created_at) suppresses (customer_id)
    const fakeCustomerIdScan = [
      {
        id: 'n-orders',
        label: 'Seq Scan',
        relation: 'orders',
        warning: 'seq-scan' as const,
        details: 'Filter: (customer_id = 1)',
        children: [],
      },
    ];
    expect(
      inferSuggestedIndexes('postgres', 'SELECT * FROM demo_a.orders WHERE customer_id = 1', fakeCustomerIdScan, schemaTables)
    ).toHaveLength(0);

    // Partial index with filter does NOT suppress a full index suggestion
    const fakeTotalScan = [
      {
        id: 'n-orders-total',
        label: 'Seq Scan',
        relation: 'orders',
        warning: 'seq-scan' as const,
        details: 'Filter: (total = 100)',
        children: [],
      },
    ];
    expect(
      inferSuggestedIndexes('postgres', 'SELECT * FROM demo_a.orders WHERE total = 100', fakeTotalScan, schemaTables)
    ).toHaveLength(1);
  });
});

describe('PostgreSQL SubPlan advice', () => {
  const planWith = (filter: string, sub: Record<string, unknown>) =>
    parseExplainResult(
      'postgres',
      okResult(
        ['QUERY PLAN'],
        [[[{ Plan: {
          'Node Type': 'Seq Scan', 'Relation Name': 'a', Filter: filter,
          Plans: [{ 'Node Type': 'Seq Scan', 'Parent Relationship': 'SubPlan', 'Subplan Name': 'SubPlan 1', 'Relation Name': 'b', ...sub }],
        } }]]]
      )
    ).nodes[0]!.children[0]!;

  it('does not call a hashed or once-run subquery correlated', () => {
    // NOT IN (SELECT …) on PostgreSQL 16: built once, then probed.
    expect(planWith('(NOT (hashed SubPlan 1))', {}).warning).toBe('costly-subquery');
    expect(planWith('(SubPlan 1)', { 'Actual Loops': 1 }).warning).toBe('costly-subquery');
  });

  it('still flags one that runs per outer row', () => {
    expect(planWith('(SubPlan 1)', {}).warning).toBe('correlated-subquery');
    expect(planWith('(SubPlan 1)', { 'Actual Loops': 500 }).warning).toBe('correlated-subquery');
  });
});

describe('Exclusive self-cost & wrapper operator heat accuracy', () => {
  it('uses exclusive selfCostNum for Postgres Limit -> Sort -> Seq Scan so Limit is not HOT 100%', () => {
    const pgPlan = [
      {
        Plan: {
          'Node Type': 'Limit',
          'Startup Cost': 140.0,
          'Total Cost': 140.5,
          'Plan Rows': 10,
          Plans: [
            {
              'Node Type': 'Sort',
              'Startup Cost': 140.0,
              'Total Cost': 140.4,
              'Plan Rows': 1000,
              'Sort Key': ['created_at DESC'],
              Plans: [
                {
                  'Node Type': 'Seq Scan',
                  'Relation Name': 'orders',
                  'Startup Cost': 0.0,
                  'Total Cost': 100.0,
                  'Plan Rows': 5000,
                },
              ],
            },
          ],
        },
      },
    ];

    const parsed = parseExplainResult('postgres', okResult(['QUERY PLAN'], [[pgPlan]]));
    const limitNode = parsed.nodes[0]!;
    const sortNode = limitNode.children[0]!;
    const scanNode = sortNode.children[0]!;

    expect(limitNode.costPct).toBeLessThan(5);
    expect(limitNode.heat).toBe('normal');
    expect(sortNode.costPct).toBeCloseTo(28.8, 0);
    expect(scanNode.costPct).toBeCloseTo(71.2, 0);
    expect(scanNode.heat).toBe('hot');

    // Limit must not appear in Top Bottlenecks at all
    expect(parsed.hotspots.some((h) => h.nodeId === limitNode.id)).toBe(false);
    expect(parsed.hotspots[0]?.nodeId).toBe(scanNode.id);
  });

  it('uses exclusive actualSelfMs on analyzed Postgres plans so parent wrappers are not HOT 100%', () => {
    const pgPlan = [
      {
        Plan: {
          'Node Type': 'Limit',
          'Startup Cost': 0,
          'Total Cost': 100,
          'Plan Rows': 10,
          'Actual Total Time': 100.0,
          'Actual Rows': 10,
          'Actual Loops': 1,
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Relation Name': 'events',
              'Startup Cost': 0,
              'Total Cost': 99.8,
              'Plan Rows': 10000,
              'Actual Total Time': 99.5,
              'Actual Rows': 10000,
              'Actual Loops': 1,
            },
          ],
        },
        'Execution Time': 100.0,
      },
    ];

    const parsed = parseExplainResult('postgres', okResult(['QUERY PLAN'], [[pgPlan]]));
    const limitNode = parsed.nodes[0]!;
    const scanNode = limitNode.children[0]!;

    expect(limitNode.timePct).toBeLessThan(5);
    expect(limitNode.heat).toBe('normal');
    expect(scanNode.timePct).toBeGreaterThan(95);
    expect(scanNode.heat).toBe('hot');
    expect(parsed.hotspots.some((h) => h.nodeId === limitNode.id)).toBe(false);
  });

  it('does not flag SQL Server Top / Compute Scalar / Stream Aggregate as HOT or advise indexes on Index Seek', () => {
    const xml = `
      <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">
        <BatchSequence><Batch><Statements><StmtSimple>
          <QueryPlan>
            <RelOp NodeId="0" PhysicalOp="Top" LogicalOp="Top" EstimateRows="10" EstimatedTotalSubtreeCost="1.05">
              <Top>
                <RelOp NodeId="1" PhysicalOp="Compute Scalar" LogicalOp="Compute Scalar" EstimateRows="10" EstimatedTotalSubtreeCost="1.04">
                  <ComputeScalar>
                    <RelOp NodeId="2" PhysicalOp="Stream Aggregate" LogicalOp="Aggregate" EstimateRows="10" EstimatedTotalSubtreeCost="1.03">
                      <StreamAggregate>
                        <RelOp NodeId="3" PhysicalOp="Index Seek" LogicalOp="Index Seek" EstimateRows="100" EstimatedTotalSubtreeCost="1.00">
                          <IndexScan>
                            <Object Database="[App]" Schema="[dbo]" Table="[orders]" Index="[IX_orders_customer]" />
                          </IndexScan>
                        </RelOp>
                      </StreamAggregate>
                    </RelOp>
                  </ComputeScalar>
                </RelOp>
              </Top>
            </RelOp>
          </QueryPlan>
        </StmtSimple></Statements></Batch></BatchSequence>
      </ShowPlanXML>
    `;

    const parsed = parseExplainResult('sqlserver', okResult(['XML'], [[xml]]));
    const topNode = parsed.nodes[0]!;
    const computeNode = topNode.children[0]!;
    const aggNode = computeNode.children[0]!;
    const seekNode = aggNode.children[0]!;

    expect(topNode.heat).toBe('normal');
    expect(computeNode.heat).toBe('normal');
    expect(aggNode.heat).toBe('normal');

    for (const h of parsed.hotspots) {
      expect(h.nodeId).not.toBe(topNode.id);
      expect(h.nodeId).not.toBe(computeNode.id);
      expect(h.tuningTip).not.toMatch(/verify supporting indexes exist/i);
    }
    expect(seekNode.tuningTip ?? '').not.toMatch(/verify supporting indexes exist/i);
  });
});
