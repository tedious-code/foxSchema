/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  ExplainPlanModal,
  type ExplainPlanLike,
  type SqlHighlightSpanLike,
} from './ExplainPlanModal';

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

const RICH_SQL =
  'SELECT o.id FROM orders o JOIN line_items li ON li.order_id = o.id WHERE EXISTS (SELECT 1 FROM refunds r WHERE r.order_id = o.id)';

const RICH_HIGHLIGHTS: SqlHighlightSpanLike[] = [
  {
    start: RICH_SQL.indexOf('JOIN line_items li ON li.order_id = o.id'),
    end:
      RICH_SQL.indexOf('JOIN line_items li ON li.order_id = o.id') +
      'JOIN line_items li ON li.order_id = o.id'.length,
    heat: 'hot',
    nodeId: 'n-join',
    label: 'Nested Loop Join · 64% of execution time',
  },
  {
    start: RICH_SQL.indexOf('(SELECT 1 FROM refunds r WHERE r.order_id = o.id)'),
    end:
      RICH_SQL.indexOf('(SELECT 1 FROM refunds r WHERE r.order_id = o.id)') +
      '(SELECT 1 FROM refunds r WHERE r.order_id = o.id)'.length,
    heat: 'warm',
    nodeId: 'n-subq',
    label: 'Correlated SubPlan · 28% of execution time',
  },
];

const RICH_ANALYZED_PLAN: ExplainPlanLike = {
  dialect: 'postgres',
  analyzed: true,
  rawText: 'Nested Loop (actual time=0.2..42.3 rows=1200 loops=1)',
  hotspots: [
    {
      nodeId: 'n-join',
      title: 'Nested Loop Join',
      category: 'join',
      heat: 'hot',
      metricLabel: '64% · 27.1 ms',
      reason: 'Inner table scanned once per outer row',
      tuningTip: 'Add an index on line_items(order_id) to avoid repeated scans.',
      relation: 'line_items',
    },
    {
      nodeId: 'n-subq',
      title: 'SubPlan 1',
      category: 'subquery',
      heat: 'warm',
      metricLabel: '28% · 11.8 ms',
      reason: 'Correlated subquery re-executed per row',
      tuningTip: 'Rewrite EXISTS subquery as a semi-join or add an index on refunds(order_id).',
      relation: 'refunds',
    },
  ],
  summary: {
    totalCost: '0.00..940.50',
    estRows: 100,
    actualTotalMs: 42.3,
    warningCount: 2,
    indexScanCount: 1,
    joinCount: 1,
    subqueryCount: 1,
  },
  nodes: [
    {
      id: 'n-join',
      label: 'Nested Loop',
      relation: 'line_items',
      category: 'join',
      heat: 'hot',
      cost: '0.00..610.00',
      rows: 100,
      costPct: 64,
      actualMs: 27.1,
      timePct: 64,
      actualRows: 1200,
      actualLoops: 12,
      rowEstimateMismatch: true,
      warning: 'costly-join',
      warningText: 'Costly Nested Loop join',
      tuningTip: 'Add an index on line_items(order_id) to avoid repeated scans.',
      children: [
        {
          id: 'n-subq',
          label: 'SubPlan 1',
          relation: 'refunds',
          category: 'subquery',
          heat: 'warm',
          cost: '0.00..260.00',
          rows: 50,
          costPct: 28,
          actualMs: 11.8,
          timePct: 28,
          actualRows: 45,
          actualLoops: 1200,
          warning: 'correlated-subquery',
          warningText: 'Correlated subquery executed 1,200 times',
          tuningTip: 'Rewrite EXISTS subquery as a semi-join or add an index on refunds(order_id).',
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
    expect(screen.getByTestId('sql-explain-plan-badge').textContent).toContain('Estimate');
    expect(modal.textContent).toContain('Cost 12.40..48.25');
    expect(modal.textContent).toContain('~150 rows');
    expect(modal.textContent).toContain('1 warning');
    expect(modal.textContent).toContain('1 index scan');
    expect(screen.getByTestId('sql-explain-sql-preview').textContent).toContain(
      'SELECT * FROM orders JOIN users'
    );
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

  it('renders Top Bottlenecks strip and focuses the matching tree node and SQL span when clicked', () => {
    render(
      <ExplainPlanModal
        open
        plan={RICH_ANALYZED_PLAN}
        sql={RICH_SQL}
        sqlHighlights={RICH_HIGHLIGHTS}
        onClose={vi.fn()}
      />
    );

    const hotspot0 = screen.getByTestId('sql-explain-hotspot-0');
    const hotspot1 = screen.getByTestId('sql-explain-hotspot-1');

    expect(hotspot0.textContent).toContain('HOT');
    expect(hotspot0.textContent).toContain('JOIN');
    expect(hotspot0.textContent).toContain('Nested Loop Join');
    expect(hotspot0.textContent).toContain('64% · 27.1 ms');
    expect(hotspot0.textContent).toContain('Add an index on line_items(order_id)');

    expect(hotspot1.textContent).toContain('WARM');
    expect(hotspot1.textContent).toContain('SUBQUERY');
    expect(hotspot1.textContent).toContain('SubPlan 1');

    // Click hotspot 0 -> focuses node n-join and SQL span 0
    fireEvent.click(hotspot0);
    expect(hotspot0.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('sql-explain-node-n-join').getAttribute('data-focused')).toBe('true');
    expect(screen.getByTestId('sql-explain-sql-span-0').getAttribute('data-focused')).toBe('true');

    // Clear focus resets focused state
    fireEvent.click(screen.getByTestId('sql-explain-clear-focus'));
    expect(screen.getByTestId('sql-explain-node-n-join').getAttribute('data-focused')).toBeNull();
  });

  it('renders highlighted SQL spans for costly JOIN & correlated subquery and focuses node on click', () => {
    render(
      <ExplainPlanModal
        open
        plan={RICH_ANALYZED_PLAN}
        sql={RICH_SQL}
        sqlHighlights={RICH_HIGHLIGHTS}
        onClose={vi.fn()}
      />
    );

    const sqlPreview = screen.getByTestId('sql-explain-sql-preview');
    expect(sqlPreview.textContent).toBe(RICH_SQL);

    const joinSpan = screen.getByTestId('sql-explain-sql-span-0');
    const subqSpan = screen.getByTestId('sql-explain-sql-span-1');

    expect(joinSpan.textContent).toBe('JOIN line_items li ON li.order_id = o.id');
    expect(joinSpan.getAttribute('title')).toBe('Nested Loop Join · 64% of execution time');
    expect(joinSpan.className).toContain('rose');

    expect(subqSpan.textContent).toBe('(SELECT 1 FROM refunds r WHERE r.order_id = o.id)');
    expect(subqSpan.getAttribute('title')).toBe('Correlated SubPlan · 28% of execution time');
    expect(subqSpan.className).toContain('amber');

    // Clicking the subquery SQL span focuses n-subq
    fireEvent.click(subqSpan);
    expect(screen.getByTestId('sql-explain-node-n-subq').getAttribute('data-focused')).toBe('true');
    expect(subqSpan.getAttribute('data-focused')).toBe('true');
  });

  it('renders per-node heat bars, JOIN/SUBQUERY badges, actual ms, loops, and Est vs Actual mismatch', () => {
    render(
      <ExplainPlanModal
        open
        plan={RICH_ANALYZED_PLAN}
        sql={RICH_SQL}
        sqlHighlights={RICH_HIGHLIGHTS}
        onClose={vi.fn()}
      />
    );

    const modal = screen.getByTestId('sql-explain-modal');
    expect(screen.getByTestId('sql-explain-plan-badge').textContent).toContain('Analyzed (Actual)');
    expect(modal.textContent).toContain('Actual 42.3 ms');
    expect(modal.textContent).toContain('1 join');
    expect(modal.textContent).toContain('1 subquery');

    const joinNode = screen.getByTestId('sql-explain-node-n-join');
    expect(joinNode.textContent).toContain('JOIN');
    expect(joinNode.textContent).toContain('27.1 ms · 64%');
    expect(joinNode.textContent).toContain('×12 loops');
    expect(joinNode.textContent).toContain('Est vs Actual mismatch');
    expect(joinNode.textContent).toContain('actual 1,200 rows');
    expect(joinNode.textContent).toContain('Add an index on line_items(order_id)');
    expect(joinNode.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('64');

    const subqNode = screen.getByTestId('sql-explain-node-n-subq');
    expect(subqNode.textContent).toContain('SUBQUERY');
    expect(subqNode.textContent).toContain('11.8 ms · 28%');
    expect(subqNode.textContent).toContain('×1,200 loops');
    expect(subqNode.textContent).toContain('Rewrite EXISTS subquery as a semi-join');
  });

  it('renders Run actual timing (ANALYZE) button for estimate plans, fires callback, and hides once analyzed', () => {
    const onRunAnalyze = vi.fn();
    const { rerender } = render(
      <ExplainPlanModal
        open
        plan={SAMPLE_PLAN}
        canAnalyze
        onRunAnalyze={onRunAnalyze}
        onClose={vi.fn()}
      />
    );

    const analyzeBtn = screen.getByTestId('sql-explain-run-analyze') as HTMLButtonElement;
    expect(analyzeBtn.disabled).toBe(false);
    expect(analyzeBtn.textContent).toContain('Run actual timing (ANALYZE)');
    expect(analyzeBtn.getAttribute('title')).toContain('read-only SELECT');

    fireEvent.click(analyzeBtn);
    expect(onRunAnalyze).toHaveBeenCalledTimes(1);

    // Disabled while analyzing
    rerender(
      <ExplainPlanModal
        open
        plan={SAMPLE_PLAN}
        canAnalyze
        analyzing
        onRunAnalyze={onRunAnalyze}
        onClose={vi.fn()}
      />
    );
    expect((screen.getByTestId('sql-explain-run-analyze') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('sql-explain-run-analyze').textContent).toContain('Running ANALYZE');

    // Once analyzed, button is hidden and Analyzed (Actual) badge is displayed
    rerender(
      <ExplainPlanModal
        open
        plan={RICH_ANALYZED_PLAN}
        canAnalyze
        onRunAnalyze={onRunAnalyze}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByTestId('sql-explain-run-analyze')).toBeNull();
    expect(screen.getByTestId('sql-explain-plan-badge').textContent).toContain('Analyzed (Actual)');
  });
});
