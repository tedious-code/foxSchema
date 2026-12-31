/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, useState } from 'react';
import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { api } from '../api/engineClient';
import { toast } from '../lib/notify';
import { useWorkflowUiStore } from '../store/workflowUiStore';
import { WorkflowDesigner } from './WorkflowDesigner';

vi.mock('../api/engineClient', () => ({
  api: {
    getWorkflow: vi.fn(),
    save: vi.fn(async () => ({ ok: true })),
  },
}));

const grantConnection = vi.fn(async (id: string) => ({ ok: true, credentialId: `foxschema-${id}` }));
vi.mock('../api/workflowApi', () => ({
  workflowConnections: {
    grant: (id: string) => grantConnection(id),
  },
}));

const fitViewMock = vi.fn(async () => true);

vi.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ReactFlow: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="react-flow-stub">{children}</div>
  ),
  Background: () => null,
  Controls: () => null,
  MiniMap: () => <div data-testid="react-flow-minimap-stub" />,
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
    fitView: fitViewMock,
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
  useWorkflowUiStore.setState({
    view: 'designer',
    busy: false,
    workflowId: 'demo-wf',
    designerDraft: null,
    incomingDraft: null,
  });
  vi.clearAllMocks();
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

  it('preserves loaded workflow graph and unsaved stage edits across unmount and remount', async () => {
    vi.mocked(api.getWorkflow).mockResolvedValue({
      id: 'demo-schema-drift-guard',
      name: 'Schema Drift Guard',
      pipelines: [
        {
          id: 'drift-check',
          name: 'Drift Check',
          pipes: [
            { id: 'compare_1', name: 'Compare DBs', type: 'source.foxschema.compare', config: {} },
            { id: 'notify_1', name: 'Notify Slack', type: 'sink.notify.chat', config: {}, dependsOn: ['compare_1'] },
          ],
        },
      ],
      triggers: [
        { id: 'manual', kind: 'manual', enabled: true },
        { id: 'nightly', kind: 'cron', enabled: true, schedule: '0 2 * * *' },
      ],
    } as never);

    useWorkflowUiStore.setState({
      view: 'designer',
      busy: false,
      workflowId: 'demo-schema-drift-guard',
      designerDraft: null,
    });

    const first = render(<WorkflowDesigner />);

    // Load saved workflow into the designer.
    fireEvent.click(screen.getByTestId('workflow-designer-load'));
    await waitFor(() => {
      const select = screen.getByTestId('workflow-designer-stage-select') as HTMLSelectElement;
      expect(select.options[0]?.textContent).toContain('Drift Check · 2 pipes');
    });
    expect(screen.getByTestId('workflow-designer-triggers').textContent).toContain('2');

    // Make an unsaved edit (add a second stage) before switching away.
    fireEvent.click(screen.getByTestId('workflow-designer-add-stage'));
    expect((screen.getByTestId('workflow-designer-stage-select') as HTMLSelectElement).options).toHaveLength(2);

    // Simulate navigating away (Workflow -> Utilities -> Workflow): unmount then remount.
    first.unmount();
    render(<WorkflowDesigner />);

    const restoredSelect = screen.getByTestId('workflow-designer-stage-select') as HTMLSelectElement;
    expect(restoredSelect.options).toHaveLength(2);
    expect(restoredSelect.options[0]?.textContent).toContain('Drift Check · 2 pipes');
    expect(screen.getByTestId('workflow-designer-triggers').textContent).toContain('2');
    expect((screen.getByTestId('workflow-designer-id') as HTMLInputElement).value).toBe(
      'demo-schema-drift-guard',
    );
  });
});

describe('a workflow drafted by the AI', () => {
  const draft = { id: 'copy-1', name: 'Copy customers', pipelines: [{ id: 'copy', name: 'Copy', pipes: [], edges: [] }] };
  const arrive = () => act(() => useWorkflowUiStore.getState().setIncomingDraft(draft));

  it('opens unsaved on an untouched canvas', async () => {
    render(<WorkflowDesigner />);
    arrive();
    expect(screen.queryByTestId('workflow-incoming-dialog')).toBeNull();
    await waitFor(() => expect(useWorkflowUiStore.getState().workflowId).toBe('copy-1'));
    // Never the same as what was saved: nothing was.
    expect(useWorkflowUiStore.getState().designerDraft?.savedSnapshot).toBe('');
    expect(useWorkflowUiStore.getState().incomingDraft).toBeNull();
  });

  it('asks before it replaces changes that are not saved', async () => {
    render(<WorkflowDesigner />);
    arrive();
    await waitFor(() => expect(useWorkflowUiStore.getState().workflowId).toBe('copy-1'));
    act(() => useWorkflowUiStore.getState().setIncomingDraft({ ...draft, id: 'copy-2' }));
    fireEvent.click(await screen.findByTestId('workflow-incoming-keep'));
    expect(useWorkflowUiStore.getState().workflowId).toBe('copy-1');
    act(() => useWorkflowUiStore.getState().setIncomingDraft({ ...draft, id: 'copy-2' }));
    fireEvent.click(await screen.findByTestId('workflow-incoming-open'));
    await waitFor(() => expect(useWorkflowUiStore.getState().workflowId).toBe('copy-2'));
    expect(screen.queryByTestId('workflow-incoming-dialog')).toBeNull();
  });

  it('defers granting draft connections until the user clicks Save', async () => {
    const draftWithConn = {
      id: 'copy-conn',
      name: 'Copy with conn',
      pipelines: [
        {
          id: 'copy',
          name: 'Copy',
          pipes: [
            {
              id: 'read',
              role: 'source',
              type: 'source.db.sql',
              credentialId: 'foxschema-conn-a',
              config: { sql: 'SELECT 1' },
            },
          ],
          edges: [],
        },
      ],
    };
    render(<WorkflowDesigner />);
    act(() =>
      useWorkflowUiStore.getState().setIncomingDraft(draftWithConn, [
        { id: 'conn-a', name: 'shop' },
        { id: 'conn-unused', name: 'unused' },
      ]),
    );
    await waitFor(() => expect(useWorkflowUiStore.getState().workflowId).toBe('copy-conn'));
    // Opening the draft must not grant any connection.
    expect(grantConnection).not.toHaveBeenCalled();

    // Saving grants only the connection still referenced by the workflow.
    fireEvent.click(screen.getByTestId('workflow-designer-save'));
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    expect(grantConnection).toHaveBeenCalledTimes(1);
    expect(grantConnection).toHaveBeenCalledWith('conn-a');
  });

  it('auto-fits the canvas when loading a workflow document', async () => {
    render(<WorkflowDesigner />);
    arrive();
    await waitFor(() => expect(useWorkflowUiStore.getState().workflowId).toBe('copy-1'));
    await waitFor(() =>
      expect(fitViewMock).toHaveBeenCalledWith({ padding: '20%', duration: 150 }),
    );
  });

  it('applies pendingSqlPatch and fires the success toast strictly once under React StrictMode', async () => {
    const toastSuccess = vi.spyOn(toast, 'success');
    const draftWithSql = {
      id: 'sql-wf',
      name: 'SQL WF',
      pipelines: [
        {
          id: 'main',
          name: 'Main',
          pipes: [
            {
              id: 'run_sql',
              role: 'source',
              type: 'source.db.sql',
              config: { dialect: 'sqlite', sql: 'SELECT 1;' },
            },
          ],
          edges: [],
        },
      ],
    };

    render(
      <StrictMode>
        <WorkflowDesigner />
      </StrictMode>,
    );

    act(() => useWorkflowUiStore.getState().setIncomingDraft(draftWithSql));
    await waitFor(() => expect(useWorkflowUiStore.getState().workflowId).toBe('sql-wf'));

    toastSuccess.mockClear();
    act(() =>
      useWorkflowUiStore.getState().setPendingSqlPatch({
        origin: {
          workflowId: 'sql-wf',
          workflowName: 'SQL WF',
          targetKind: 'pipe',
          nodeId: 'main::run_sql',
          label: 'Run SQL Query',
        },
        sql: 'SELECT 2;',
      }),
    );

    await waitFor(() => expect(useWorkflowUiStore.getState().pendingSqlPatch).toBeNull());
    const sqlToastCalls = toastSuccess.mock.calls.filter(
      (call) => call[0] === 'Updated SQL from SQL Editor',
    );
    expect(sqlToastCalls).toHaveLength(1);
    toastSuccess.mockRestore();
  });
});
