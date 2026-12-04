/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionPanel } from './ExecutionPanel';
import type { PipeNodeType } from './PipeNode';

const NODE: PipeNodeType = {
  id: 'main::source_1',
  type: 'pipe',
  position: { x: 0, y: 0 },
  data: {
    pipelineId: 'main',
    pipeId: 'source_1',
    name: 'Fetch orders',
    role: 'source',
    type: 'source.db.sql',
    config: '{}',
    concurrency: 1,
    retryAttempts: 3,
    credentialId: '',
    inputs: [],
    outputs: [{ name: 'out', type: 'records' }],
  },
};

describe('ExecutionPanel', () => {
  it('renders keyboard-accessible pipe rows, collapse toggle, and actionable idle Test run CTA', () => {
    const onSelectNode = vi.fn();
    const onRun = vi.fn();
    const onToggleCollapse = vi.fn();

    render(
      <ExecutionPanel
        nodes={[NODE]}
        edges={[]}
        runId={null}
        runStatus={null}
        runError={null}
        pipeStates={{}}
        log={[]}
        selectedNodeId={null}
        onSelectNode={onSelectNode}
        onRun={onRun}
        onToggleCollapse={onToggleCollapse}
      />,
    );

    const row = screen.getByTestId('workflow-execution-pipe-source_1');
    expect(row.tagName).toBe('BUTTON');
    fireEvent.click(row);
    expect(onSelectNode).toHaveBeenCalledWith('main::source_1');

    fireEvent.click(screen.getByTestId('workflow-execution-run-test'));
    expect(onRun).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('workflow-execution-toggle-collapse'));
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
  });
});
