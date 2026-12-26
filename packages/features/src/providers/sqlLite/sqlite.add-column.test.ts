/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { sqliteAddColumnIssues } from './sqlite.add-column.js';

const issues = (definition: string) =>
  sqliteAddColumnIssues([
    { objectName: 'T', objectType: 'TABLE', action: 'ALTER', statements: [`ALTER TABLE "main".t ADD COLUMN ${definition};`] },
  ]);

// Each checked against SQLite 3 with one row in the table.
describe('columns SQLite cannot add to a table with rows', () => {
  it.each([
    ['c TEXT DEFAULT CURRENT_TIMESTAMP'],
    ["c TEXT DEFAULT (datetime('now'))"],
    ["c TEXT DEFAULT datetime('now') NOT NULL"],
    ['c INTEGER DEFAULT (1+1)'],
    ["c TEXT DEFAULT ('a'||'b')"],
    ['c INTEGER NOT NULL'],
    ['c INTEGER DEFAULT NULL NOT NULL'],
    ['c INTEGER DEFAULT (NULL) NOT NULL'],
  ])('warns: %s', (definition) => {
    expect(issues(definition)).toHaveLength(1);
  });

  it.each([
    ['c TEXT'],
    ['c INTEGER DEFAULT -1 NOT NULL'],
    ['c INTEGER DEFAULT ((1))'],
    ["c TEXT DEFAULT '' NOT NULL"],
    ["c TEXT DEFAULT 'not null'"],
    ["c TEXT DEFAULT 'it''s (now)' NOT NULL"],
    ['c TEXT DEFAULT "abc"'],
    ["c BLOB DEFAULT x'00'"],
    ['c INTEGER DEFAULT 1e3'],
    ['c INTEGER DEFAULT 0x10'],
    ['c INTEGER DEFAULT TRUE'],
    ['"a default b" TEXT'],
  ])('stays quiet: %s', (definition) => {
    expect(issues(definition)).toEqual([]);
  });

  it('names the column and the table, and ignores other statements', () => {
    const [issue] = sqliteAddColumnIssues([
      {
        objectName: 'ORDERS',
        objectType: 'TABLE',
        action: 'ALTER',
        statements: ['-- review: note', 'DROP INDEX x;', 'ALTER TABLE orders ADD COLUMN "Created At" TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL;'],
      },
    ]);
    expect(issue).toMatchObject({ tableName: 'ORDERS', severity: 'warning' });
    expect(issue!.message).toContain('Created At');
    expect(issue!.message).toContain('CURRENT_TIMESTAMP');
  });
});
