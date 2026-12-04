/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { useWorkflowUiStore } from '../store/workflowUiStore';
import { WorkflowDesigner } from './WorkflowDesigner';

vi.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ReactFlow: () => <div data-testid="react-flow-stub" />,
  Background: () => null,
  Controls: () => null,
  MiniMap: () => null,
  addEdge: vi.fn((edge, list) => [...list, edge]),
  ConnectionLineType: { SmoothStep: 'smoothstep' },
  MarkerType: { ArrowClosed: 'arrowclosed' },
  SelectionMode: { Partial: 'partial' },
  useNodesState: (initial: unknown[]) => {
    const [nodes, setNodes] = useState(initial);
    return [nodes, setNodes, vi.fn()];
  },
  useEdgesState: (initial: unknown[]) => {
    const [edges, setEdges] = useState(initial);
    return [edges, setEdges, vi.fn()];
  },
  useNodesInitialized: () => true,
  useReactFlow: () => ({
    screenToFlowPosition: (p: { x: number; y: number }) => p,
    fitView: vi.fn(async () => true),
    deleteElements: vi.fn(async () => ({ deletedNodes: [], deletedEdges: [] })),
  }),
}));

vi.mock('../api/engineQueries', () => ({
  useCatalog: () => ({ categories: [], catalog: [] }),
  useCredentials: () => ({ credentials: [], refresh: vi.fn() }),
  useRuns: () => ({ runs: [], refresh: vi.fn() }),
  useMiddlewareCatalog: () => [],
  useWorkflowList: () => [],
  invalidateEngineQueries: vi.fn(),
}));

vi.mock('../hooks/useDebugSamples', () => ({
  useDebugSamples: () => ({
    samples: [],
    status: null,
    error: null,
    pipeStates: {},
    log: [],
  }),
}));

vi.mock('./Inspector', () => ({ Inspector: () => <div data-testid="inspector-stub" /> }));
vi.mock('./ExecutionPanel', () => ({ ExecutionPanel: () => <div data-testid="execution-stub" /> }));
vi.mock('./Palette', () => ({ Palette: () => <div data-testid="palette-stub" /> }));

beforeEach(() => {
  useAuthStore.setState({
    user: {
      id: 'owner',
      email: 'owner@example.com',
      onboardingCompleted: true,
      role: 'owner',
      permissions: [...DEFAULT_ROLE_PERMISSIONS.owner],
    },
    status: 'ready',
    error: null,
    busy: false,
    refreshMe: vi.fn(async () => {}),
  });
  useWorkflowUiStore.setState({ view: 'designer', busy: false, workflowId: 'demo-wf' });
});

describe('WorkflowDesigner stage confirmation dialogs', () => {
  it('asks for confirmation before deleting a stage, allows canceling, and deletes on confirm', () => {
    render(<WorkflowDesigner />);

    // Add a second stage so Delete stage becomes visible.
    fireEvent.click(screen.getByTestId('workflow-designer-add-stage'));
    const stageSelect = screen.getByTestId('workflow-designer-stage-select') as HTMLSelectElement;
    expect(stageSelect.options).toHaveLength(2);

    // Click Delete stage -> opens confirmation dialog instead of deleting immediately.
    fireEvent.click(screen.getByTestId('workflow-designer-delete-stage'));
    const dialog = screen.getByTestId('workflow-delete-stage-dialog');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.textContent).toContain('Pipeline 2');
    expect(stageSelect.options).toHaveLength(2);

    // Cancel keeps the stage.
    fireEvent.click(screen.getByTestId('workflow-delete-stage-cancel'));
    expect(screen.queryByTestId('workflow-delete-stage-dialog')).toBeNull();
    expect(stageSelect.options).toHaveLength(2);

    // Confirm removes the stage.
    fireEvent.click(screen.getByTestId('workflow-designer-delete-stage'));
    fireEvent.click(screen.getByTestId('workflow-delete-stage-confirm'));
    expect(screen.queryByTestId('workflow-delete-stage-dialog')).toBeNull();
    expect(stageSelect.options).toHaveLength(1);
  });
});
