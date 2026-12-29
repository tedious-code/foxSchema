import { describe, expect, it } from 'vitest';
import {
  isPageableStatement,
  parseSqlOrderBy,
  trimPageProbe,
  planPage,
  wrapSqlForOrderedPage,
  wrapSqlForSeek,
} from './sql-page-wrap.service';

const pageSql = (...args: Parameters<typeof planPage>) => planPage(...args).sql;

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

  it('on SQL Server names an unnamed column, which a derived table refuses', () => {
    const inner = (sql: string) => wrapSqlForOrderedPage(sql, 'sqlserver', ['id'], 0, 10).match(/^SELECT \* FROM \((.*)\) AS fox_page ORDER/s)?.[1];
    expect(inner("SELECT id, a+1, COUNT(*) OVER (ORDER BY a), 'x, y' FROM t -- all")).toBe(
      "SELECT id, a+1 AS col_2, COUNT(*) OVER (ORDER BY a) AS col_3, 'x, y' AS col_4 FROM t"
    );
    expect(inner('SELECT TOP (5) id, CASE WHEN a = 1 THEN 2 END, CURRENT_TIMESTAMP, NULL FROM t')).toBe(
      'SELECT TOP (5) id, CASE WHEN a = 1 THEN 2 END AS col_2, CURRENT_TIMESTAMP AS col_3, NULL AS col_4 FROM t'
    );
    const named = 'SELECT t.id, *, t.*, x = a+1, a+1 y, a+1 AS [z z], [a b], CASE WHEN 1 = 1 THEN 2 END c FROM t';
    expect(inner(named)).toBe(named);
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
    expect(pageSql('SELECT * FROM "queue:jobs"', dialect, 200, 200)).toBe(
      'SELECT * FROM "queue:jobs" LIMIT 201 OFFSET 200'
    );
  });
});

describe('sql-page-wrap', () => {
  const page = 'OFFSET 20 ROWS FETCH NEXT 11 ROWS ONLY';
  const at = (sql: string, dialect: string) => pageSql(sql, dialect, 20, 10);

  it.each(['postgres', 'mysql', 'mariadb', 'tidb', 'cockroachdb', 'sqlite', 'duckdb', 'clickhouse'])('puts LIMIT on the statement itself on %s', (dialect) => {
    for (const sql of ['SELECT a.id, b.id FROM a JOIN b ON b.id = a.id', 'SELECT a FROM t ORDER BY a DESC', 'WITH c AS (SELECT 1 LIMIT 1) SELECT * FROM c', "SELECT 'LIMIT 5', t.limit FROM t"]) {
      for (const tail of ['', ';', ' ; ', ' -- newest', '; -- newest', ' /* a; */ ;']) {
        expect(at(sql + tail, dialect), sql + tail).toBe(`${sql}\nLIMIT 11 OFFSET 20`);
      }
    }
  });

  it('reads inside the LIMIT a statement has', () => {
    expect(at('SELECT a FROM t LIMIT 100', 'postgres')).toBe('SELECT a FROM t LIMIT 11 OFFSET 20');
    expect(at('SELECT a FROM t LIMIT 25 OFFSET 7', 'sqlite')).toBe('SELECT a FROM t LIMIT 5 OFFSET 27');
    expect(at('SELECT a FROM t LIMIT 7, 25', 'mysql')).toBe('SELECT a FROM t LIMIT 5 OFFSET 27');
    expect(at('SELECT a FROM t LIMIT 5', 'mysql')).toBe('SELECT a FROM t LIMIT 0 OFFSET 20');
  });

  it('nests a limit it cannot read a number from, and what takes none at its end', () => {
    for (const sql of ['SELECT a FROM t LIMIT $1', 'SELECT a FROM t LIMIT ALL', 'SELECT a FROM t OFFSET 5', 'SELECT a FROM t FETCH FIRST 5 ROWS ONLY', '(SELECT 1 LIMIT 1)', 'VALUES (1), (2)']) {
      expect(at(`${sql} -- x`, 'postgres'), sql).toBe(`SELECT * FROM (${sql}\n) AS fox_page LIMIT 11 OFFSET 20`);
    }
  });

  it('puts the limit before the clauses that follow one', () => {
    expect(at('SELECT a FROM t ORDER BY a FOR UPDATE', 'postgres')).toBe('SELECT a FROM t ORDER BY a LIMIT 11 OFFSET 20\nFOR UPDATE');
    expect(at('SELECT a FROM t LOCK IN SHARE MODE', 'mysql')).toBe('SELECT a FROM t LIMIT 11 OFFSET 20\nLOCK IN SHARE MODE');
    expect(at('SELECT a FROM t SETTINGS max_threads = 1', 'clickhouse')).toBe('SELECT a FROM t LIMIT 11 OFFSET 20\nSETTINGS max_threads = 1');
  });

  it('gives a ClickHouse UNION one limit, not its last SELECT', () => {
    expect(at('SELECT 1 UNION ALL SELECT 2', 'clickhouse')).toBe('SELECT * FROM (SELECT 1 UNION ALL SELECT 2\n) AS fox_page LIMIT 11 OFFSET 20');
    expect(at('SELECT 1 UNION ALL SELECT 2', 'postgres')).toBe('SELECT 1 UNION ALL SELECT 2\nLIMIT 11 OFFSET 20');
  });

  it.each(['oracle', 'db2'])('appends OFFSET … FETCH on %s, and lets the driver stop at a statement that has one', (dialect) => {
    expect(at('SELECT a.id, b.id FROM a, b ORDER BY 1; -- x', dialect)).toBe(`SELECT a.id, b.id FROM a, b ORDER BY 1\n${page}`);
    const own = 'SELECT a FROM t FETCH FIRST 30 ROWS ONLY';
    expect(planPage(own, dialect, 20, 10)).toEqual({ sql: own, own: true, read: { skip: 20, keep: 31 } });
    // Too many rows to read past: the server skips them.
    expect(pageSql(own, dialect, 60_000, 10)).toMatch(/^SELECT \* FROM \(SELECT a FROM t FETCH FIRST 30 ROWS ONLY\n\) (AS )?fox_page OFFSET 60000 /);
  });

  it.each(['sqlserver', 'azuresql'])('appends OFFSET … FETCH on %s, with an ORDER BY when there is none', (dialect) => {
    expect(at('SELECT id, name FROM dbo.users ORDER BY name; -- x', dialect)).toBe(`SELECT id, name FROM dbo.users ORDER BY name\n${page}`);
    for (const sql of ['SELECT id, id, 1+1 FROM t', 'WITH c AS (SELECT DISTINCT 1 AS n) SELECT n FROM c', 'SELECT x = 1', 'SELECT id FROM (SELECT TOP 5 id FROM t ORDER BY id) x']) {
      expect(at(sql, dialect)).toBe(`${sql}\nORDER BY (SELECT NULL) ${page}`);
    }
  });

  it('SQL Server: a statement OFFSET cannot follow stops at SET ROWCOUNT, for that statement only', () => {
    for (const sql of ['SELECT TOP 1 WITH TIES a FROM t ORDER BY a', 'SELECT DISTINCT a FROM t', 'SELECT 1 UNION SELECT 2', "SELECT 'it''s' AS a OPTION (MAXDOP 1)"]) {
      expect(planPage(sql, 'sqlserver', 20, 10)).toEqual({
        sql: `EXEC sys.sp_executesql N'SET ROWCOUNT 31;\n${sql.replaceAll("'", "''")}'`,
        own: true,
        read: { skip: 20, keep: 31 },
      });
    }
    // The driver sends one with parameters through sp_executesql already.
    expect(planPage('SELECT DISTINCT a FROM t WHERE b = @p0', 'sqlserver', 0, 10, true).sql).toBe('SET ROWCOUNT 11;\nSELECT DISTINCT a FROM t WHERE b = @p0');
  });

  it('SQL Server: cuts a FOR JSON text at a length, never at a row', () => {
    const plan = planPage('WITH c AS (SELECT 1 AS n) SELECT n FROM c FOR JSON PATH', 'sqlserver', 0, 10);
    expect(plan.sql).toBe(`WITH c AS (SELECT 1 AS n) SELECT LEFT(CONVERT(nvarchar(max), (SELECT n FROM c FOR JSON PATH\n)), ${plan.maxText! + 1}) AS [JSON]`);
  });

  it("nests a MySQL text whose clauses depend on the server's settings", () => {
    // Whether the backslash escapes decides whether FOR UPDATE is in the string.
    expect(at("SELECT 'a\\' FOR UPDATE -- ' AS b", 'mysql')).not.toMatch(/OFFSET 20\nFOR UPDATE/);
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
