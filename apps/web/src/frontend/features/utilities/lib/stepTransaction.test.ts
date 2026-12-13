import { describe, expect, it } from 'vitest';
import { stepStatements } from './stepTransaction';

describe('stepStatements', () => {
  it('runs a BEGIN … COMMIT step inside the server’s transaction instead', () => {
    expect(stepStatements(['BEGIN;', 'ALTER TABLE t ALTER COLUMN c TYPE text;', 'COMMIT;'], 'postgres')).toEqual({
      statements: ['ALTER TABLE t ALTER COLUMN c TYPE text;'],
      transaction: true,
    });
    expect(stepStatements(['begin', 'x;', 'y;', 'commit work'], 'postgres').statements).toEqual(['x;', 'y;']);
    expect(stepStatements(['START TRANSACTION;', 'x;', 'END;'], 'postgres').transaction).toBe(true);
  });

  it('leaves alone a step without its own transaction, or a single batch that has one', () => {
    expect(stepStatements(['SET enable_x = true;', 'ALTER TABLE t ALTER COLUMN c TYPE text;'], 'postgres')).toEqual({
      statements: ['SET enable_x = true;', 'ALTER TABLE t ALTER COLUMN c TYPE text;'],
      transaction: false,
    });
    const batch = 'SET XACT_ABORT ON\nBEGIN TRANSACTION\n  ALTER TABLE [t] ALTER COLUMN [c] varchar(20) NULL\nCOMMIT TRANSACTION;';
    expect(stepStatements([batch], 'sqlserver')).toEqual({ statements: [batch], transaction: false });
    // Opened but not closed in the same step: not ours to wrap.
    expect(stepStatements(['BEGIN;', 'x;'], 'postgres').transaction).toBe(false);
    expect(stepStatements(['DROP TYPE "s"."t";'], 'postgres').transaction).toBe(false);
  });

  it('runs statement by statement, and says why, where the engine commits DDL as it runs (review B4)', () => {
    const renames = ['ALTER TABLE t RENAME COLUMN c TO c__old;', 'ALTER TABLE t RENAME COLUMN c__new TO c;'];
    const crdb = stepStatements(['BEGIN;', ...renames, 'COMMIT;'], 'cockroachdb');
    expect(crdb.statements).toEqual(renames);
    expect(crdb.transaction).toBe(false);
    expect(crdb.note).toMatch(/CockroachDB commits DDL immediately/);
    expect(crdb.note).toMatch(/statement by statement/);
    expect(stepStatements(['BEGIN;', ...renames, 'COMMIT;'], 'mysql').transaction).toBe(false);
    // PostgreSQL rolls DDL back: still one transaction, no note.
    const pg = stepStatements(['BEGIN;', ...renames, 'COMMIT;'], 'postgres');
    expect(pg).toEqual({ statements: renames, transaction: true });
    // One statement is its own transaction everywhere.
    expect(stepStatements(['BEGIN;', renames[0]!, 'COMMIT;'], 'cockroachdb').transaction).toBe(true);
  });
});
