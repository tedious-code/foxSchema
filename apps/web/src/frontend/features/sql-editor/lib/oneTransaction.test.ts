/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The reason One transaction gives for running statement by statement is
 * true of the statement it names.
 */
import { describe, expect, it } from 'vitest';
import { oneTransactionVerdict } from './oneTransaction';

const reasonOf = (statements: string[], dialect: string) => {
  const verdict = oneTransactionVerdict(statements, [dialect]);
  return verdict.atomic ? null : verdict.reason;
};

describe('oneTransactionVerdict reasons', () => {
  it('does not say SET autocommit = 0 commits the statements before it', () => {
    const reason = reasonOf(['UPDATE t SET a = 1', 'SET autocommit = 0'], 'mysql');
    expect(reason).toMatch(/^SET autocommit = 0 commits nothing/);
    expect(reason).toMatch(/Statement 2 \(SET\) changes how the session commits/);
    expect(reason).not.toMatch(/would commit the statements before it/);
  });

  it('still says DDL would commit the statements before it', () => {
    expect(reasonOf(['UPDATE t SET a = 1', 'CREATE TABLE u (id INT)'], 'mysql')).toMatch(
      /Statement 2 \(CREATE\) would commit the statements before it/
    );
    expect(reasonOf(['UPDATE t SET a = 1', 'SET autocommit = 1'], 'mysql')).toMatch(/would commit the statements before it/);
  });
});
