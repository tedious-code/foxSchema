/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Browse on Redis showed a hash prefix as a compared table: "TABLE", "Status:
 * UNCHANGED", the Target Dialect chip and a CREATE TABLE script Redis cannot
 * run. A key is not a table and a sampled keyspace is not a schema.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { buildBrowseResult } from '@foxschema/ui-shared';
import type { TableSchema } from '@/shared/lib/types';
import { useSyncStore } from '@/features/compare/state/useSyncStore';
import { loadSqlGenerator } from '@/features/compare/state/syncHelpers';
import { ObjectDetailPanel } from './ObjectDetailPanel';

const redisHash: TableSchema = {
  name: 'users',
  objectType: 'TABLE',
  storeType: 'hash',
  columns: [
    { name: 'id', type: 'TEXT', nullable: false },
    { name: 'name', type: 'TEXT', nullable: true },
  ],
  primaryKey: { name: 'users_key', columns: ['id'] },
  indices: [],
  foreignKeys: [],
} as unknown as TableSchema;

function browse(dialect: string) {
  const result = buildBrowseResult([redisHash], 'source');
  const base = useSyncStore.getState();
  useSyncStore.setState({
    compareResult: result,
    selectedTable: result.tables[0] ?? null,
    browseMode: true,
    browseSide: 'source',
    sourceConfig: { ...base.sourceConfig, dialect: dialect as never },
    targetConfig: { ...base.targetConfig, dialect: 'postgres' as never },
  });
}

describe('ObjectDetailPanel · Browse on a store with no schema', () => {
  beforeAll(async () => {
    await loadSqlGenerator();
  });
  afterEach(cleanup);

  it('shows a Redis key as its Redis type, with no status, target dialect or CREATE script', () => {
    browse('redis');
    render(<ObjectDetailPanel />);
    const text = document.body.textContent ?? '';
    expect(screen.getByTestId('browse-store-type').textContent).toMatch(/hash/i);
    expect(text).toMatch(/no schema/i);
    expect(text).not.toMatch(/UNCHANGED/);
    expect(text).not.toMatch(/Target Dialect/);
    expect(text).not.toMatch(/Cross-dialect/);
    expect(text).not.toMatch(/CREATE TABLE/);
  });

  it('still shows an SQL table as before', () => {
    browse('mysql');
    render(<ObjectDetailPanel />);
    expect(screen.queryByTestId('browse-store-type')).toBeNull();
    expect(document.body.textContent).toMatch(/UNCHANGED/);
  });
});
