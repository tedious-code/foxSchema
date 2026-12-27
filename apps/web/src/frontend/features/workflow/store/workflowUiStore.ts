/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which Workflow pane is open, the workflow being designed, and the workflow
 * whose log is open.
 */
import { create } from 'zustand';
import type { Edge } from '@xyflow/react';
import type { WorkflowDef } from '@foxschema/workflow-engine/definitions';
import type { WorkflowDependency } from '../components/DependenciesDialog';
import type { PipeNodeType } from '../components/PipeNode';
import type { WorkflowSettings } from '../components/WorkflowSettingsDialog';
import type { OverlapPolicy, WorkflowTrigger } from '../lib/triggers';

export type WorkflowPane = 'designer' | 'workflows' | 'runs' | 'variables' | 'credentials' | 'engine' | 'logs';

/**
 * In-memory snapshot of the designer canvas so switching top-level app views
 * (e.g. Workflow → Utilities → Workflow) preserves both loaded workflows and
 * unsaved edits instead of resetting the canvas to an empty Pipeline 1.
 */
export interface DesignerDraft {
  workflowId: string;
  nodes: PipeNodeType[];
  edges: Edge[];
  pipelines: Array<{ id: string; name: string; task?: string }>;
  activePipelineId: string;
  dependencies: WorkflowDependency[];
  triggers: WorkflowTrigger[];
  overlapPolicy: OverlapPolicy;
  carried: Partial<Pick<WorkflowDef, 'version' | 'origin' | 'errorHandler'> & { name?: string }>;
  workflowSettings: WorkflowSettings;
  savedSnapshot: string | null;
  debugRunId: string | null;
  executionCollapsed: boolean;
}

/**
 * Panes reached from another pane rather than the menu. The menu highlights,
 * and the permission check uses, the pane they belong to.
 */
export const PANE_PARENT: Partial<Record<WorkflowPane, WorkflowPane>> = { logs: 'workflows' };

interface WorkflowUiState {
  view: WorkflowPane;
  busy: boolean;
  workflowId: string;
  /** The workflow the Logs pane shows. */
  logsWorkflowId: string | null;
  /** Last designer canvas state kept across top-level route switches. */
  designerDraft: DesignerDraft | null;
  /** A workflow drafted elsewhere, until the designer takes it. */
  incomingDraft: Record<string, unknown> | null;
  setView: (view: WorkflowPane) => void;
  /** Open one workflow's log. */
  openLogs: (workflowId: string) => void;
  setBusy: (busy: boolean) => void;
  setWorkflowId: (id: string) => void;
  setDesignerDraft: (draft: DesignerDraft | null) => void;
  setIncomingDraft: (draft: Record<string, unknown> | null) => void;
}

export const useWorkflowUiStore = create<WorkflowUiState>((set) => ({
  view: 'designer',
  busy: false,
  workflowId: 'my-workflow',
  logsWorkflowId: null,
  designerDraft: null,
  incomingDraft: null,
  setView: (view) => set({ view }),
  openLogs: (logsWorkflowId) => set({ view: 'logs', logsWorkflowId }),
  setBusy: (busy) => set({ busy }),
  setWorkflowId: (workflowId) => set({ workflowId }),
  setDesignerDraft: (designerDraft) => set({ designerDraft }),
  setIncomingDraft: (incomingDraft) => set({ incomingDraft }),
}));
