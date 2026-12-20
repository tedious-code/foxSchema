/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Moving a destination's id sequence past the ids a data migrate wrote.
 *
 * An INSERT that names its id does not touch the sequence behind the column.
 * On Postgres a SERIAL id is always written that way (it is not an identity
 * column, so "Include identity" off does not strip it), and an identity column
 * is when Include identity is on. The migrate succeeds; the application's next
 * plain INSERT then draws an id that is already taken and fails with a
 * duplicate key. Seen live on the 2026-12-07 walk, reproduced on Postgres and
 * CockroachDB.
 *
 * MySQL, MariaDB, TiDB, SQLite and SQL Server move their counter up to a
 * written value themselves, so nothing is needed there. Oracle and Db2 would
 * need DDL (`… START WITH LIMIT VALUE`, `… RESTART WITH`) and, on Oracle, a
 * column the provider reports as ALWAYS whatever it is; those get a sentence
 * telling the user what to do instead of a statement.
 *
 * Like identity-session.ts, the client names a table and its columns and
 * nothing more: `/data-migrate/execute` admits only DML from the client, so the
 * statement is built here.
 */
import { identityInsertSupport, qualifiedNameParts, quoteSqlIdentifier } from '@foxschema/sql';

/** One statement per sequence-backed column. */
export interface SequenceResyncStatement {
  column: string;
  sql: string;
  params: unknown[];
}

/** What to do after the ops: statements to run, or a sentence for the user. */
export interface DataMigrateSequenceResync {
  statements?: SequenceResyncStatement[];
  /** Shown as a warning when the destination's counter has to be moved by hand. */
  manual?: string;
}

export type SequenceResyncResult =
  | ({ ok: true } & DataMigrateSequenceResync)
  | { ok: false; error: string };

/** Engines with `pg_get_serial_sequence`, `setval` and `pg_sequence_last_value`. */
const PG_SEQUENCES = new Set(['postgres', 'yugabytedb', 'cockroachdb']);

const MAX_NAME_PARTS = 3;
/** More than any table has sequences; bounds what a client can ask for. */
export const MAX_RESYNC_COLUMNS = 16;

export function sequenceResyncSql(
  dialect: string,
  tableName: string,
  columns: readonly string[],
  /** The connection's schema; qualifies a bare table name, as identity-session.ts does. */
  schema?: string
): SequenceResyncResult {
  const wanted = tableName.trim();
  if (!wanted || columns.length === 0) return { ok: true, statements: undefined };
  if (columns.length > MAX_RESYNC_COLUMNS || columns.some((c) => typeof c !== 'string' || !c.trim())) {
    return { ok: false, error: 'sequenceResync.columns must name the columns.' };
  }
  const parts = qualifiedNameParts(wanted);
  if (parts.length === 0 || parts.length > MAX_NAME_PARTS) {
    return { ok: false, error: 'sequenceResync.table must name a table.' };
  }
  const key = dialect.toLowerCase();

  if (!PG_SEQUENCES.has(key)) {
    if (!identityInsertSupport(key).resyncSequence) return { ok: true, statements: undefined };
    return {
      ok: true,
      statements: undefined,
      manual:
        `${dialect} keeps the identity counter behind ${columns.join(', ')} where it was when an id is ` +
        'written explicitly, so its next generated id will collide with a row this migrate inserted. ' +
        'Advance it past the highest id before the next plain INSERT.',
    };
  }

  const typedSchema = schema?.trim() ?? '';
  const qualified = parts.length === 1 && typedSchema ? [typedSchema, ...parts] : parts;
  const table = qualified.map((p) => quoteSqlIdentifier(p, key)).join('.');
  const statements = columns.map((column): SequenceResyncStatement => ({
    column,
    // pg_get_serial_sequence reads its first argument as (possibly quoted)
    // identifier text and its second as a plain column name; both are bound.
    // A column with no sequence (CockroachDB's unique_rowid() SERIAL) gives
    // NULL and the statement does nothing.
    //
    // It never moves a sequence back. pg_sequence_last_value is NULL for a
    // sequence never drawn from, so the floor is then the sequence's own start
    // (the value before its first nextval): START 1000 with ids up to 500
    // stays at 1000. Verified on Postgres and CockroachDB, both of which have
    // pg_catalog.pg_sequence and pg_sequence_last_value.
    sql:
      'SELECT setval(s.seq, s.mx) FROM (' +
      `SELECT pg_get_serial_sequence($1, $2) AS seq, (SELECT MAX(${quoteSqlIdentifier(column, key)}) FROM ${table}) AS mx` +
      ') AS s JOIN pg_catalog.pg_sequence q ON q.seqrelid = s.seq::regclass ' +
      'WHERE s.seq IS NOT NULL AND s.mx IS NOT NULL ' +
      'AND s.mx > COALESCE(pg_sequence_last_value(s.seq::regclass), q.seqstart - q.seqincrement)',
    params: [table, column],
  }));
  return { ok: true, statements };
}
