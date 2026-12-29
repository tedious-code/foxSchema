import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { clampMaxRows, RESULT_LIMIT_MB, shapePositional, shapeRows, runStatements } from './sql-execute.service';
import { syntaxProbeSql } from './sql-page-wrap.service';
import { ConnectionFactory } from '@foxschema/db';

describe('clampMaxRows', () => {
  it('defaults, clamps, and floors', () => {
    expect(clampMaxRows(undefined)).toBe(200);
    expect(clampMaxRows('abc')).toBe(200);
    expect(clampMaxRows(0)).toBe(1);
    expect(clampMaxRows(-5)).toBe(1);
    expect(clampMaxRows(99999)).toBe(5000);
    expect(clampMaxRows(42.9)).toBe(42);
  });
});

describe('shapeRows', () => {
  it('derives columns from row keys and preserves order', () => {
    const shaped = shapeRows([{ a: 1, b: 'x' }, { a: 2, b: 'y' }], 500);
    expect(shaped).toMatchObject({ columns: ['a', 'b'], rowCount: 2, truncated: false });
    expect(shaped.rows).toEqual([[1, 'x'], [2, 'y']]);
  });

  it('unions keys across rows (drivers that omit null keys)', () => {
    const shaped = shapeRows([{ a: 1 }, { b: 2 }], 500);
    expect(shaped.columns).toEqual(['a', 'b']);
    expect(shaped.rows).toEqual([[1, undefined], [undefined, 2]]);
  });

  it('truncates past maxRows and flags it', () => {
    const raw = Array.from({ length: 10 }, (_, i) => ({ n: i }));
    const shaped = shapeRows(raw, 3);
    expect(shaped).toMatchObject({ rowCount: 3, truncated: true });
    expect(shaped.rows).toHaveLength(3);
  });

  it('serializes BigInt, Date, binary, and nested objects to JSON-safe cells', () => {
    const shaped = shapeRows(
      [{ big: 9007199254740993n, when: new Date('2026-01-02T03:04:05.000Z'), bin: new Uint8Array([0xde, 0xad]), file: Buffer.alloc(100, 0xab), obj: { x: 1 } }],
      500
    );
    expect(shaped.rows[0]).toEqual(['9007199254740993', '2026-01-02T03:04:05.000Z', '0xdead', `0x${'ab'.repeat(32)}…`, '{"x":1}']);
    expect(() => JSON.stringify(shaped)).not.toThrow();
  });

  it('treats a non-array driver result (e.g. write OkPacket) as an empty result set', () => {
    const shaped = shapeRows({ affectedRows: 3 }, 500);
    expect(shaped).toMatchObject({ columns: [], rows: [], rowCount: 0, truncated: false });
  });

  it('empty result set yields no column names (documented v1 limitation)', () => {
    expect(shapeRows([], 500).columns).toEqual([]);
  });
});

describe('runStatements against a real SQLite file', () => {
  const dbPath = join(tmpdir(), `fox-sql-exec-test-${process.pid}.db`);

  beforeAll(async () => {
    // better-sqlite3 ships no type declarations (the sqlite adapter loads it
    // untyped via createRequire too) — suppress for this seeding-only usage.
    // @ts-expect-error no type declarations for better-sqlite3
    const mod = (await import('better-sqlite3')) as { default: new (path: string) => { exec(sql: string): void; close(): void } };
    const Database = mod.default;
    const db = new Database(dbPath);
    db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);
             INSERT INTO t (id, name) VALUES (1, 'alpha'), (2, 'beta'), (3, NULL);`);
    db.close();
  });

  afterAll(async () => {
    await ConnectionFactory.closeAll().catch(() => {});
    rmSync(dbPath, { force: true });
  });

  describe('the size limit', () => {
    const run = (statements: string[], offset = 0, maxRows = 200) =>
      runStatements('sqlite', { database: dbPath }, statements, maxRows, undefined, offset);
    /** `n` rows of one megabyte. */
    const large = (n: number) =>
      `WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ${n}) SELECT i, printf('%.*c', 1048576, 'x') AS v FROM g`;

    it('keeps the rows that fit, says so, and offers no next page', async () => {
      const [cut, after] = await run([large(100), 'SELECT 1 AS a']);
      expect(cut).toMatchObject({ ok: true, rowCount: 63, truncated: true, hasNext: false, sizeLimitMb: RESULT_LIMIT_MB });
      expect(cut!.ok && cut!.rows.at(-1)![0]).toBe(63);
      expect(after).toMatchObject({ ok: true, rows: [[1]], truncated: false });
      expect(after).not.toHaveProperty('sizeLimitMb');
    });

    it('covers every statement of the run together', async () => {
      const results = await run([large(40), large(40)]);
      expect(results).toMatchObject([{ rowCount: 40, truncated: false }, { rowCount: 23, sizeLimitMb: RESULT_LIMIT_MB }]);
    });

    it('does not count binary cells beyond what is shown', async () => {
      const [result] = await run([large(100).replace("printf('%.*c', 1048576, 'x')", 'zeroblob(1048576)')]);
      expect(result).toMatchObject({ ok: true, rowCount: 100, truncated: false });
      expect(result!.ok && result!.rows[0]![1]).toBe(`0x${'00'.repeat(32)}…`);
    });
  });

  it('reads no more rows of a RETURNING statement than the grid shows, and writes them all', async () => {
    const read = vi.spyOn(ConnectionFactory, 'executePositional');
    try {
      const [created, inserted, counted] = await runStatements(
        'sqlite',
        { connectionString: dbPath },
        [
          'CREATE TABLE many (i INTEGER)',
          `INSERT INTO many WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 5000)
           SELECT i FROM s RETURNING i`,
          'SELECT count(*) AS n FROM many',
        ],
        50
      );
      expect(created.ok).toBe(true);
      expect(inserted).toMatchObject({ ok: true, rowCount: 50, truncated: true });
      // 51, not 5000: one more than shown, to know the result went on.
      expect((await read.mock.results[1]!.value)!.rows).toHaveLength(51);
      expect(counted).toMatchObject({ ok: true, rows: [[5000]] });
    } finally {
      read.mockRestore();
    }
  });

  it('runs statements sequentially, isolating per-statement errors', async () => {
    const results = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      ['SELECT id, name FROM t ORDER BY id;', 'SELECT nope FROM missing_table;', 'SELECT COUNT(*) AS n FROM t;'],
      500
    );
    expect(results).toHaveLength(3);

    expect(results[0]).toMatchObject({ ok: true, columns: ['id', 'name'], rowCount: 3, truncated: false });
    if (results[0].ok) expect(results[0].rows[0]).toEqual([1, 'alpha']);

    expect(results[1].ok).toBe(false);
    if (!results[1].ok) expect(results[1].error).toMatch(/missing_table|no such table/i);

    expect(results[2]).toMatchObject({ ok: true, columns: ['n'] });
    if (results[2].ok) expect(results[2].rows).toEqual([[3]]);
  });

  it('with stopOnError, leaves every statement after a failure unrun', async () => {
    // Clone Table's shape: a step fails, and the steps after it assumed it
    // worked. Here the third statement would create a table if it ran.
    const run = (stopOnError: boolean) =>
      runStatements(
        'sqlite',
        { connectionString: dbPath },
        [
          'CREATE TABLE IF NOT EXISTS stop_first (x INTEGER);',
          'INSERT INTO stop_missing VALUES (1);',
          'CREATE TABLE stop_after (x INTEGER);',
        ],
        500,
        undefined,
        0,
        [],
        undefined,
        stopOnError
      );
    const created = async () =>
      (await runStatements('sqlite', { connectionString: dbPath }, ["SELECT name FROM sqlite_master WHERE name = 'stop_after';"], 10))[0];

    const stopped = await run(true);
    expect(stopped.map((r) => r.ok)).toEqual([true, false]);
    expect(await created()).toMatchObject({ ok: true, rowCount: 0 });

    // Without it every statement runs, as the editor reports them.
    const all = await run(false);
    expect(all.map((r) => r.ok)).toEqual([true, false, true]);
    expect(await created()).toMatchObject({ ok: true, rowCount: 1 });
  });

  it('rolls a transaction back when a later statement fails, and commits when all succeed', async () => {
    const rolled = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      [
        'CREATE TABLE tx_keep (x INTEGER);',
        'INSERT INTO tx_keep VALUES (1);',
        'INSERT INTO tx_missing VALUES (1);',
        'CREATE TABLE tx_after (x INTEGER);',
      ],
      10,
      undefined,
      0,
      [],
      undefined,
      false,
      true
    );
    expect(rolled).toHaveLength(3);
    expect(rolled.map((result) => result.ok)).toEqual([true, true, false]);
    const gone = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      ["SELECT name FROM sqlite_master WHERE name = 'tx_keep';"],
      10
    );
    expect(gone[0]).toMatchObject({ ok: true, rowCount: 0 });
    const after = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      ["SELECT name FROM sqlite_master WHERE name = 'tx_after';"],
      10
    );
    expect(after[0]).toMatchObject({ ok: true, rowCount: 0 });

    const kept = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      ['CREATE TABLE tx_ok (x INTEGER);', 'INSERT INTO tx_ok VALUES (1);'],
      10,
      undefined,
      0,
      [],
      undefined,
      false,
      true
    );
    expect(kept.map((result) => result.ok)).toEqual([true, true]);
    const rows = await runStatements('sqlite', { connectionString: dbPath }, ['SELECT x FROM tx_ok;'], 10);
    expect(rows[0]).toMatchObject({ ok: true, rows: [[1]] });
  });

  it('applies the row cap with the truncated flag', async () => {
    const results = await runStatements('sqlite', { connectionString: dbPath }, ['SELECT * FROM t;'], 2);
    expect(results[0]).toMatchObject({ ok: true, rowCount: 2, truncated: true, hasNext: true });
  });

  it('orders a page by the given keys and says whether more rows follow (a compare run)', async () => {
    const results = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      ['SELECT id, name FROM t ORDER BY name DESC;'],
      2,
      undefined,
      0,
      [],
      undefined,
      false,
      false,
      ['id']
    );
    expect(results[0]).toMatchObject({ ok: true, hasNext: true });
    const ids = (results[0] as { rows: unknown[][] }).rows.map((r) => Number(r[0]));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  it('pages SELECT with OFFSET (page 1 is not page 0)', async () => {
    const page0 = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      ['SELECT id, name FROM t ORDER BY id;'],
      1,
      undefined,
      0
    );
    const page1 = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      ['SELECT id, name FROM t ORDER BY id;'],
      1,
      undefined,
      1
    );
    expect(page0[0]).toMatchObject({ ok: true, hasNext: true });
    expect(page1[0]).toMatchObject({ ok: true });
    if (page0[0]!.ok && page1[0]!.ok) {
      expect(page0[0].rows[0]).toEqual([1, 'alpha']);
      expect(page1[0].rows[0]).toEqual([2, 'beta']);
    }
  });

  it('runs non-SELECT unwrapped at offset 0 (no page added)', async () => {
    const spy = vi.spyOn(ConnectionFactory, 'executePositional').mockResolvedValueOnce({ columns: [], rows: [] });
    try {
      const results = await runStatements(
        'sqlite',
        { connectionString: dbPath },
        [`UPDATE t SET name = 'x' WHERE id = 1;`],
        10
      );
      expect(results[0]).toMatchObject({ ok: true, hasNext: false, rowCount: 0 });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]![2])).toMatch(/^UPDATE t/i);
      expect(String(spy.mock.calls[0]![2])).not.toMatch(/LIMIT/);
    } finally {
      spy.mockRestore();
    }
  });

  // O2 (2026-12-13): a write that changed rows reported rowCount 0 — the count
  // of the (empty) result set, not the driver's affected-row count.
  it('reports the affected-row count of a write as rowCount', async () => {
    const results = await runStatements(
      'sqlite',
      { connectionString: dbPath },
      [`UPDATE t SET name = name WHERE id IN (1, 2);`, 'SELECT id FROM t WHERE id = 99;'],
      10
    );
    expect(results[0]).toMatchObject({ ok: true, columns: [], rows: [], rowCount: 2 });
    // A SELECT that found nothing still says 0, not the UPDATE's count.
    expect(results[1]).toMatchObject({ ok: true, rowCount: 0 });
  });

  it('reports the affected-row count on the positional path (pg, mysql2, mssql)', async () => {
    const create = vi.spyOn(ConnectionFactory, 'create').mockResolvedValue({} as never);
    const close = vi.spyOn(ConnectionFactory, 'close').mockResolvedValue(undefined);
    const positional = vi
      .spyOn(ConnectionFactory, 'executePositional')
      .mockReturnValue(Promise.resolve({ columns: [], rows: [] }) as never);
    const affected = vi.spyOn(ConnectionFactory, 'affectedRows').mockReturnValue(3);
    try {
      const results = await runStatements('postgres', {}, ['UPDATE t SET a = 1'], 10);
      expect(results[0]).toMatchObject({ ok: true, rowCount: 3 });
    } finally {
      for (const s of [create, close, positional, affected]) s.mockRestore();
    }
  });

  it('rejects paging a non-SELECT when offset > 0', async () => {
    const spy = vi.spyOn(ConnectionFactory, 'executeOnConnection');
    try {
      const results = await runStatements(
        'sqlite',
        { connectionString: dbPath },
        [`UPDATE t SET name = 'x' WHERE id = 1;`],
        10,
        undefined,
        10
      );
      expect(results[0]).toMatchObject({ ok: false });
      if (!results[0]!.ok) expect(results[0].error).toMatch(/non-SELECT/i);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('runs insert-returning CTE unwrapped (no page added)', async () => {
    // SQLite has no INSERT…RETURNING in CTE the same way PG does; assert wrap path is skipped.
    const spy = vi.spyOn(ConnectionFactory, 'executePositional').mockResolvedValueOnce({ columns: ['id'], rows: [[1]] });
    try {
      const sql =
        'WITH i AS (INSERT INTO t (id, name) VALUES (99, \'z\') RETURNING id) SELECT id FROM i';
      const results = await runStatements('sqlite', { connectionString: dbPath }, [sql], 10);
      expect(results[0]).toMatchObject({ ok: true, hasNext: false });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]![2])).toBe(sql);
    } finally {
      spy.mockRestore();
    }
  });

  it('reports a Redis statement error as itself, not as a failed page', async () => {
    // Redis pages with LIMIT/OFFSET on the statement, so there is no wrapper to blame.
    const create = vi.spyOn(ConnectionFactory, 'create').mockResolvedValue({} as never);
    const close = vi.spyOn(ConnectionFactory, 'close').mockResolvedValue(undefined);
    const positional = vi.spyOn(ConnectionFactory, 'executePositional').mockReturnValue(null as never);
    const message = 'Redis: Only `column = value` predicates joined by AND are supported on this store.';
    const exec = vi.spyOn(ConnectionFactory, 'executeOnConnection').mockRejectedValue(new Error(message));
    try {
      const results = await runStatements('redis', {}, ['SELECT * FROM users WHERE id > 1'], 200);
      expect(results[0]).toMatchObject({ ok: false, error: message });
      expect(String(exec.mock.calls[0]![2])).toBe('SELECT * FROM users WHERE id > 1 LIMIT 201 OFFSET 0');
    } finally {
      for (const s of [create, close, positional, exec]) s.mockRestore();
    }
  });

  /** Fails the page, and answers the EXPLAIN that follows. */
  const failPage = (probe: () => Promise<{ columns: string[]; rows: unknown[][] }>) =>
    vi.spyOn(ConnectionFactory, 'executePositional').mockRejectedValueOnce(new Error('page boom')).mockImplementationOnce(probe);
  const runOne = async (sql: string, offset = 0) =>
    (await runStatements('sqlite', { connectionString: dbPath }, [sql], 1, undefined, offset))[0]!;

  it('does not run the statement without its page when the page fails', async () => {
    const read = failPage(async () => ({ columns: [], rows: [] }));
    try {
      const result = await runOne('SELECT id FROM t;', 1);
      expect(result).toMatchObject({ ok: false, error: 'page boom' });
      expect(read.mock.calls.map((call) => call[2])).toEqual(['SELECT id FROM t\nLIMIT 2 OFFSET 1']);
    } finally {
      read.mockRestore();
    }
  });

  it('blames the statement, not the page, for an error while it runs', async () => {
    expect(await runOne("SELECT abs(-9223372036854775807 - id) FROM t")).toMatchObject({ ok: false, error: 'integer overflow' });
  });

  it('reports the statement error when the EXPLAIN probe fails', async () => {
    const read = failPage(async () => { throw new Error('no such table: COUPONS'); });
    try {
      expect(await runOne('SELECT * FROM COUPONS cou')).toMatchObject({ ok: false, error: 'no such table: COUPONS' });
      expect(read.mock.calls[1]![2]).toBe('EXPLAIN SELECT * FROM COUPONS cou');
    } finally {
      read.mockRestore();
    }
  });

  // 2026-12-29: each of these came back wrong, or as an error, from a real server.
  it('names no column itself, and keeps two of one name', async () => {
    expect(await runOne('SELECT a.id, b.id, 1+1, count(*) FROM t a JOIN t b ON b.id = a.id + 1 -- pairs')).toMatchObject({
      ok: true,
      columns: ['id', 'id', '1+1', 'count(*)'],
      rows: [[1, 2, 2, 2]],
    });
  });

  it('keeps an ID past 2^53, and changes only that row', async () => {
    const ids = ['9007199254740992', '9007199254740993'];
    const [, , updated, read] = await runStatements('sqlite', { connectionString: dbPath }, [
      'CREATE TABLE big (id INTEGER PRIMARY KEY, name TEXT)',
      `INSERT INTO big VALUES (${ids[0]}, 'near'), (${ids[1]}, 'this')`,
      'UPDATE big SET name = \'edited\' WHERE id = ?',
      'SELECT id, name FROM big ORDER BY id',
      'DROP TABLE big',
    ], 10, undefined, 0, [undefined, undefined, [ids[1]]] as never);
    expect(updated).toMatchObject({ ok: true, rowCount: 1 });
    expect(read).toMatchObject({ rows: [[ids[0], 'near'], [ids[1], 'edited']] });
  });

  it('pages inside the LIMIT the statement has', async () => {
    const page = (offset: number) => runOne('SELECT id FROM t ORDER BY id LIMIT 2', offset);
    expect(await page(0)).toMatchObject({ rows: [[1]], hasNext: true });
    expect(await page(1)).toMatchObject({ rows: [[2]], hasNext: false });
    expect(await page(2)).toMatchObject({ rows: [], hasNext: false });
  });

  it('skips to the page of a statement that takes no LIMIT of its own', async () => {
    expect(await runOne('VALUES (1), (2), (3)', 1)).toMatchObject({ rows: [[2]], hasNext: true });
  });
});

describe('pages the driver or the server reads another way', () => {
  const served = (...answers: (Error | { columns: string[]; rows: unknown[][] })[]) => {
    const spies = [
      vi.spyOn(ConnectionFactory, 'create').mockResolvedValue({} as never),
      vi.spyOn(ConnectionFactory, 'close').mockResolvedValue(undefined),
    ];
    const read = vi.spyOn(ConnectionFactory, 'executePositional');
    for (const answer of answers) read.mockImplementationOnce((async () => { if (answer instanceof Error) throw answer; return answer; }) as never);
    return { read, restore: () => [...spies, read].forEach((spy) => spy.mockRestore()) };
  };

  it('Oracle: lets the driver stop at the page when FETCH refuses two columns of one name', async () => {
    const { read, restore } = served(new Error('ORA-00918: column ambiguously specified'), { columns: ['ID', 'ID'], rows: [[1, 1], [2, 2], [3, 3]] });
    try {
      const [result] = await runStatements('oracle', {}, ['SELECT a.id, b.id FROM a JOIN b ON b.id = a.id'], 1, undefined, 1);
      expect(result).toMatchObject({ ok: true, rows: [[2, 2]], hasNext: true });
      expect(read.mock.calls.map((call) => [call[2], call[4]])).toEqual([
        ['SELECT a.id, b.id FROM a JOIN b ON b.id = a.id\nOFFSET 1 ROWS FETCH NEXT 2 ROWS ONLY', undefined],
        ['SELECT a.id, b.id FROM a JOIN b ON b.id = a.id', 3],
      ]);
    } finally {
      restore();
    }
  });

  it('SQL Server: names what the server left unnamed, and refuses a JSON text cut short', async () => {
    const { restore } = served({ columns: ['', 'n'], rows: [[2, 3]] }, { columns: ['JSON'], rows: [['x'.repeat(5_000_001)]] });
    try {
      const results = await runStatements('sqlserver', {}, ['SELECT 1+1, 3 AS n', 'SELECT name FROM t FOR JSON PATH'], 10);
      expect(results[0]).toMatchObject({ ok: true, columns: ['col_1', 'n'] });
      expect(results[1]).toMatchObject({ ok: false, error: expect.stringMatching(/longer than 5,000,000 characters/) });
    } finally {
      restore();
    }
  });
});

describe('the probe after a failed page wrap', () => {
  // Paging fails closed so nothing is read unbounded. The probe that explains
  // a failed wrap must not reopen that: these all ran in full under LIMIT 1.
  it.each([
    ['a join repeated a name', 'SELECT o.id, c.id FROM orders o JOIN customers c ON c.id = o.customer_id', 'mysql'],
    ['a LIMIT inside a subquery skipped it', 'SELECT * FROM (SELECT * FROM recent LIMIT 5) r JOIN events e ON e.rid = r.id', 'mysql'],
    ['the word in a string skipped it', "SELECT * FROM notes WHERE body = 'no limit'", 'postgres'],
  ])('plans rather than runs the statement when %s', (_label, sql, dialect) => {
    expect(syntaxProbeSql(sql, dialect)).toBe(`EXPLAIN ${sql}`);
  });

  it('has no probe where EXPLAIN is not the plain parse-and-plan', () => {
    expect(syntaxProbeSql('SELECT 1 FROM dual', 'oracle')).toBeNull();
    expect(syntaxProbeSql('SELECT 1', 'sqlserver')).toBeNull();
  });

  it('gets the database’s own words for a missing table, from a real EXPLAIN', async () => {
    const dbPath = join(tmpdir(), `fox-probe-test-${process.pid}.db`);
    // @ts-expect-error no type declarations for better-sqlite3
    const mod = (await import('better-sqlite3')) as { default: new (path: string) => { exec(sql: string): void; close(): void } };
    const db = new mod.default(dbPath);
    db.exec('CREATE TABLE present (id INTEGER);');
    db.close();
    // Only the wrap is made to fail; the probe reaches SQLite for real.
    const spy = vi.spyOn(ConnectionFactory, 'executePositional').mockRejectedValueOnce(new Error('page boom'));
    try {
      const results = await runStatements('sqlite', { connectionString: dbPath }, ['SELECT * FROM coupons'], 10, undefined, 0);
      expect(results[0]).toMatchObject({ ok: false });
      if (!results[0]!.ok) expect(results[0].error).toMatch(/no such table: coupons/);
      expect(String(spy.mock.calls[1]![2])).toBe('EXPLAIN SELECT * FROM coupons');
    } finally {
      spy.mockRestore();
      await ConnectionFactory.closeAll().catch(() => {});
      rmSync(dbPath, { force: true });
    }
  });
});

describe('shapePositional', () => {
  it('keeps every column when a join repeats a name', () => {
    // The defect this exists for: rows arrive keyed by column name, so a join
    // over four tables that each have `id` returned one `id` holding the last
    // table's value, and three columns vanished with no error. The row then
    // read as a single record while mixing values from different tables.
    const raw = {
      columns: ['id', 'total', 'id', 'name'],
      rows: [[701, '1048.50', 901, 'Ada Lovelace']],
    };
    const out = shapePositional(raw, 100);
    expect(out.columns).toEqual(['id', 'total', 'id', 'name']);
    expect(out.rows[0]).toEqual([701, '1048.50', 901, 'Ada Lovelace']);
  });

  it('names columns even when no rows came back', () => {
    // The name-keyed path derives columns from the rows, so an empty result had
    // no column names at all ("0 rows (column names unavailable)"). Field
    // metadata does not depend on there being rows.
    const out = shapePositional({ columns: ['id', 'name'], rows: [] }, 100);
    expect(out.columns).toEqual(['id', 'name']);
    expect(out.rowCount).toBe(0);
    expect(out.truncated).toBe(false);
  });

  it('truncates at maxRows and says so', () => {
    const rows = Array.from({ length: 5 }, (_, i) => [i]);
    const out = shapePositional({ columns: ['n'], rows }, 3);
    expect(out.rowCount).toBe(3);
    expect(out.truncated).toBe(true);
  });

  it('survives a driver that returned nothing usable', () => {
    const out = shapePositional({ columns: [], rows: [] }, 10);
    expect(out.columns).toEqual([]);
    expect(out.rows).toEqual([]);
  });
});
