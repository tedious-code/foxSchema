/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure TypeScript contract shared between the SQL Editor and Workflow features
 * so queries can move back and forth without creating a static import cycle.
 */

export type WorkflowSqlTargetKind = 'pipe' | 'cron-sql' | 'sql-lookup' | 'db-poll';

/** Identifies the exact workflow step or trigger a SQL Editor tab is linked to. */
export interface WorkflowSqlOrigin {
  workflowId: string;
  workflowName?: string;
  targetKind: WorkflowSqlTargetKind;
  /** Canvas node id (`pipelineId::pipeId`) for pipe-backed SQL steps. */
  nodeId?: string;
  /** Trigger id for Schedule triggers running in SQL mode. */
  triggerId?: string;
  /** Human-readable step or trigger label shown in the SQL Editor link banner. */
  label: string;
  /** Saved FoxSchema connection id linked at the time the query was opened. */
  connectionId?: string | null;
}

/** Updated SQL (and optional connection) sent from SQL Editor back to Workflow Designer. */
export interface WorkflowSqlPatch {
  origin: WorkflowSqlOrigin;
  sql: string;
  connectionId?: string | null;
  connectionName?: string | null;
}

/** True when two origins point at the exact same workflow step or trigger. */
export function sameWorkflowSqlOrigin(
  a: WorkflowSqlOrigin | null | undefined,
  b: WorkflowSqlOrigin | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.workflowId === b.workflowId &&
    a.targetKind === b.targetKind &&
    (a.nodeId ?? '') === (b.nodeId ?? '') &&
    (a.triggerId ?? '') === (b.triggerId ?? '')
  );
}
