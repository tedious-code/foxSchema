/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ExplainDiagramView } from './ExplainDiagramView';
import type { ExplainPlanNodeLike } from './ExplainPlanModal';

const JOIN_PLAN_NODES: ExplainPlanNodeLike[] = [
  {
    id: 'join-1',
    label: 'Nested Loop',
    category: 'join',
    heat: 'hot',
    costPct: 68,
    actualMs: 24.5,
    timePct: 68,
    rows: 400,
    actualRows: 1200,
    actualLoops: 12,
    warning: 'costly-join',
    friendlyTitle: 'Match rows one-by-one (Nested Loop)',
    friendlyDescription: 'For each order row, checks matching line items repeatedly.',
    tuningTip: 'Add an index on line_items(order_id) to speed up this join.',
    children: [
      {
        id: 'scan-orders',
        label: 'Seq Scan',
        relation: 'orders',
        category: 'scan',
        heat: 'warm',
        costPct: 22,
        rows: 1500,
        warning: 'seq-scan',
        friendlyTitle: 'Read every row in orders',
        friendlyDescription: 'Scans the entire orders table without using an index.',
        children: [],
      },
      {
        id: 'scan-users',
        label: 'Index Scan',
        relation: 'users',
        indexName: 'idx_users_id',
        category: 'scan',
        heat: 'normal',
        isIndexScan: true,
        costPct: 10,
        rows: 1,
        friendlyTitle: 'Fast lookup in users',
        friendlyDescription: 'Uses index idx_users_id to jump straight to matching users.',
        children: [],
      },
    ],
  },
];

describe('ExplainDiagramView', () => {
  it('renders the beginner-friendly legend and top-to-bottom reading guide', () => {
    render(<ExplainDiagramView nodes={JOIN_PLAN_NODES} onSelectNode={vi.fn()} />);

    const diagram = screen.getByTestId('sql-explain-diagram');
    expect(diagram.textContent).toContain('Fast (Index)');
    expect(diagram.textContent).toContain('Watch (Full Scan / Sort)');
    expect(diagram.textContent).toContain('Slow Bottleneck (Costly Join / Subquery)');
    expect(diagram.textContent).toContain(
      'Read top-to-bottom: data flows from tables through joins/subqueries to your result'
    );
    expect(diagram.textContent).toContain('Query Result');
  });

  it('renders branching flowchart step cards with step numbers, friendly titles, pills, and speed bars', () => {
    render(<ExplainDiagramView nodes={JOIN_PLAN_NODES} analyzed onSelectNode={vi.fn()} />);

    const ordersCard = screen.getByTestId('sql-explain-diagram-node-scan-orders');
    const usersCard = screen.getByTestId('sql-explain-diagram-node-scan-users');
    const joinCard = screen.getByTestId('sql-explain-diagram-node-join-1');

    // Step 1: full table scan on orders
    expect(ordersCard.textContent).toContain('1');
    expect(ordersCard.textContent).toContain('Read every row in orders');
    expect(ordersCard.textContent).toContain('Seq Scan');
    expect(ordersCard.textContent).toContain('orders');
    expect(ordersCard.textContent).toContain('Scans the entire orders table without using an index.');
    expect(ordersCard.textContent).toContain('FULL SCAN');
    expect(ordersCard.textContent).toContain('22%');

    // Step 2: fast index scan on users
    expect(usersCard.textContent).toContain('2');
    expect(usersCard.textContent).toContain('Fast lookup in users');
    expect(usersCard.textContent).toContain('idx_users_id');
    expect(usersCard.textContent).toContain('INDEX');
    expect(usersCard.textContent).toContain('10%');

    // Step 3: slow join bottleneck merging the 2 branches
    expect(joinCard.textContent).toContain('3');
    expect(joinCard.textContent).toContain('Match rows one-by-one (Nested Loop)');
    expect(joinCard.textContent).toContain('Nested Loop');
    expect(joinCard.textContent).toContain('JOIN');
    expect(joinCard.textContent).toContain('24.5 ms · 68%');
    expect(joinCard.textContent).toContain('×12 loops');
    expect(joinCard.textContent).toContain('Add an index on line_items(order_id)');
    expect(joinCard.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('68');

    // Branching SVG connectors are rendered
    expect(screen.getByTestId('sql-explain-diagram').querySelectorAll('svg').length).toBeGreaterThan(
      1
    );
  });

  it('calls onSelectNode when a diagram card is clicked and reflects focusedNodeId', () => {
    const onSelectNode = vi.fn();
    render(
      <ExplainDiagramView
        nodes={JOIN_PLAN_NODES}
        focusedNodeId="scan-orders"
        onSelectNode={onSelectNode}
      />
    );

    const ordersCard = screen.getByTestId('sql-explain-diagram-node-scan-orders');
    const joinCard = screen.getByTestId('sql-explain-diagram-node-join-1');

    expect(ordersCard.getAttribute('data-focused')).toBe('true');
    expect(ordersCard.getAttribute('aria-pressed')).toBe('true');
    expect(joinCard.getAttribute('data-focused')).toBeNull();
    expect(joinCard.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(joinCard);
    expect(onSelectNode).toHaveBeenCalledTimes(1);
    expect(onSelectNode).toHaveBeenCalledWith('join-1');
  });

  it('falls back to node.label when friendlyTitle is absent and renders SUBQUERY pill', () => {
    const subqueryNodes: ExplainPlanNodeLike[] = [
      {
        id: 'subq-1',
        label: 'SubPlan 1',
        relation: 'refunds',
        category: 'subquery',
        heat: 'warm',
        costPct: 35,
        children: [],
      },
    ];

    render(<ExplainDiagramView nodes={subqueryNodes} onSelectNode={vi.fn()} />);

    const card = screen.getByTestId('sql-explain-diagram-node-subq-1');
    expect(card.textContent).toContain('SubPlan 1');
    expect(card.textContent).toContain('refunds');
    expect(card.textContent).toContain('SUBQUERY');
    expect(card.textContent).toContain('35%');
  });

  it('renders a calm empty state when nodes array is empty', () => {
    render(<ExplainDiagramView nodes={[]} onSelectNode={vi.fn()} />);

    const diagram = screen.getByTestId('sql-explain-diagram');
    expect(diagram.textContent).toContain('No visual steps available');
  });
});
