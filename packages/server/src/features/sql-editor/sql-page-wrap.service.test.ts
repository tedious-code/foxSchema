import { describe, expect, it } from 'vitest';
import {
  hasTopLevelOrderBy,
  isPageableStatement,
  parseSqlOrderBy,
  trimPageProbe,
  wrapSqlForPage,
  wrapSqlForOrderedPage,
  wrapSqlForSeek,
} from './sql-page-wrap.service';

describe('ordered pages (a compare run)', () => {
  it('orders the outer query by the keys, in each engine\'s paging syntax, fetching one extra row', () => {
    expect(wrapSqlForOrderedPage('SELECT * FROM t;', 'postgres', ['id'], 0, 2000)).toBe(
      'SELECT * FROM (SELECT * FROM t) AS fox_page ORDER BY "id" LIMIT 2001 OFFSET 0'
    );
    expect(wrapSqlForOrderedPage('SELECT * FROM t', 'mysql', ['a', 'b'], 0, 10)).toBe(
      'SELECT * FROM (SELECT * FROM t) AS fox_page ORDER BY `a`, `b` LIMIT 11 OFFSET 0'
    );
    expect(wrapSqlForOrderedPage('SELECT * FROM t', 'oracle', ['ID'], 0, 10)).toMatch(
      /ORDER BY "ID" OFFSET 0 ROWS FETCH NEXT 11 ROWS ONLY$/
    );
    expect(wrapSqlForOrderedPage('SELECT * FROM t', 'db2', ['ID'], 0, 10)).toMatch(
      /ORDER BY "ID" OFFSET 0 ROWS FETCH FIRST 11 ROWS ONLY$/
    );
  });

  it('on SQL Server drops a plain top-level ORDER BY, which a derived table refuses', () => {
    expect(wrapSqlForOrderedPage('SELECT id FROM t ORDER BY name', 'sqlserver', ['id'], 0, 10)).toBe(
      'SELECT * FROM (SELECT id FROM t) AS fox_page ORDER BY [id] OFFSET 0 ROWS FETCH NEXT 11 ROWS ONLY'
    );
    // One that pages itself stays: it is legal there, and it limits the rows.
    expect(
      wrapSqlForOrderedPage('SELECT id FROM t ORDER BY id OFFSET 5 ROWS', 'azuresql', ['id'], 0, 10)
    ).toContain('ORDER BY id OFFSET 5 ROWS) AS fox_page');
  });

  it('takes only plain column names, never SQL', () => {
    expect(parseSqlOrderBy(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseSqlOrderBy(['id', 'tenant_id'])).toEqual({ ok: true, value: ['id', 'tenant_id'] });
    for (const bad of [[], 'id', ['id; DROP TABLE t'], ['1=1 --'], [3], Array.from({ length: 9 }, (_, i) => `c${i}`)]) {
      expect(parseSqlOrderBy(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('paging Redis and MongoDB', () => {
  // They read SQL through a parser with no subqueries: a nested page was
  // refused ("Unsupported clause") for every Redis and MongoDB SELECT.
  it.each(['redis', 'mongodb'])('%s gets the page on the statement itself', (dialect) => {
    expect(wrapSqlForPage('SELECT * FROM "queue:jobs"', dialect, 200, 200)).toBe(
      'SELECT * FROM "queue:jobs" LIMIT 201 OFFSET 200'
    );
  });
});

describe('sql-page-wrap', () => {
  it('wraps postgres-style with LIMIT/OFFSET and +1 probe', () => {
    expect(wrapSqlForPage('SELECT 1;', 'postgres', 40, 20)).toBe(
      'SELECT * FROM (SELECT 1) AS fox_page LIMIT 21 OFFSET 40'
    );
  });

  it('wraps db2 without a leading-underscore alias (SQL20521N)', () => {
    const sql = wrapSqlForPage('select * from USER order by id DESC', 'db2', 0, 200);
    expect(sql).toBe(
      'SELECT * FROM (select * from USER order by id DESC) AS fox_page OFFSET 0 ROWS FETCH FIRST 201 ROWS ONLY'
    );
    expect(sql).not.toMatch(/_fox_page/);
  });

  it('wraps sqlserver without ORDER BY using dummy ORDER BY + OFFSET FETCH', () => {
    const sql = wrapSqlForPage('SELECT id FROM t', 'sqlserver', 0, 10);
    expect(sql).toContain('OFFSET 0 ROWS FETCH NEXT 11 ROWS ONLY');
    expect(sql).toContain('ORDER BY (SELECT NULL)');
  });

  it('uses T-SQL OFFSET/FETCH for azuresql (not MySQL LIMIT)', () => {
    const sql = wrapSqlForPage('SELECT id FROM t', 'azuresql', 20, 10);
    expect(sql).toContain('OFFSET 20 ROWS FETCH NEXT 11 ROWS ONLY');
    expect(sql).not.toMatch(/\bLIMIT\b/i);
  });

  it('appends OFFSET/FETCH when T-SQL query already has top-level ORDER BY', () => {
    const sql = wrapSqlForPage('SELECT id FROM t ORDER BY id', 'sqlserver', 10, 5);
    expect(sql).toBe('SELECT id FROM t ORDER BY id OFFSET 10 ROWS FETCH NEXT 6 ROWS ONLY');
  });

  it('appends OFFSET/FETCH for azuresql ORDER BY queries', () => {
    const sql = wrapSqlForPage(
      'SELECT id, name FROM dbo.users ORDER BY name;',
      'azuresql',
      0,
      50
    );
    expect(sql).toBe(
      'SELECT id, name FROM dbo.users ORDER BY name OFFSET 0 ROWS FETCH NEXT 51 ROWS ONLY'
    );
  });

  it('hasTopLevelOrderBy ignores ORDER BY inside subqueries/strings', () => {
    expect(hasTopLevelOrderBy('SELECT id FROM t ORDER BY id')).toBe(true);
    expect(hasTopLevelOrderBy('SELECT * FROM (SELECT id FROM t ORDER BY id) x')).toBe(false);
    expect(hasTopLevelOrderBy("SELECT 'ORDER BY' AS s FROM t")).toBe(false);
    expect(hasTopLevelOrderBy('SELECT id FROM t -- ORDER BY id')).toBe(false);
  });

  it('trimPageProbe drops probe row and sets hasNext', () => {
    const shaped = {
      columns: ['a'],
      rows: [[1], [2], [3]],
      rowCount: 3,
      truncated: false,
    };
    const t = trimPageProbe(shaped, 2);
    expect(t.rows).toEqual([[1], [2]]);
    expect(t.hasNext).toBe(true);
    expect(t.truncated).toBe(true);
  });

  it('isPageableStatement accepts SELECT / WITH…SELECT / VALUES only', () => {
    expect(isPageableStatement('SELECT 1')).toBe(true);
    expect(isPageableStatement('WITH c AS (SELECT 1 AS n) SELECT * FROM c')).toBe(true);
    expect(isPageableStatement('VALUES (1), (2)')).toBe(true);
    expect(isPageableStatement('INSERT INTO t VALUES (1)')).toBe(false);
    expect(isPageableStatement('UPDATE t SET a = 1')).toBe(false);
    expect(isPageableStatement('SET search_path TO public')).toBe(false);
    expect(isPageableStatement('EXPLAIN SELECT 1')).toBe(false);
    expect(isPageableStatement('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1', 'postgres')).toBe(false);
    expect(isPageableStatement('EXPLAIN ANALYZE SELECT 1', 'mysql')).toBe(false);
    expect(isPageableStatement('EXPLAIN QUERY PLAN SELECT 1', 'sqlite')).toBe(false);
    expect(isPageableStatement('WITH c AS (SELECT 1) INSERT INTO t SELECT * FROM c')).toBe(false);
  });

  it('isPageableStatement refuses a T-SQL batch whose statements need no `;` (P0-16)', () => {
    // Appending OFFSET … FETCH to the top-level ORDER BY ran all three statements.
    for (const dialect of ['sqlserver', 'azuresql']) {
      expect(isPageableStatement('SELECT 1 AS a DELETE FROM dbo.t SELECT 2 AS b ORDER BY 1', dialect)).toBe(false);
      expect(isPageableStatement('SELECT 1 DROP TABLE dbo.t', dialect)).toBe(false);
      expect(isPageableStatement('SELECT 1 AS a SELECT 2 AS b ORDER BY 1', dialect)).toBe(false);
      expect(isPageableStatement('SELECT a FROM t ORDER BY a', dialect)).toBe(true);
    }
    expect(isPageableStatement('SELECT 1; SELECT 2', 'postgres')).toBe(false);
  });

  it('isPageableStatement rejects data-modifying CTEs (look like SELECT)', () => {
    expect(
      isPageableStatement('WITH i AS (INSERT INTO t VALUES (1) RETURNING id) SELECT id FROM i')
    ).toBe(false);
    expect(
      isPageableStatement('WITH d AS (DELETE FROM t RETURNING id) SELECT id FROM d')
    ).toBe(false);
    expect(
      isPageableStatement('WITH u AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM u')
    ).toBe(false);
  });
});

describe('wrapSqlForSeek', () => {
  it('uses a keyset predicate instead of OFFSET', () => {
    const out = wrapSqlForSeek(
      'SELECT * FROM t ORDER BY id',
      'postgres',
      { columns: ['id'], values: [10] },
      20,
      0
    );
    expect(out).toHaveProperty('sql');
    if ('sql' in out) {
      expect(out.sql).toContain('WHERE ("id" > $1)');
      expect(out.sql).toContain('LIMIT 21');
      expect(out.sql).not.toMatch(/OFFSET/i);
      expect(out.seekParams).toEqual([10]);
    }
  });

  it('expands a composite key without tuple syntax', () => {
    const out = wrapSqlForSeek(
      'SELECT * FROM t ORDER BY org_id, id',
      'sqlite',
      { columns: ['org_id', 'id'], values: [1, 9] },
      5,
      0
    );
    expect(out).toHaveProperty('sql');
    if ('sql' in out) {
      expect(out.sql).toContain('("org_id" > ?)');
      expect(out.sql).toContain('("org_id" = ? AND "id" > ?)');
      expect(out.seekParams).toEqual([1, 1, 9]);
    }
  });

  it('names seek parameters after the ones the statement already binds on SQL Server', () => {
    // The T-SQL adapters bind @p0, @p1, … by position in the params array, so
    // seek parameters continue the numbering rather than restarting it.
    const out = wrapSqlForSeek(
      'SELECT * FROM t WHERE org_id = @p0 ORDER BY org_id, id',
      'sqlserver',
      { columns: ['org_id', 'id'], values: [1, 9] },
      5,
      1
    );
    expect(out).toHaveProperty('sql');
    if ('sql' in out) {
      expect(out.sql).toContain('([org_id] > @p1)');
      expect(out.sql).toContain('([org_id] = @p2 AND [id] > @p3)');
      expect(out.seekParams).toEqual([1, 1, 9]);
    }
  });

  it('rejects seek columns that do not match ORDER BY', () => {
    const out = wrapSqlForSeek(
      'SELECT * FROM t ORDER BY id',
      'postgres',
      { columns: ['name'], values: ['x'] },
      10,
      0
    );
    expect(out).toEqual({ error: 'seek.columns must match the ORDER BY prefix' });
  });
});

describe('ORDER BY on engines with LIMIT', () => {
  it.each(['mysql', 'mariadb', 'tidb', 'cockroachdb', 'postgres', 'sqlite', 'clickhouse'])('is not buried in a derived table on %s', (dialect) => {
    expect(wrapSqlForPage('SELECT a FROM t ORDER BY a DESC;', dialect, 20, 10)).toBe('SELECT a FROM t ORDER BY a DESC\nLIMIT 11 OFFSET 20');
  });

  it('a trailing comment cannot swallow the limit', () => {
    expect(wrapSqlForPage('SELECT a FROM t ORDER BY a -- newest', 'mariadb', 0, 10)).toBe('SELECT a FROM t ORDER BY a -- newest\nLIMIT 11 OFFSET 0');
  });

  it.each(['SELECT a FROM t ORDER BY a LIMIT 5', 'SELECT a FROM t ORDER BY a FOR UPDATE', 'SELECT a FROM t ORDER BY a SETTINGS max_threads = 1', 'SELECT a FROM t', 'SELECT a FROM (SELECT a FROM t ORDER BY a) x'])(
    'keeps the wrap for %s', (sql) => {
      expect(wrapSqlForPage(sql, 'mariadb', 0, 10)).toBe(`SELECT * FROM (${sql}) AS fox_page LIMIT 11 OFFSET 0`);
    });
});
