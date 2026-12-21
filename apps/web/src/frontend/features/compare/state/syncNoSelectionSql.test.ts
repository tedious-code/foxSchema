/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * When a schema compare finds differences but 0 objects are ticked under
 * "Deploy to Target", Migration SQL must not claim the target is in sync.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadSqlGenerator, regenerateSql } from './syncHelpers';
import type { ConnectionConfig } from './syncTypes';

const SOURCE: ConnectionConfig = {
  dialect: 'sqlite',
  host: '',
  port: 0,
  database: '/tmp/demo_a.db',
  user: '',
  password: '',
  schema: 'main',
};

const TARGET: ConnectionConfig = {
  dialect: 'sqlite',
  host: '',
  port: 0,
  database: '/tmp/demo_b.db',
  user: '',
  password: '',
  schema: 'main',
};

beforeAll(async () => {
  await loadSqlGenerator();
});

describe('regenerateSql when 0 objects are selected', () => {
  it('explains that diffs exist but nothing is selected for deployment', () => {
    const sql = regenerateSql(
      {
        compareResult: {
          tables: [
            { tableName: 'customers', status: 'MODIFIED', columns: [] } as any,
            { tableName: 'orders', status: 'ADDED', columns: [] } as any,
          ],
          warnings: [],
        } as any,
        sourceConfig: SOURCE,
        targetConfig: TARGET,
        nonDestructive: false,
      },
      {
        selection: {},
        excludedMembers: {},
        indexSelection: {},
      }
    );

    expect(sql).toContain('2 schema differences detected');
    expect(sql).toContain('Deploy to Target');
    expect(sql).not.toContain('Target database is in sync');
  });

  it('still reports in-sync when all tables are UNCHANGED', () => {
    const sql = regenerateSql(
      {
        compareResult: {
          tables: [{ tableName: 'customers', status: 'UNCHANGED', columns: [] } as any],
          warnings: [],
        } as any,
        sourceConfig: SOURCE,
        targetConfig: TARGET,
        nonDestructive: false,
      },
      {
        selection: {},
        excludedMembers: {},
        indexSelection: {},
      }
    );

    expect(sql).toContain('Target database is in sync');
  });
});
