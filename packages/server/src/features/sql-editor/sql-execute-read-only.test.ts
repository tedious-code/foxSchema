/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A read-only run (security audit 2026-12, P1): the database keeps the
 * session read-only around the caller's statements, and hands the connection
 * back as it found it — a pooled connection left read-only would fail the
 * next editor's UPDATE.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  log: [] as string[],
  fail: null as RegExp | null,
  failBegin: false,
}));

vi.mock('@foxschema/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('@foxschema/db')>();
  const adapter = {
    setCurrentSchema: async () => { fake.log.push('<setCurrentSchema>'); },
    beginTransaction: async () => {
      fake.log.push('<begin>');
      if (fake.failBegin) throw new Error('begin failed');
    },
    commitTransaction: async () => { fake.log.push('<commit>'); },
    rollbackTransaction: async () => { fake.log.push('<rollback>'); },
  };
  class FakeFactory {
    static async create(_d: string, _o: unknown, opts: { pooled?: boolean } = {}) {
      fake.log.push(opts.pooled === false ? '<open dedicated>' : '<borrow>');
      // pg's PoolClient and mysql2's PoolConnection: release(true) / destroy() discard it.
      return { release: (destroy?: boolean) => fake.log.push(destroy ? '<destroy>' : '<pool release>'), destroy: () => fake.log.push('<destroy>') };
    }
    static async close() { fake.log.push('<release>'); }
    static executePositional() { return null; }
    static transactionState() { return 'idle'; }
    static async executeOnConnection(_d: string, _c: unknown, sql: string) {
      fake.log.push(sql);
      if (fake.fail?.test(sql)) throw new Error('boom');
      return [];
    }
  }
  return { ...real, ConnectionFactory: FakeFactory, getAdapter: () => adapter };
});

import { readOnlySessionSql, runStatements } from './sql-execute.service';

const run = (dialect: string, statements: string[], opts: { transaction?: boolean; readOnly?: boolean } = {}) =>
  runStatements(dialect, {} as never, statements, 10, undefined, 0, [], undefined, false, opts.transaction ?? false, undefined, {
    readOnly: opts.readOnly ?? true,
  });

/** The statements the database got, without the paging wrap around the caller's. */
const sent = () => fake.log.map((s) => s.replace(/^SELECT \* FROM \((.*)\) AS fox_page.*$/s, '$1'));

beforeEach(() => {
  fake.log.length = 0;
  fake.fail = null;
  fake.failBegin = false;
});

describe('runStatements with readOnly', () => {
  it('PostgreSQL family: read-only by default for the run, then back to the server default', async () => {
    for (const dialect of ['postgres', 'cockroachdb', 'yugabytedb']) {
      fake.log.length = 0;
      await run(dialect, ['SELECT 1 AS a', 'SELECT 2 AS b']);
      expect(sent(), dialect).toEqual([
        '<borrow>',
        'SET default_transaction_read_only = on',
        'SELECT 1 AS a',
        // Again: a function SELECT 1 called may have turned it off.
        'SET default_transaction_read_only = on',
        'SELECT 2 AS b',
        'RESET default_transaction_read_only',
        '<release>',
      ]);
    }
  });

  it('MySQL and MariaDB: SET SESSION TRANSACTION READ ONLY, then back to the server default', async () => {
    // Not READ WRITE: on a server whose global transaction_read_only is ON that
    // would make the pooled connection read-write for the next borrower.
    for (const [dialect, reset] of [
      ['mysql', 'SET SESSION transaction_read_only = DEFAULT'],
      ['mariadb', 'SET SESSION tx_read_only = DEFAULT'],
    ]) {
      fake.log.length = 0;
      await run(dialect!, ['SELECT 1 AS a']);
      expect(sent(), dialect).toEqual(['<borrow>', 'SET SESSION TRANSACTION READ ONLY', 'SELECT 1 AS a', reset, '<release>']);
    }
  });

  it('MySQL family: falls back to the other variable name (MariaDB < 11.1, MySQL < 5.7.20)', async () => {
    fake.fail = /transaction_read_only = DEFAULT/;
    await run('mysql', ['SELECT 1 AS a']);
    expect(fake.log.slice(-3)).toEqual(['SET SESSION transaction_read_only = DEFAULT', 'SET SESSION tx_read_only = DEFAULT', '<release>']);
  });

  it('discards a pooled connection it could not put back, rather than pool it read-only', async () => {
    fake.fail = /^RESET/;
    await run('postgres', ['SELECT 1 AS a']);
    expect(fake.log.slice(-2)).toEqual(['RESET default_transaction_read_only', '<destroy>']);
    expect(fake.log).not.toContain('<release>');

    fake.log.length = 0;
    fake.fail = /_read_only = DEFAULT/;
    await run('mysql', ['SELECT 1 AS a']);
    expect(fake.log.at(-1)).toBe('<destroy>');
    expect(fake.log).not.toContain('<release>');
  });

  it('Oracle: one READ ONLY transaction for the run, rolled back', async () => {
    await run('oracle', ['SELECT 1 AS a FROM dual']);
    expect(fake.log[0]).toBe('<borrow>');
    expect(fake.log.slice(1, 3)).toEqual(['<begin>', 'SET TRANSACTION READ ONLY']);
    expect(fake.log.slice(-2)).toEqual(['<rollback>', '<release>']);
  });

  it('puts the session back even when a statement fails or the run throws', async () => {
    fake.fail = /^SELECT/;
    const results = await run('postgres', ['SELECT 1 AS a']);
    expect(results[0]?.ok).toBe(false);
    expect(fake.log.slice(-2)).toEqual(['RESET default_transaction_read_only', '<release>']);

    fake.log.length = 0;
    fake.fail = null;
    fake.failBegin = true;
    await expect(run('postgres', ['SELECT 1 AS a'], { transaction: true })).rejects.toThrow('begin failed');
    expect(fake.log.slice(-2)).toEqual(['RESET default_transaction_read_only', '<release>']);
  });

  it('stops rather than run a statement read-write when the session cannot be made read-only again', async () => {
    let sets = 0;
    fake.fail = /^SET default_transaction_read_only/;
    const original = fake.fail.test.bind(fake.fail);
    fake.fail.test = (sql: string) => original(sql) && ++sets > 1;
    const results = await run('postgres', ['SELECT 1 AS a', 'SELECT 2 AS b', 'SELECT 3 AS c']);
    expect(results.map((r) => r.ok)).toEqual([true, false]);
    expect(sent()).not.toContain('SELECT 2 AS b');
    expect(fake.log.slice(-2)).toEqual(['RESET default_transaction_read_only', '<release>']);
  });

  it('opens the One transaction inside the read-only session', async () => {
    await run('postgres', ['SELECT 1 AS a'], { transaction: true });
    expect(sent()).toEqual([
      '<borrow>',
      'SET default_transaction_read_only = on',
      '<begin>',
      'SELECT 1 AS a',
      '<commit>',
      'RESET default_transaction_read_only',
      '<release>',
    ]);
  });

  it('sends nothing extra without readOnly, or where the engine has no read-only session', async () => {
    await run('postgres', ['SELECT 1 AS a'], { readOnly: false });
    expect(sent()).toEqual(['<borrow>', 'SELECT 1 AS a', '<release>']);
    for (const dialect of ['sqlserver', 'azuresql', 'db2', 'tidb', 'clickhouse', 'sqlite', 'duckdb', 'redshift', 'redis', 'mongodb']) {
      expect(readOnlySessionSql(dialect), dialect).toBeNull();
    }
  });
});
