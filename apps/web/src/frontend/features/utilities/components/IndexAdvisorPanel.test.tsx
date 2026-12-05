/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TableSchema } from '@/shared/lib/types';
import * as clipboard from '@/shared/utils/clipboard';
import { analyzeIndexes } from '../lib/indexAdvisor';
import { IndexAdvisorPanel } from './IndexAdvisorPanel';

vi.mock('@/shared/utils/clipboard', () => ({
  writeClipboard: vi.fn().mockResolvedValue(true),
}));

function buildSampleAnalysis() {
  const orders: TableSchema = {
    name: 'orders',
    objectType: 'TABLE',
    primaryKey: { name: 'orders_pkey', columns: ['id'] },
    columns: [
      { name: 'id', type: 'bigint', nullable: false, primaryKey: true },
      { name: 'user_id', type: 'bigint', nullable: false, primaryKey: false },
      { name: 'created_at', type: 'timestamp', nullable: false, primaryKey: false },
      { name: 'legacy_ref', type: 'text', nullable: true, primaryKey: false },
      { name: 'store_id', type: 'bigint', nullable: false, primaryKey: false },
    ],
    indices: [
      { name: 'orders_pkey', columns: ['id'], unique: true, constraint: true },
      { name: 'idx_orders_user_created', columns: ['user_id', 'created_at'], unique: false },
      { name: 'idx_orders_user', columns: ['user_id'], unique: false },
      { name: 'idx_orders_legacy', columns: ['legacy_ref'], unique: false },
    ],
    foreignKeys: [
      {
        name: 'fk_orders_store',
        columns: ['store_id'],
        referencedTable: 'stores',
        referencedColumns: ['id'],
      },
    ],
  };

  return analyzeIndexes({
    dialect: 'postgres',
    schema: 'public',
    tables: [orders],
    fragmentationByKey: {
      'orders::idx_orders_user_created': { frag: { scanCount: 500 }, sizeBytes: 12_000_000 },
      'orders::idx_orders_user': { frag: { scanCount: 20 }, sizeBytes: 4_194_304 },
      'orders::idx_orders_legacy': { frag: { scanCount: 0 }, sizeBytes: 16_777_216 },
    },
  });
}

describe('IndexAdvisorPanel', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(clipboard.writeClipboard).mockResolvedValue(true);
  });

  it('filters recommendations by category and displays reclaimable storage summary', () => {
    const analysis = buildSampleAnalysis();
    render(
      <IndexAdvisorPanel
        dialect="postgres"
        connectionName="Prod PG"
        analysis={analysis}
        canDropIndexes={false}
        canCreateIndexes={false}
      />,
    );

    expect(analysis.summary.total).toBe(3);
    expect(screen.getByTestId('index-advisor-reclaimable').textContent).toContain('Reclaimable:');

    // All 3 cards visible initially
    expect(screen.getByTestId('index-advisor-card-unused::orders::idx_orders_legacy')).toBeTruthy();
    expect(screen.getByTestId('index-advisor-card-duplicate::orders::idx_orders_user')).toBeTruthy();
    expect(screen.getByTestId('index-advisor-card-missing-fk::orders::idx_orders_store_id')).toBeTruthy();

    // Filter to Unused
    fireEvent.click(screen.getByTestId('index-advisor-filter-unused'));
    expect(screen.getByTestId('index-advisor-card-unused::orders::idx_orders_legacy')).toBeTruthy();
    expect(screen.queryByTestId('index-advisor-card-duplicate::orders::idx_orders_user')).toBeNull();
    expect(screen.queryByTestId('index-advisor-card-missing-fk::orders::idx_orders_store_id')).toBeNull();

    // Filter to Duplicate / Redundant
    fireEvent.click(screen.getByTestId('index-advisor-filter-duplicate'));
    expect(screen.getByTestId('index-advisor-card-duplicate::orders::idx_orders_user')).toBeTruthy();
    expect(screen.queryByTestId('index-advisor-card-unused::orders::idx_orders_legacy')).toBeNull();

    // Filter to Unindexed FKs
    fireEvent.click(screen.getByTestId('index-advisor-filter-missing-fk'));
    expect(screen.getByTestId('index-advisor-card-missing-fk::orders::idx_orders_store_id')).toBeTruthy();
    expect(screen.queryByTestId('index-advisor-card-duplicate::orders::idx_orders_user')).toBeNull();
  });

  it('copies SQL preview to clipboard for every recommendation', async () => {
    const analysis = buildSampleAnalysis();
    render(
      <IndexAdvisorPanel
        dialect="postgres"
        connectionName="Prod PG"
        analysis={analysis}
        canDropIndexes={false}
        canCreateIndexes={false}
      />,
    );

    fireEvent.click(screen.getByTestId('index-advisor-copy-missing-fk::orders::idx_orders_store_id'));
    await waitFor(() => {
      expect(clipboard.writeClipboard).toHaveBeenCalledWith(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_orders_store_id" ON "public"."orders" ("store_id");',
      );
    });
  });

  it('enforces RBAC: viewer sees read-only SQL previews and Copy buttons, with no Drop or Run CREATE buttons', () => {
    const analysis = buildSampleAnalysis();
    const onDrop = vi.fn();
    const onCreate = vi.fn();

    render(
      <IndexAdvisorPanel
        dialect="postgres"
        connectionName="Prod PG"
        analysis={analysis}
        canDropIndexes={false}
        canCreateIndexes={false}
        onRequestDropIndex={onDrop}
        onExecuteCreateSql={onCreate}
      />,
    );

    expect(screen.getByTestId('index-advisor-readonly-badge')).toBeTruthy();
    expect(screen.getByTestId('index-advisor-sql-unused::orders::idx_orders_legacy')).toBeTruthy();
    expect(screen.getByTestId('index-advisor-copy-unused::orders::idx_orders_legacy')).toBeTruthy();

    expect(screen.queryByTestId('index-advisor-drop-unused::orders::idx_orders_legacy')).toBeNull();
    expect(screen.queryByTestId('index-advisor-drop-duplicate::orders::idx_orders_user')).toBeNull();
    expect(screen.queryByTestId('index-advisor-create-missing-fk::orders::idx_orders_store_id')).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('routes Drop to confirmed callback and gates Run CREATE SQL behind an explicit confirmation preview', async () => {
    const analysis = buildSampleAnalysis();
    const onDrop = vi.fn();
    const onCreate = vi.fn().mockResolvedValue(undefined);

    render(
      <IndexAdvisorPanel
        dialect="postgres"
        connectionName="Prod PG"
        analysis={analysis}
        canDropIndexes={true}
        canCreateIndexes={true}
        safeMode={true}
        onRequestDropIndex={onDrop}
        onExecuteCreateSql={onCreate}
      />,
    );

    // Drop routes into IndexManagementModal's confirmed drop flow
    fireEvent.click(screen.getByTestId('index-advisor-drop-unused::orders::idx_orders_legacy'));
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]![0].rowKey).toBe('orders::idx_orders_legacy');

    // Run CREATE SQL opens explicit confirmation preview first (never auto-executes)
    fireEvent.click(screen.getByTestId('index-advisor-create-missing-fk::orders::idx_orders_store_id'));
    expect(onCreate).not.toHaveBeenCalled();
    const dialog = screen.getByTestId('index-advisor-confirm-create');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByTestId('index-advisor-confirm-create-sql').textContent).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_orders_store_id"',
    );

    // Escape closes the dialog without executing
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('index-advisor-confirm-create')).toBeNull();
    expect(onCreate).not.toHaveBeenCalled();

    // Reopen and confirm runs the callback
    fireEvent.click(screen.getByTestId('index-advisor-create-missing-fk::orders::idx_orders_store_id'));
    fireEvent.click(screen.getByTestId('index-advisor-confirm-create-run'));
    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledTimes(1);
    });
    expect(onCreate.mock.calls[0]![0].indexName).toBe('idx_orders_store_id');
  });
});
