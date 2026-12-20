/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The status bar said "1-Tx (atomic)" for every batch with One transaction on,
 * including a MySQL batch with a CREATE TABLE — which the server refuses, and
 * which could never have been rolled back.
 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TransactionModeLabel } from './TransactionModeLabel';

const label = () => screen.getByTestId('sql-editor-tx-mode');

describe('TransactionModeLabel', () => {
  it('says Autocommit with One transaction off', () => {
    render(<TransactionModeLabel oneTransaction={false} statements={['SELECT 1', 'SELECT 2']} dialects={['mysql']} />);
    expect(label().textContent).toBe('Autocommit');
  });

  it('says atomic for a batch that is', () => {
    render(
      <TransactionModeLabel
        oneTransaction
        statements={['CREATE TABLE t (id INT)', 'INSERT INTO t VALUES (1)']}
        dialects={['postgres']}
      />
    );
    expect(label().textContent).toBe('1-Tx (atomic)');
  });

  it('warns before the run when the batch’s DDL commits as it runs', () => {
    render(
      <TransactionModeLabel
        oneTransaction
        statements={['CREATE TABLE t (id INT)', 'INSERT INTO t VALUES (1)']}
        dialects={['mysql']}
      />
    );
    expect(label().textContent).not.toMatch(/atomic/);
    expect(label().textContent).toMatch(/statement by statement/);
    expect(label().getAttribute('title')).toMatch(/MySQL commits DDL immediately/);
  });

  it('calls a typed BEGIN … COMMIT the tab’s own transaction, not statement by statement as written', () => {
    // Since P0-9 the tab keeps one session per destination, so a typed BEGIN
    // is a real transaction there; One transaction just does not wrap it.
    render(
      <TransactionModeLabel
        oneTransaction
        statements={['BEGIN', 'UPDATE t SET a = 1', 'COMMIT']}
        dialects={['postgres']}
      />
    );
    expect(label().textContent).toBe('1-Tx off (own BEGIN/COMMIT): your transaction');
    expect(label().getAttribute('title')).not.toMatch(/as written/);
    expect(label().getAttribute('title')).toMatch(/this tab's session/);
  });

  it('still warns that DDL commits a typed transaction on MySQL', () => {
    render(
      <TransactionModeLabel
        oneTransaction
        statements={['BEGIN', 'CREATE TABLE t (id INT)', 'INSERT INTO t VALUES (1)', 'ROLLBACK']}
        dialects={['mysql']}
      />
    );
    expect(label().getAttribute('title')).toMatch(/MySQL commits DDL immediately/);
    expect(label().getAttribute('title')).toMatch(/Statement 2 \(CREATE\) commits/);
  });

  it('does not say Autocommit with Single Tx off when the batch opens its own transaction', () => {
    render(
      <TransactionModeLabel oneTransaction={false} statements={['BEGIN', 'UPDATE t SET a = 1']} dialects={['postgres']} />
    );
    expect(label().textContent).toBe('Your transaction');
    expect(label().getAttribute('title')).toMatch(/BEGIN/);
  });

  it('does not say Autocommit while the tab’s session holds an open transaction', () => {
    render(
      <TransactionModeLabel
        oneTransaction={false}
        statements={['UPDATE t SET a = 1']}
        dialects={['sqlserver']}
        inTransaction
      />
    );
    expect(label().textContent).toBe('In transaction');
  });

  it('says No transactions on an engine without them, Single Tx on or off, even for one statement', () => {
    for (const oneTransaction of [false, true]) {
      const { unmount } = render(
        <TransactionModeLabel oneTransaction={oneTransaction} statements={["SELECT * FROM users"]} dialects={['redis']} />
      );
      expect(label().textContent, String(oneTransaction)).toMatch(/^No transactions|no transactions/);
      expect(label().textContent, String(oneTransaction)).not.toMatch(/atomic|Autocommit/);
      unmount();
    }
  });

  it('still says Autocommit for a plain batch on an SQL engine with Single Tx off', () => {
    render(<TransactionModeLabel oneTransaction={false} statements={['UPDATE t SET a = 1']} dialects={['mysql']} />);
    expect(label().textContent).toBe('Autocommit');
  });
});
