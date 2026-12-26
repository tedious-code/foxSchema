/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ExplainPlanModal, type ExplainPlanLike } from './ExplainPlanModal';

const SAMPLE_PLAN: ExplainPlanLike = {
  dialect: 'postgres',
  rawText: [
    'Hash Join  (cost=12.40..48.25 rows=150 width=64)',
    '  ->  Seq Scan on orders  (cost=0.00..25.00 rows=1500 width=32)',
    '  ->  Index Scan using idx_users_id on users  (cost=0.28..8.30 rows=1 width=32)',
  ].join('\n'),
  summary: {
    totalCost: '12.40..48.25',
    estRows: 150,
    warningCount: 1,
    indexScanCount: 1,
  },
  nodes: [
    {
      id: 'n1',
      label: 'Hash Join',
      cost: '12.40..48.25',
      rows: 150,
      details: 'Hash Cond: (orders.user_id = users.id)',
      children: [
        {
          id: 'n2',
          label: 'Seq Scan',
          relation: 'orders',
          cost: '0.00..25.00',
          rows: 1500,
          warning: 'seq-scan',
          warningText: 'Sequential scan on orders',
          children: [],
        },
        {
          id: 'n3',
          label: 'Index Scan',
          relation: 'users',
          indexName: 'idx_users_id',
          cost: '0.28..8.30',
          rows: 1,
          isIndexScan: true,
          children: [],
        },
      ],
    },
  ],
};

describe('ExplainPlanModal', () => {
  it('renders nothing when closed and mounts cleanly with dialog semantics when opened', () => {
    const { rerender } = render(
      <ExplainPlanModal open={false} plan={SAMPLE_PLAN} onClose={vi.fn()} />
    );
    expect(screen.queryByTestId('sql-explain-modal')).toBeNull();

    rerender(
      <ExplainPlanModal
        open
        plan={SAMPLE_PLAN}
        sql="SELECT * FROM orders JOIN users ON orders.user_id = users.id"
        onClose={vi.fn()}
      />
    );

    const modal = screen.getByTestId('sql-explain-modal');
    expect(modal.getAttribute('role')).toBe('dialog');
    expect(modal.getAttribute('aria-modal')).toBe('true');
    expect(modal.textContent).toContain('Execution Plan');
    expect(modal.textContent).toContain('postgres');
    expect(modal.textContent).toContain('Cost 12.40..48.25');
    expect(modal.textContent).toContain('~150 rows');
    expect(modal.textContent).toContain('1 warning');
    expect(modal.textContent).toContain('1 index scan');
    expect(modal.textContent).toContain('SELECT * FROM orders JOIN users');
  });

  it('renders recursive tree nodes with warning and index scan highlights, and toggles to Raw mode', () => {
    render(<ExplainPlanModal open plan={SAMPLE_PLAN} onClose={vi.fn()} />);

    const rootNode = screen.getByTestId('sql-explain-node-n1');
    const warnNode = screen.getByTestId('sql-explain-node-n2');
    const indexNode = screen.getByTestId('sql-explain-node-n3');

    expect(rootNode.textContent).toContain('Hash Join');
    expect(rootNode.textContent).toContain('Hash Cond: (orders.user_id = users.id)');
    expect(warnNode.textContent).toContain('Sequential scan on orders');
    expect(warnNode.innerHTML).toContain('amber');
    expect(indexNode.textContent).toContain('idx_users_id');
    expect(indexNode.textContent).toContain('Index scan');
    expect(indexNode.innerHTML).toContain('emerald');

    const treeBtn = screen.getByTestId('sql-explain-mode-tree');
    const rawBtn = screen.getByTestId('sql-explain-mode-raw');
    expect(treeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(rawBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('sql-explain-raw')).toBeNull();

    fireEvent.click(rawBtn);
    expect(rawBtn.getAttribute('aria-pressed')).toBe('true');
    expect(treeBtn.getAttribute('aria-pressed')).toBe('false');
    const rawPre = screen.getByTestId('sql-explain-raw');
    expect(rawPre.textContent).toContain('Hash Join  (cost=12.40..48.25');
    expect(rawPre.textContent).toContain('Index Scan using idx_users_id on users');

    fireEvent.click(treeBtn);
    expect(screen.queryByTestId('sql-explain-raw')).toBeNull();
    expect(screen.getByTestId('sql-explain-node-n1')).toBeTruthy();
  });

  it('renders loading and error states cleanly and disables Copy when no raw plan is ready', () => {
    const { rerender } = render(
      <ExplainPlanModal open loading plan={null} onClose={vi.fn()} />
    );

    expect(screen.getByRole('status').textContent).toContain('Analyzing execution plan');
    expect((screen.getByTestId('sql-explain-copy') as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <ExplainPlanModal
        open
        loading={false}
        error="EXPLAIN requires SELECT permission on table orders"
        plan={null}
        onClose={vi.fn()}
      />
    );

    const errBanner = screen.getByTestId('sql-explain-error');
    expect(errBanner.getAttribute('role')).toBe('alert');
    expect(errBanner.textContent).toContain('EXPLAIN requires SELECT permission on table orders');
  });

  it('copies raw plan text and closes on Escape, overlay click, and Close buttons', () => {
    const onClose = vi.fn();
    const onCopyRaw = vi.fn();
    render(
      <ExplainPlanModal
        open
        plan={SAMPLE_PLAN}
        onClose={onClose}
        onCopyRaw={onCopyRaw}
      />
    );

    // Copy plan
    const copyBtn = screen.getByTestId('sql-explain-copy');
    fireEvent.click(copyBtn);
    expect(onCopyRaw).toHaveBeenCalledTimes(1);
    expect(onCopyRaw).toHaveBeenCalledWith(SAMPLE_PLAN.rawText);
    expect(copyBtn.textContent).toContain('Copied');

    // Clicking inside dialog content does not close
    fireEvent.click(screen.getByTestId('sql-explain-node-n1'));
    expect(onClose).not.toHaveBeenCalled();

    // Clicking overlay closes
    fireEvent.click(screen.getByTestId('sql-explain-modal'));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape key closes
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Header close button closes
    fireEvent.click(screen.getByTestId('sql-explain-close'));
    expect(onClose).toHaveBeenCalledTimes(3);

    // Footer close button closes
    fireEvent.click(screen.getByTestId('sql-explain-footer-close'));
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it('offers a direct switch to Raw view when parsed nodes are empty but raw text exists', () => {
    const rawOnlyPlan: ExplainPlanLike = {
      dialect: 'sqlite',
      nodes: [],
      rawText: 'SEARCH users USING INDEX idx_email (email=?)',
      summary: { warningCount: 0, indexScanCount: 0 },
    };

    render(<ExplainPlanModal open plan={rawOnlyPlan} onClose={vi.fn()} />);

    const switchBtn = screen.getByTestId('sql-explain-switch-raw');
    fireEvent.click(switchBtn);
    expect(screen.getByTestId('sql-explain-raw').textContent).toContain(
      'SEARCH users USING INDEX idx_email'
    );
  });
});
