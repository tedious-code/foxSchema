/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PipeData } from './PipeNode';
import { PipeNode, pipeSummary } from './PipeNode';

vi.mock('@xyflow/react', () => ({
  Handle: ({ id, title }: { id: string; title?: string }) => (
    <div data-testid={`handle-${id}`} title={title} />
  ),
  Position: { Left: 'left', Right: 'right' },
}));

function pipeData(overrides: Partial<PipeData> = {}): PipeData {
  return {
    pipelineId: 'main',
    pipeId: 'step_1',
    role: 'transform',
    type: 'transform.map',
    config: '{}',
    concurrency: 1,
    retryAttempts: 0,
    credentialId: '',
    inputs: [{ name: 'in', type: 'records' }],
    outputs: [{ name: 'out', type: 'records' }],
    ...overrides,
  };
}

function renderNode(overrides: Partial<PipeData> = {}) {
  const data = pipeData(overrides);
  return render(
    <PipeNode
      id={data.pipeId}
      data={data}
      type="pipe"
      selected={false}
      dragging={false}
      draggable
      selectable
      deletable
      zIndex={0}
      isConnectable
      positionAbsoluteX={0}
      positionAbsoluteY={0}
    />,
  );
}

describe('pipeSummary', () => {
  it('summarizes HTTP single and multi-endpoint pipes', () => {
    expect(
      pipeSummary('source.api.http', JSON.stringify({ method: 'GET', url: 'https://api.open-meteo.com/v1/forecast' })),
    ).toBe('GET api.open-meteo.com/v1/forecast');
    expect(
      pipeSummary(
        'transform.http',
        JSON.stringify({ request: { method: 'POST', url: 'https://example.test/enrich' } }),
      ),
    ).toBe('POST example.test/enrich');
    expect(
      pipeSummary(
        'source.api.http.multi',
        JSON.stringify({ endpoints: [{ id: 'a', url: 'https://a.test' }, { id: 'b', url: 'https://b.test' }] }),
      ),
    ).toBe('2 parallel endpoints');
    expect(
      pipeSummary(
        'source.api.http.multi',
        JSON.stringify({
          executionMode: 'linear',
          outputMode: 'merge',
          endpoints: [{ id: 'a', url: 'https://a.test' }],
        }),
      ),
    ).toBe('1 linear endpoints · merge');
  });

  it('summarizes SQL and delimited file pipes', () => {
    expect(
      pipeSummary('sink.db.sql', JSON.stringify({ dialect: 'postgres', mode: 'insert', table: 'wf_cities' })),
    ).toBe('postgres · INSERT → wf_cities');
    expect(
      pipeSummary(
        'sink.db.mapped-insert',
        JSON.stringify({
          dialect: 'sqlite',
          table: 'wf_tenant_users',
          columnMapping: [{ targetColumn: 'tenant_id' }, { targetColumn: 'user_id' }],
        }),
      ),
    ).toBe('sqlite · MAPPED → wf_tenant_users (2 cols)');
    expect(
      pipeSummary('workflow.sub', JSON.stringify({ workflowId: 'child-sync', workflowVersion: 3 })),
    ).toBe('call: child-sync (v3)');
    expect(
      pipeSummary('human.gate', JSON.stringify({ prompt: 'Approve production purge?' })),
    ).toBe('ask: Approve production purge?');
    expect(
      pipeSummary(
        'sink.file.delimited',
        JSON.stringify({ path: 'cities.csv', columns: ['city'], mode: 'overwrite' }),
      ),
    ).toBe('write: cities.csv (overwrite)');
    expect(
      pipeSummary('source.file.csv', JSON.stringify({ path: 'cities.csv' })),
    ).toBe('read: cities.csv');
  });

  it('summarizes verify, condition (operator & op), map, split, and loop pipes', () => {
    expect(
      pipeSummary(
        'transform.verify',
        JSON.stringify({ rules: [{ field: 'a', op: 'exists' }, { field: 'b', op: 'gt', value: 1 }], onInvalid: 'reject' }),
      ),
    ).toBe('2 rules · reject');
    expect(
      pipeSummary('transform.condition', JSON.stringify({ field: 'temp_c', operator: 'greaterThanOrEqual', value: 15 })),
    ).toBe('if temp_c greaterThanOrEqual 15');
    expect(
      pipeSummary('transform.condition', JSON.stringify({ field: 'amount', op: 'gt', value: 0 })),
    ).toBe('if amount gt 0');
    expect(
      pipeSummary('transform.map', JSON.stringify({ mappings: { a: 'x', b: 'y', c: 'z', d: 'w' } })),
    ).toBe('map: a, b, c (+1)');
    expect(
      pipeSummary('transform.dedupe', JSON.stringify({ keys: ['tenant_id', 'user_id'], keep: 'first' })),
    ).toBe('dedupe: tenant_id, user_id (first)');
    expect(
      pipeSummary(
        'transform.aggregate',
        JSON.stringify({ groupBy: ['region'], metrics: [{ fn: 'count', as: 'n' }, { fn: 'sum', field: 'amount', as: 'total' }] }),
      ),
    ).toBe('group: region · 2 metrics');
    expect(
      pipeSummary('transform.redact', JSON.stringify({ fields: ['email', 'ssn'], strategy: 'mask' })),
    ).toBe('mask: email, ssn');
    expect(
      pipeSummary('transform.split', JSON.stringify({ field: '_endpoint' })),
    ).toBe('split by: _endpoint');
    expect(
      pipeSummary('logic.loop', JSON.stringify({ size: 5 })),
    ).toBe('chunk size: 5');
    expect(
      pipeSummary(
        'transform.db.lookup',
        JSON.stringify({
          mode: 'single',
          targetField: 'customer',
          sql: 'SELECT name FROM customers WHERE id = :id\nLIMIT 1',
        }),
      ),
    ).toBe('lookup (single → customer) · SELECT name FROM customers WHERE id = :id');
    expect(
      pipeSummary(
        'sink.notify.chat',
        JSON.stringify({ provider: 'slack', mode: 'summary', severity: 'warning' }),
      ),
    ).toBe('Slack · summary · warning');
  });

  it('summarizes json sink, switch router, and sort pipes', () => {
    expect(
      pipeSummary(
        'sink.file.json',
        JSON.stringify({ path: 'out.ndjson', format: 'ndjson', mode: 'overwrite' }),
      ),
    ).toBe('NDJSON → out.ndjson');
    expect(
      pipeSummary(
        'sink.file.json',
        JSON.stringify({ path: 'events.ndjson', format: 'ndjson', mode: 'append' }),
      ),
    ).toBe('NDJSON → events.ndjson (append)');
    expect(
      pipeSummary(
        'sink.file.json',
        JSON.stringify({ path: 'report.json', format: 'array', mode: 'overwrite' }),
      ),
    ).toBe('JSON[] → report.json');
    expect(
      pipeSummary(
        'logic.switch',
        JSON.stringify({
          cases: [
            { port: 'case1', field: 'tier', op: 'equals', value: 'vip' },
            { port: 'case2', field: 'tier', op: 'equals', value: 'pro' },
            { port: 'case3', field: 'tier', op: 'equals', value: 'free' },
          ],
          firstMatchOnly: true,
        }),
      ),
    ).toBe('3 cases + default');
    expect(
      pipeSummary(
        'logic.switch',
        JSON.stringify({
          cases: [{ port: 'case1', field: 'flag', op: 'exists' }],
          firstMatchOnly: false,
        }),
      ),
    ).toBe('1 case + default · all');
    expect(
      pipeSummary(
        'transform.sort',
        JSON.stringify({
          keys: [{ field: 'amount', direction: 'desc' }],
          limit: 10,
        }),
      ),
    ).toBe('amount desc · top 10');
    expect(
      pipeSummary(
        'transform.sort',
        JSON.stringify({
          keys: [
            { field: 'region', direction: 'asc' },
            { field: 'amount', direction: 'desc' },
            { field: 'id', direction: 'asc' },
          ],
          limit: 25,
          offset: 50,
        }),
      ),
    ).toBe('region asc, amount desc (+1) · top 25 · skip 50');
  });

  it('summarizes Batch 3 FoxSchema-native pipes (db-poll, compare, snapshot)', () => {
    expect(
      pipeSummary(
        'source.trigger.db-poll',
        JSON.stringify({
          watermarkColumn: 'updated_at',
          sql: 'SELECT id, updated_at FROM events WHERE updated_at > :cursor\nORDER BY updated_at ASC',
        }),
      ),
    ).toBe('watermark: updated_at · SELECT id, updated_at FROM events WHERE updated_at > :cursor');
    expect(
      pipeSummary(
        'source.foxschema.compare',
        JSON.stringify({ mode: 'summary', onlyOnDrift: true, includeStatements: false }),
      ),
    ).toBe('summary · drift only');
    expect(
      pipeSummary(
        'source.foxschema.compare',
        JSON.stringify({ mode: 'changes', includeStatements: true }),
      ),
    ).toBe('changes · + SQL');
    expect(
      pipeSummary(
        'sink.foxschema.snapshot',
        JSON.stringify({ onlyWhenInputNonEmpty: true }),
      ),
    ).toBe('snapshot · on drift');
    expect(
      pipeSummary(
        'sink.foxschema.snapshot',
        JSON.stringify({ label: 'Nightly backup', onlyWhenInputNonEmpty: true }),
      ),
    ).toBe('Nightly backup · on drift');
  });
});

describe('PipeNode', () => {
  it('renders role badge, pipe id, config summary, and named output port labels', () => {
    renderNode({
      pipeId: 'verify_city',
      role: 'transform',
      type: 'transform.verify',
      intent: 'Check population >= 10000',
      config: JSON.stringify({
        rules: [{ field: 'population', op: 'gte', value: 10000 }],
        onInvalid: 'reject',
      }),
      outputs: [
        { name: 'out', type: 'records' },
        { name: 'rejects', type: 'records' },
      ],
    });

    expect(screen.getByText('verify_city')).toBeTruthy();
    expect(screen.getByText('transform.verify')).toBeTruthy();
    expect(screen.getByText('1 rule · reject')).toBeTruthy();
    expect(screen.getByText('Out')).toBeTruthy();
    expect(screen.getByText('Rejects')).toBeTruthy();
  });

  it('renders custom pipe name as the title when provided', () => {
    renderNode({
      pipeId: 'http_fetch_1',
      name: 'Fetch Weather Data',
      role: 'source',
      type: 'source.api.http',
      config: JSON.stringify({ url: 'https://example.com/weather' }),
    });

    expect(screen.getByText('Fetch Weather Data')).toBeTruthy();
    expect(screen.getByText('api.http')).toBeTruthy();
  });

  it('renders all five multi-port handles and labels for logic.switch', () => {
    renderNode({
      pipeId: 'route_tier',
      role: 'transform',
      type: 'logic.switch',
      config: JSON.stringify({
        cases: [
          { port: 'case1', field: 'tier', op: 'equals', value: 'vip' },
          { port: 'case2', field: 'tier', op: 'equals', value: 'pro' },
        ],
        firstMatchOnly: true,
      }),
      outputs: [
        { name: 'case1', type: 'records' },
        { name: 'case2', type: 'records' },
        { name: 'case3', type: 'records' },
        { name: 'case4', type: 'records' },
        { name: 'default', type: 'records' },
      ],
    });

    expect(screen.getByText('2 cases + default')).toBeTruthy();
    for (const [portId, label] of [
      ['case1', 'Case 1'],
      ['case2', 'Case 2'],
      ['case3', 'Case 3'],
      ['case4', 'Case 4'],
      ['default', 'Default'],
    ]) {
      expect(screen.getByTestId(`handle-${portId}`)).toBeTruthy();
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it('renders source.trigger.db-poll as a Source node with watermark summary', () => {
    renderNode({
      pipeId: 'poll_orders',
      role: 'source',
      type: 'source.trigger.db-poll',
      config: JSON.stringify({
        watermarkColumn: 'updated_at',
        sql: 'SELECT id, updated_at FROM orders WHERE updated_at > :cursor',
      }),
      inputs: [],
      outputs: [{ name: 'out', type: 'records' }],
    });

    expect(screen.getByText('Source')).toBeTruthy();
    expect(
      screen.getByText('watermark: updated_at · SELECT id, updated_at FROM orders WHERE updated_at > :cursor'),
    ).toBeTruthy();
  });
});

describe('PipeNode problems and run status', () => {
  it('marks a failed pipe with a badge and its error message', () => {
    const { container } = renderNode({
      runStatus: 'failed',
      issue: { kind: 'run-failed', message: 'sandboxed code failed: boom' },
    });
    const node = container.querySelector('.pipe-node')!;
    expect(node.className).toContain('has-issue');
    expect(node.getAttribute('data-issue')).toBe('run-failed');
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('sandboxed code failed: boom')).toBeTruthy();
  });

  it('labels a pipe that only stopped because of another failure', () => {
    renderNode({
      runStatus: 'failed',
      issue: { kind: 'run-stopped', causeId: 'main::paid', message: 'Stopped because paid failed.' },
    });
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.getByText('Stopped because paid failed.')).toBeTruthy();
  });

  it('shows run status without a problem, and nothing when there is neither', () => {
    const { container, unmount } = renderNode({ runStatus: 'success' });
    expect(container.querySelector('.pipe-node')!.className).toContain('run-success');
    expect(container.querySelector('.pipe-issue-badge')).toBeNull();
    unmount();
    const plain = renderNode();
    expect(plain.container.querySelector('.pipe-node')!.className).not.toMatch(/has-issue|run-/);
  });
});
