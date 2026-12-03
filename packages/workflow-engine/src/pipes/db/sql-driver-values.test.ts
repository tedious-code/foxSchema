/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the SQL pipes ask each driver for, and how dates travel between
 * databases. Against live databases, a PostgreSQL → MySQL → PostgreSQL copy
 * lost timestamp microseconds, rounded a BIGINT past 2^53, and stored
 * `timestamptz` values in the engine host's local time. Live runs prove the
 * outcome; this pins the options and conversions that produce it, offline.
 */
import { describe, expect, it, vi } from 'vitest';
import { faithfulQuery } from './sql.js';
import { mysqlParam, mysqlTemporalTypeCast, postgresParam, SqlTemporal, sqlTemporal } from './temporal-values.js';

const postgres = { query: vi.fn() };
const mysql = { query: vi.fn() };
const other = { query: vi.fn(async () => [{ ok: 1 }]) };
const db = {
  getAdapter: (dialect: string) => ({ postgres, redshift: {}, mysql })[dialect] ?? other,
} as never;

describe('faithfulQuery', () => {
  it('reads PostgreSQL dates and timestamps as exact values, per query', async () => {
    const handle = { query: vi.fn(async () => ({ rows: [{ id: 1 }] })) };
    const query = await faithfulQuery(db, postgres as never, handle);
    const read = sqlTemporal('2026-01-02 03:04:06.123456+00', 'timestamptz');
    expect(await query('SELECT $1, $2', [read, 1])).toEqual([{ id: 1 }]);
    const config = (handle.query.mock.calls[0] as unknown[])[0] as {
      text: string;
      values: unknown[];
      types: { getTypeParser(oid: number): (v: string) => unknown };
    };
    // A value read from PostgreSQL goes back as the text it came as.
    expect(config).toMatchObject({ text: 'SELECT $1, $2', values: ['2026-01-02 03:04:06.123456+00', 1] });
    const parsed = config.types.getTypeParser(1184)('2026-01-02 03:04:06.123456+00') as SqlTemporal;
    expect(parsed).toBeInstanceOf(Date);
    expect(parsed.text).toBe('2026-01-02 03:04:06.123456+00');
    expect(parsed.toISOString()).toBe('2026-01-02T03:04:06.123Z');
    // Everything else is pg's own parser: int4 still parses to a number.
    expect(config.types.getTypeParser(23)('42')).toBe(42);
  });

  it('asks mysql2 for big numbers as text past 2^53 and exact temporal values', async () => {
    const handle = { query: vi.fn(async () => [[{ big: '9007199254740995' }], []]) };
    const query = await faithfulQuery(db, mysql as never, handle);
    expect(await query('SELECT ?', [1])).toEqual([{ big: '9007199254740995' }]);
    expect((handle.query.mock.calls[0] as unknown[])[0]).toEqual({
      sql: 'SELECT ?',
      values: [1],
      supportBigNumbers: true,
      typeCast: mysqlTemporalTypeCast,
    });
  });

  it('returns no rows for a MySQL write, whose result is a header not rows', async () => {
    const handle = { query: vi.fn(async () => [{ affectedRows: 2 }, undefined]) };
    expect(await (await faithfulQuery(db, mysql as never, handle))('INSERT', [])).toEqual([]);
  });

  it('leaves every other dialect to its adapter', async () => {
    expect(await (await faithfulQuery(db, other as never, {} as never))('SELECT 1', [])).toEqual([{ ok: 1 }]);
  });
});

describe('dates between databases', () => {
  it('writes a PostgreSQL instant to MySQL in UTC, microseconds kept', () => {
    expect(mysqlParam(sqlTemporal('2026-01-02 03:04:06.123456+00', 'timestamptz'))).toBe('2026-01-02 03:04:06.123456');
    expect(mysqlParam(sqlTemporal('2026-01-02 08:34:06.5+05:30', 'timestamptz'))).toBe('2026-01-02 03:04:06.5');
    expect(mysqlParam(sqlTemporal('1969-12-31 23:59:59.999999-01', 'timestamptz'))).toBe('1970-01-01 00:59:59.999999');
  });

  it('writes wall-clock dates and timestamps as the text they are, never shifted', () => {
    expect(mysqlParam(sqlTemporal('2026-02-28', 'date'))).toBe('2026-02-28');
    expect(mysqlParam(sqlTemporal('2026-01-02 03:04:05.654321', 'timestamp'))).toBe('2026-01-02 03:04:05.654321');
    expect(postgresParam(sqlTemporal('2026-01-02 03:04:05.654000', 'timestamp'))).toBe('2026-01-02 03:04:05.654000');
  });

  it('writes any other date to MySQL in UTC rather than the host time zone', () => {
    expect(mysqlParam(new Date('2026-01-02T03:04:06.120Z'))).toBe('2026-01-02 03:04:06.120');
    expect(mysqlParam('2026-01-02 03:04:06+00')).toBe('2026-01-02 03:04:06+00');
  });

  it('keeps text no Date can hold as text', () => {
    expect(sqlTemporal('infinity', 'timestamptz')).toBe('infinity');
    expect(sqlTemporal('0000-00-00 00:00:00', 'timestamp')).toBe('0000-00-00 00:00:00');
    expect(sqlTemporal('2026-01-02 BC', 'date')).toBe('2026-01-02 BC');
  });

  it('reads MySQL dates and timestamps through typeCast, other columns through the driver', () => {
    const next = vi.fn(() => 7);
    const cast = mysqlTemporalTypeCast({ type: 'DATETIME', string: () => '2026-01-02 03:04:05.654000' }, next) as SqlTemporal;
    expect(cast.text).toBe('2026-01-02 03:04:05.654000');
    expect(mysqlTemporalTypeCast({ type: 'LONGLONG', string: () => '1' }, next)).toBe(7);
    expect(mysqlTemporalTypeCast({ type: 'DATE', string: () => null }, next)).toBeNull();
  });
});
