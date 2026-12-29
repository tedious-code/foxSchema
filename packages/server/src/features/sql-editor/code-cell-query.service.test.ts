import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionFactory } from '@foxschema/db';
import { MAX_CELL_QUERY_ROWS } from './code-cell-bridge.service';
import {
  makeBeamCellQueryRunner,
  makeCellQueryRunner,
  objectRowsFromPositional,
} from './code-cell-query.service';
import type { Permission } from '@foxschema/shared';
import type { CellQueryRunner } from './code-cell-execute.service';

vi.mock('@foxschema/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@foxschema/db')>();
  return {
    ...actual,
    ConnectionFactory: {
      create: vi.fn(async () => ({})),
      close: vi.fn(async () => {}),
      // Default: no positional — fall back to name-keyed rows (SQLite-like).
      executePositional: vi.fn(() => null),
      transactionState: vi.fn(() => 'unknown'),
      executeOnConnection: vi.fn(async () => [{ ok: 1 }]),
    },
  };
});

const resolved = { dialect: 'postgres', option: {} as never };
/** An editor: data + schema power, but explicitly not GRANT. */
const editor = new Set<Permission>(['editor.dml', 'editor.ddl']);
const runnerFor = (perms: Set<Permission>, allowWrites = true) =>
  makeCellQueryRunner(resolved, { allowWrites, can: (p) => perms.has(p) });

beforeEach(() => {
  vi.mocked(ConnectionFactory.create).mockReset().mockResolvedValue({});
  vi.mocked(ConnectionFactory.close).mockReset().mockResolvedValue(undefined);
  vi.mocked(ConnectionFactory.executePositional).mockReset().mockReturnValue(null);
  vi.mocked(ConnectionFactory.executeOnConnection).mockReset().mockResolvedValue([{ ok: 1 }] as never);
});

describe('objectRowsFromPositional', () => {
  it('zips unique columns into objects cells already consume', () => {
    expect(
      objectRowsFromPositional(
        ['id', 'name'],
        [
          [1, 'Ada'],
          [2, 'Bob'],
        ]
      )
    ).toEqual([
      { id: 1, name: 'Ada' },
      { id: 2, name: 'Bob' },
    ]);
  });

  it('fails closed when a join would collapse duplicate names into one key', () => {
    // orders.id and customers.id both arrive as "id". Packing into an object
    // would keep only the last — the exact silent Beam-copy corruption this
    // guards against.
    expect(() =>
      objectRowsFromPositional(
        ['id', 'email', 'id', 'name'],
        [[7, 'ada@example.com', 1, 'Ada']]
      )
    ).toThrow(/duplicate column names \(id\)/);
  });

  it('lists every colliding name once', () => {
    expect(() =>
      objectRowsFromPositional(['id', 'name', 'id', 'name'], [[1, 'a', 2, 'b']])
    ).toThrow(/duplicate column names \(id, name\)/);
  });
});

describe('code cell bridge permission policy', () => {
  it('allows reads regardless of permissions', async () => {
    await expect(runnerFor(new Set(), false)('SELECT 1', [])).resolves.toEqual([{ ok: 1 }]);
  });

  it('lets an editor run data and schema changes', async () => {
    await expect(runnerFor(editor)('INSERT INTO t VALUES (1)', [])).resolves.toBeTruthy();
    await expect(runnerFor(editor)('CREATE TABLE t (a int)', [])).resolves.toBeTruthy();
  });

  it('blocks GRANT from an editor even when writes are allowed', async () => {
    // The escalation Bugbot found: allowWrites used to be a blanket pass, so a
    // cell could hand its own account privileges it was never granted.
    await expect(runnerFor(editor)('GRANT ALL ON t TO bob', [])).rejects.toThrow(
      /editor\.grant/
    );
  });

  it('allows GRANT once the caller actually has editor.grant', async () => {
    const owner = new Set<Permission>([...editor, 'editor.grant']);
    await expect(runnerFor(owner)('GRANT ALL ON t TO bob', [])).resolves.toBeTruthy();
  });

  it('blocks a dml-only caller from schema changes', async () => {
    const dmlOnly = new Set<Permission>(['editor.dml']);
    await expect(runnerFor(dmlOnly)('DROP TABLE t', [])).rejects.toThrow(/editor\.ddl/);
  });

  it('Safe mode still blocks writes before permissions are consulted', async () => {
    const owner = new Set<Permission>([...editor, 'editor.grant']);
    await expect(runnerFor(owner, false)('DELETE FROM t', [])).rejects.toThrow(/Safe mode/);
  });

  it('fails closed on an unrecognized verb', async () => {
    await expect(runnerFor(new Set<Permission>(['editor.dml']))('FLASHBACK TABLE t', [])).rejects.toThrow(
      /editor\.ddl/
    );
  });

  it('does not let a leading SELECT authorize a batched write or GRANT', async () => {
    await expect(runnerFor(editor, false)('SELECT 1; DELETE FROM t', [])).rejects.toThrow(/Safe mode/);
    await expect(runnerFor(editor)('SELECT 1; GRANT ALL ON t TO bob', [])).rejects.toThrow(/editor\.grant/);
  });

  it('blocks a leading-semicolon write that used to classify as a read', async () => {
    await expect(runnerFor(new Set(), false)('; DELETE FROM t', [])).rejects.toThrow(/Safe mode/);
  });

  it('reads the statement as the connection dialect does', async () => {
    // PostgreSQL: the backslash is a plain character, so the DROP is outside the string.
    const dmlOnly = new Set<Permission>(['editor.dml']);
    await expect(runnerFor(dmlOnly)("SELECT 'a\\'; DROP TABLE t; --'", [])).rejects.toThrow(/editor\.ddl/);
  });

  it('prices the SQL inside a code fence, which the database runs', async () => {
    // `-- @node` / `-- @end` are comments to the database, not a nested cell.
    await expect(runnerFor(new Set(), false)('-- @node\nDROP TABLE t\n-- @end', [])).rejects.toThrow(/Safe mode/);
    const dmlOnly = new Set<Permission>(['editor.dml']);
    await expect(runnerFor(dmlOnly)('-- @node\nDROP TABLE t\n-- @end', [])).rejects.toThrow(/editor\.ddl/);
  });

  it('blocks parenthesized PRAGMA assignments', async () => {
    await expect(runnerFor(new Set(), false)('PRAGMA user_version(123)', [])).rejects.toThrow(/Safe mode/);
  });

  it('fails closed when a bridged SELECT exceeds MAX_CELL_QUERY_ROWS', async () => {
    const many = Array.from({ length: MAX_CELL_QUERY_ROWS + 1 }, (_, i) => ({ id: i }));
    vi.mocked(ConnectionFactory.executeOnConnection).mockResolvedValueOnce(many as never);
    await expect(runnerFor(new Set(), false)('SELECT id FROM t', [])).rejects.toThrow(
      /refuses more than/
    );
  });

  it('prefers positional rows and refuses a join that would collapse columns', async () => {
    vi.mocked(ConnectionFactory.executePositional).mockReturnValueOnce(
      Promise.resolve({
        columns: ['id', 'email', 'id', 'name'],
        rows: [[7, 'ada@example.com', 1, 'Ada']],
      }) as never
    );
    await expect(
      runnerFor(new Set(), false)(
        'SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id',
        []
      )
    ).rejects.toThrow(/duplicate column names \(id\)/);
    // Name-keyed path must not have been used as a silent fallback.
    expect(ConnectionFactory.executeOnConnection).not.toHaveBeenCalled();
  });

  it('hands unique positional columns through as objects', async () => {
    vi.mocked(ConnectionFactory.executePositional).mockReturnValueOnce(
      Promise.resolve({
        columns: ['order_id', 'customer_id', 'email'],
        rows: [[7, 1, 'ada@example.com']],
      }) as never
    );
    await expect(
      runnerFor(new Set(), false)(
        'SELECT o.id AS order_id, c.id AS customer_id, c.email FROM orders o JOIN customers c ON c.id = o.customer_id',
        []
      )
    ).resolves.toEqual([{ order_id: 7, customer_id: 1, email: 'ada@example.com' }]);
  });

  it('releases the connection after a positional query', async () => {
    vi.mocked(ConnectionFactory.executePositional).mockReturnValueOnce(
      Promise.resolve({ columns: ['n'], rows: [[1]] }) as never
    );
    await runnerFor(new Set(), false)('SELECT 1 AS n', []);
    expect(ConnectionFactory.create).toHaveBeenCalled();
    expect(ConnectionFactory.close).toHaveBeenCalled();
  });

  it('rejects immediately without opening a connection when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('already cancelled'));
    const run = runnerFor(new Set(), false) as (
      text: string,
      params: unknown[],
      alias?: string,
      signal?: AbortSignal
    ) => Promise<Record<string, unknown>[]>;
    await expect(run('SELECT 1', [], undefined, controller.signal)).rejects.toThrow(
      /already cancelled/
    );
    expect(ConnectionFactory.create).not.toHaveBeenCalled();
  });

  it('closes a late-arriving connection if aborted while ConnectionFactory.create is pending', async () => {
    let resolveConn!: (conn: object) => void;
    const fakeConn = { id: 'late-conn' };
    vi.mocked(ConnectionFactory.create).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveConn = resolve;
      }) as never
    );
    const controller = new AbortController();
    const run = runnerFor(new Set(), false) as (
      text: string,
      params: unknown[],
      alias?: string,
      signal?: AbortSignal
    ) => Promise<Record<string, unknown>[]>;
    const pending = run('SELECT 1', [], undefined, controller.signal);
    controller.abort(new Error('client closed'));
    await expect(pending).rejects.toThrow(/client closed/);

    // Connection finishes opening after abort: must be closed immediately, not leaked.
    resolveConn(fakeConn);
    await new Promise((r) => setImmediate(r));
    expect(ConnectionFactory.close).toHaveBeenCalledWith('postgres', fakeConn);
  });

  it('destroys a pg client stream and discards it from the pool on abort without double-releasing', async () => {
    const streamDestroy = vi.fn();
    const clientRelease = vi.fn();
    const pgClient = {
      connection: { stream: { destroy: streamDestroy } },
      release: clientRelease,
    };
    vi.mocked(ConnectionFactory.create).mockResolvedValueOnce(pgClient as never);
    let rejectQuery!: (err: Error) => void;
    vi.mocked(ConnectionFactory.executeOnConnection).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectQuery = reject;
      }) as never
    );

    const controller = new AbortController();
    const run = runnerFor(new Set(), false) as (
      text: string,
      params: unknown[],
      alias?: string,
      signal?: AbortSignal
    ) => Promise<Record<string, unknown>[]>;
    const pending = run('SELECT pg_sleep(60)', [], undefined, controller.signal);
    await new Promise((r) => setImmediate(r));

    controller.abort(new Error('timeout'));
    await expect(pending).rejects.toThrow(/timeout/);
    expect(streamDestroy).toHaveBeenCalledTimes(1);
    expect(clientRelease).toHaveBeenCalledWith(true);
    // Must not call ConnectionFactory.close again (which would double-release in pg-pool).
    expect(ConnectionFactory.close).not.toHaveBeenCalled();

    // Late socket teardown rejection from the driver must not surface as unhandledRejection.
    rejectQuery(new Error('Connection terminated'));
    await new Promise((r) => setImmediate(r));
  });

  it('destroys a mysql2 connection on abort without double-releasing', async () => {
    const destroy = vi.fn();
    const mysqlConn = { destroy };
    vi.mocked(ConnectionFactory.create).mockResolvedValueOnce(mysqlConn as never);
    vi.mocked(ConnectionFactory.executeOnConnection).mockReturnValueOnce(
      new Promise(() => {}) as never
    );

    const controller = new AbortController();
    const run = makeCellQueryRunner(
      { dialect: 'mysql', option: {} as never },
      { allowWrites: false, can: () => false }
    );
    const pending = run('SELECT SLEEP(60)', [], undefined, controller.signal);
    await new Promise((r) => setImmediate(r));

    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(ConnectionFactory.close).not.toHaveBeenCalled();
  });

  it('does not call destroy() on a non-MySQL cached client (e.g. redis) on abort', async () => {
    const destroy = vi.fn();
    const redisClient = { destroy };
    vi.mocked(ConnectionFactory.create).mockResolvedValueOnce(redisClient as never);
    vi.mocked(ConnectionFactory.executeOnConnection).mockReturnValueOnce(
      new Promise(() => {}) as never
    );

    const controller = new AbortController();
    const run = makeCellQueryRunner(
      { dialect: 'redis', option: {} as never },
      { allowWrites: false, can: () => false }
    );
    const pending = run('SELECT * FROM keys', [], undefined, controller.signal);
    await new Promise((r) => setImmediate(r));

    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow(/cancelled/);
    // Shared cached clients like node-redis must never be destroyed on query abort.
    expect(destroy).not.toHaveBeenCalled();
    expect(ConnectionFactory.close).toHaveBeenCalledTimes(1);
    expect(ConnectionFactory.close).toHaveBeenCalledWith('redis', redisClient);
  });

  it('defers Oracle ConnectionFactory.close() until breakExecution() and the query settle', async () => {
    let resolveBreak!: () => void;
    const breakExecution = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveBreak = resolve;
        })
    );
    const oracleHandle = { _type: 'pool', conn: { breakExecution } };
    vi.mocked(ConnectionFactory.create).mockResolvedValueOnce(oracleHandle as never);

    let rejectQuery!: (err: Error) => void;
    vi.mocked(ConnectionFactory.executeOnConnection).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectQuery = reject;
      }) as never
    );

    const controller = new AbortController();
    const run = makeCellQueryRunner(
      { dialect: 'oracle', option: {} as never },
      { allowWrites: false, can: () => false }
    );
    const pending = run('SELECT 1 FROM DUAL', [], undefined, controller.signal);
    await new Promise((r) => setImmediate(r));

    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(breakExecution).toHaveBeenCalledTimes(1);
    // Must not race close() while breakExecution() and execute() are still active.
    expect(ConnectionFactory.close).not.toHaveBeenCalled();

    resolveBreak();
    await new Promise((r) => setImmediate(r));
    // Still waiting for the in-flight query promise to settle.
    expect(ConnectionFactory.close).not.toHaveBeenCalled();

    rejectQuery(new Error('ORA-01013: user requested cancel of current operation'));
    await new Promise((r) => setImmediate(r));
    expect(ConnectionFactory.close).toHaveBeenCalledTimes(1);
    expect(ConnectionFactory.close).toHaveBeenCalledWith('oracle', oracleHandle);
  });

  it('closes a generic connection on abort when query is still pending', async () => {
    const genericConn = { id: 'sqlite-like' };
    vi.mocked(ConnectionFactory.create).mockResolvedValueOnce(genericConn as never);
    vi.mocked(ConnectionFactory.executeOnConnection).mockReturnValueOnce(
      new Promise(() => {}) as never
    );

    const controller = new AbortController();
    const run = runnerFor(new Set(), false) as (
      text: string,
      params: unknown[],
      alias?: string,
      signal?: AbortSignal
    ) => Promise<Record<string, unknown>[]>;
    const pending = run('SELECT 1', [], undefined, controller.signal);
    await new Promise((r) => setImmediate(r));

    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(ConnectionFactory.close).toHaveBeenCalledTimes(1);
    expect(ConnectionFactory.close).toHaveBeenCalledWith('postgres', genericConn);
  });
});

describe('makeBeamCellQueryRunner', () => {
  const stub = (label: string): CellQueryRunner =>
    async (text, params, alias) => [{ label, text, params, alias }];

  it('routes by alias and falls back to the default', async () => {
    const byAlias = new Map<string, CellQueryRunner>([
      ['source', stub('src')],
      ['target', stub('tgt')],
    ]);
    const run = makeBeamCellQueryRunner(byAlias, 'source');
    await expect(run('SELECT 1', [], 'target')).resolves.toEqual([
      { label: 'tgt', text: 'SELECT 1', params: [], alias: 'target' },
    ]);
    await expect(run('SELECT 2', [9])).resolves.toEqual([
      { label: 'src', text: 'SELECT 2', params: [9], alias: 'source' },
    ]);
  });

  it('forwards AbortSignal to the target alias runner', async () => {
    let seenSignal: AbortSignal | undefined;
    const byAlias = new Map<string, CellQueryRunner>([
      [
        'source',
        (async (_text: string, _params: unknown[], _alias?: string, signal?: AbortSignal) => {
          seenSignal = signal;
          return [{ ok: 1 }];
        }) as CellQueryRunner,
      ],
    ]);
    const run = makeBeamCellQueryRunner(byAlias, 'source') as (
      text: string,
      params: unknown[],
      alias?: string,
      signal?: AbortSignal
    ) => Promise<Record<string, unknown>[]>;
    const controller = new AbortController();
    await run('SELECT 1', [], 'source', controller.signal);
    expect(seenSignal).toBe(controller.signal);
  });

  it('fails closed on missing or unknown aliases', async () => {
    const byAlias = new Map<string, CellQueryRunner>([['source', stub('src')]]);
    const noDefault = makeBeamCellQueryRunner(byAlias);
    await expect(noDefault('SELECT 1', [])).rejects.toThrow(/missing alias/i);
    const withDefault = makeBeamCellQueryRunner(byAlias, 'source');
    await expect(withDefault('SELECT 1', [], 'warehouse')).rejects.toThrow(
      /Unknown Server Beam alias "warehouse"/
    );
  });
});

// P0-9 (2026-12-07): every sql`…` call borrows a pooled connection and
// returns it. A cell's `BEGIN` therefore went back to the pool with its
// transaction open, for the next caller, and its COMMIT ran somewhere else.
describe('makeCellQueryRunner transaction control', () => {
  it.each(['BEGIN', 'START TRANSACTION', 'COMMIT', 'ROLLBACK', 'BEGIN; UPDATE t SET a = 1'])(
    'refuses %s before borrowing a connection',
    async (sql) => {
      await expect(runnerFor(editor)(sql, [])).rejects.toThrow(/own connection/);
      expect(ConnectionFactory.create).not.toHaveBeenCalled();
    },
  );
});

describe('code cells of a caller who may only read run in a read-only session (security audit 2026-12)', () => {
  const readOnlyRunner = (dialect = 'postgres') =>
    makeCellQueryRunner({ dialect, option: {} as never }, { allowWrites: false, can: () => false, readOnly: true });
  const sent = () => vi.mocked(ConnectionFactory.executeOnConnection).mock.calls.map((c) => c[2]);

  it('sets the session read-only around the cell’s statement and puts it back', async () => {
    await readOnlyRunner()('SELECT 1', []);
    expect(sent()).toEqual(['SET default_transaction_read_only = on', `SELECT 1\nLIMIT ${MAX_CELL_QUERY_ROWS + 1}`, 'RESET default_transaction_read_only']);
    expect(ConnectionFactory.close).toHaveBeenCalledTimes(1);
  });

  it('discards the connection instead of pooling it when the reset fails', async () => {
    const release = vi.fn();
    vi.mocked(ConnectionFactory.create).mockResolvedValue({ release } as never);
    vi.mocked(ConnectionFactory.executeOnConnection).mockImplementation(async (_d, _c, sql) => {
      if (/^RESET/.test(sql)) throw new Error('reset failed');
      return [{ ok: 1 }] as never;
    });
    await readOnlyRunner()('SELECT 1', []);
    expect(release).toHaveBeenCalledWith(true);
    expect(ConnectionFactory.close).not.toHaveBeenCalled();
  });

  it('sends nothing extra for a caller who may write', async () => {
    await runnerFor(editor)('SELECT 1', []);
    expect(sent()).toEqual([`SELECT 1\nLIMIT ${MAX_CELL_QUERY_ROWS + 1}`]);
  });
});

describe('a forgotten LIMIT', () => {
  const sent = () => vi.mocked(ConnectionFactory.executeOnConnection).mock.calls.map((c) => c[2]);
  const read = (dialect: string) => makeCellQueryRunner({ dialect, option: {} as never }, { allowWrites: false, can: () => false });
  const max = MAX_CELL_QUERY_ROWS + 1;

  it.each([
    ['postgres', 'SELECT id FROM t -- all', `SELECT id FROM t\nLIMIT ${max}`],
    ['postgres', 'SELECT id FROM t; -- all', `SELECT id FROM t\nLIMIT ${max}`],
    ['oracle', 'SELECT id FROM t;', `SELECT id FROM t\nFETCH FIRST ${max} ROWS ONLY`],
    ['sqlserver', 'SELECT id FROM t', `SELECT id FROM t\nORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT ${max} ROWS ONLY`],
    ['sqlserver', 'SELECT id FROM t ORDER BY id', `SELECT id FROM t ORDER BY id\nOFFSET 0 ROWS FETCH NEXT ${max} ROWS ONLY`],
    ['mysql', 'SELECT id FROM t LIMIT 5', 'SELECT id FROM t LIMIT 5'],
  ])('on %s the database stops at the cap: %s', async (dialect, sql, expected) => {
    await read(dialect)(sql, []);
    expect(sent()).toEqual([expected]);
  });

  it('is not read a second time, without a limit, once it is refused', async () => {
    vi.mocked(ConnectionFactory.executeOnConnection).mockResolvedValue(Array.from({ length: max }, () => ({ id: 1 })) as never);
    await expect(read('postgres')('SELECT id FROM t', [])).rejects.toThrow(/too many rows/);
    expect(sent()).toHaveLength(1);
  });

  it('runs a statement that takes no limit as it was written', async () => {
    vi.mocked(ConnectionFactory.executeOnConnection).mockRejectedValueOnce(new Error('syntax error near OFFSET'));
    await expect(read('sqlserver')('SELECT 1 AS a UNION SELECT 2', [])).resolves.toEqual([{ ok: 1 }]);
    expect(sent()[1]).toBe('SELECT 1 AS a UNION SELECT 2');
  });
});

describe('a result past the size limit', () => {
  it('is refused, not cut, and not run again without the row limit', async () => {
    vi.mocked(ConnectionFactory.executePositional).mockImplementation((_dialect, _connection, _sql, _params, _maxRows, budget) => {
      budget!.take(['x'.repeat(100 * 1024 * 1024)]);
      return Promise.resolve({ columns: ['v'], rows: [] });
    });
    await expect(runnerFor(editor)('SELECT v FROM t', [])).rejects.toThrow('more than 64 MB');
    expect(ConnectionFactory.executePositional).toHaveBeenCalledTimes(1);
  });
});
