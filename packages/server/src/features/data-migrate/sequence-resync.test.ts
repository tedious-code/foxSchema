/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { sequenceResyncSql } from './sequence-resync';

describe('sequenceResyncSql', () => {
  it.each(['postgres', 'yugabytedb', 'cockroachdb'])(
    'advances the sequence behind each column on %s, names bound or quoted',
    (dialect) => {
      const out = sequenceResyncSql(dialect, 'items', ['id'], 'demo_b');
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(out.statements).toHaveLength(1);
      const [s] = out.statements!;
      expect(s!.column).toBe('id');
      // pg_get_serial_sequence takes the table as identifier text and the
      // column as a plain name; both are bound, not spliced.
      expect(s!.params).toEqual(['"demo_b"."items"', 'id']);
      expect(s!.sql).toContain('pg_get_serial_sequence($1, $2)');
      expect(s!.sql).toContain('SELECT MAX("id") FROM "demo_b"."items"');
      // Never moves the sequence backwards: not below its last value, and for
      // a sequence never drawn from, not below its own start (START 1000 with
      // ids up to 500 stays at 1000; COALESCE(…, 0) moved it back to 500).
      expect(s!.sql).toContain('JOIN pg_catalog.pg_sequence q ON q.seqrelid = s.seq::regclass');
      expect(s!.sql).toContain(
        's.mx > COALESCE(pg_sequence_last_value(s.seq::regclass), q.seqstart - q.seqincrement)'
      );
      expect(s!.sql).not.toContain(', 0)');
    }
  );

  it('quotes a column name that would otherwise change the statement', () => {
    const out = sequenceResyncSql('postgres', 'public.items', ['id") FROM pg_user; --'], undefined);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.statements![0]!.sql).toContain('MAX("id"") FROM pg_user; --")');
  });

  it.each(['mysql', 'mariadb', 'tidb', 'sqlite', 'sqlserver', 'azuresql', 'clickhouse'])(
    'asks for nothing on %s, whose counter moves past a written value',
    (dialect) => {
      expect(sequenceResyncSql(dialect, 'items', ['id'])).toEqual({ ok: true, statements: undefined });
    }
  );

  it.each(['oracle', 'db2'])('says what to do by hand on %s', (dialect) => {
    const out = sequenceResyncSql(dialect, 'ITEMS', ['ID']);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.statements).toBeUndefined();
    expect(out.manual).toMatch(/ID/);
    expect(out.manual).toMatch(/past the highest/);
  });

  it('asks for nothing with no table or no columns, and refuses a bad name', () => {
    expect(sequenceResyncSql('postgres', ' ', ['id'])).toEqual({ ok: true, statements: undefined });
    expect(sequenceResyncSql('postgres', 'items', [])).toEqual({ ok: true, statements: undefined });
    expect(sequenceResyncSql('postgres', 'a.b.c.d', ['id']).ok).toBe(false);
    expect(sequenceResyncSql('postgres', 'items', ['']).ok).toBe(false);
  });
});
