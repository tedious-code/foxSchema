/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure helper that applies an edited SQL query from the SQL Editor back onto
 * the Workflow Designer's in-memory nodes/triggers draft without saving or
 * eagerly granting workspace connections.
 */
import { connectionCredentialId } from '@foxschema/shared';
import type { WorkflowSqlPatch } from '@/shared/lib/sqlWorkflowBridge';
import type { PipeNodeType } from '../components/PipeNode';
import type { DraftConnectionRef } from '../store/workflowUiStore';
import { createCronSql, type WorkflowTrigger } from './triggers';

export interface ApplySqlPatchInput {
  nodes: PipeNodeType[];
  triggers: WorkflowTrigger[];
  pendingDraftConnections: readonly DraftConnectionRef[];
  patch: WorkflowSqlPatch;
}

export interface ApplySqlPatchResult {
  applied: boolean;
  nodes: PipeNodeType[];
  triggers: WorkflowTrigger[];
  pendingDraftConnections: DraftConnectionRef[];
  selectedNodeId: string | null;
  focusTriggerId: string | null;
  message?: string;
}

function parseConfig(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { ...(parsed as Record<string, unknown>) }
      : {};
  } catch {
    return {};
  }
}

function appendPendingConnection(
  list: readonly DraftConnectionRef[],
  id: string,
  name?: string | null,
): DraftConnectionRef[] {
  if (list.some((c) => c.id === id)) return [...list];
  return [...list, { id, name: name?.trim() || id }];
}

export function applySqlPatchToDesignerState({
  nodes,
  triggers,
  pendingDraftConnections,
  patch,
}: ApplySqlPatchInput): ApplySqlPatchResult {
  const { origin, sql, connectionId, connectionName } = patch;
  const nextCredId = connectionId ? connectionCredentialId(connectionId) : null;

  if (origin.targetKind === 'cron-sql') {
    const triggerIndex = triggers.findIndex(
      (t) => t.kind === 'cron' && t.id === origin.triggerId,
    );
    if (triggerIndex < 0) {
      return {
        applied: false,
        nodes,
        triggers,
        pendingDraftConnections: [...pendingDraftConnections],
        selectedNodeId: null,
        focusTriggerId: null,
        message: `Could not find schedule trigger "${origin.triggerId ?? origin.label}" in this workflow.`,
      };
    }

    const current = triggers[triggerIndex]!;
    if (current.kind !== 'cron') {
      return {
        applied: false,
        nodes,
        triggers,
        pendingDraftConnections: [...pendingDraftConnections],
        selectedNodeId: null,
        focusTriggerId: null,
        message: `Trigger "${origin.triggerId ?? origin.label}" is not a schedule trigger.`,
      };
    }

    const prevSql = current.sql ?? createCronSql();
    const credChanged = Boolean(nextCredId && prevSql.credentialId !== nextCredId);
    const nextTriggers = triggers.map((t, idx) =>
      idx === triggerIndex && t.kind === 'cron'
        ? {
            ...t,
            sql: {
              ...prevSql,
              script: sql,
              ...(credChanged && nextCredId ? { credentialId: nextCredId } : {}),
            },
          }
        : t,
    );

    const nextPending =
      credChanged && connectionId
        ? appendPendingConnection(pendingDraftConnections, connectionId, connectionName)
        : [...pendingDraftConnections];

    const boundNode = nodes.find((n) => {
      if (n.data.type !== 'source.trigger.cron') return false;
      const cfg = parseConfig(n.data.config);
      return cfg.triggerId === origin.triggerId;
    });

    return {
      applied: true,
      nodes,
      triggers: nextTriggers,
      pendingDraftConnections: nextPending,
      selectedNodeId: boundNode?.id ?? null,
      focusTriggerId: origin.triggerId ?? null,
    };
  }

  // Pipe-backed SQL targets: 'pipe' | 'sql-lookup' | 'db-poll'
  const targetId = origin.nodeId;
  const exactIndex = targetId ? nodes.findIndex((n) => n.id === targetId) : -1;
  const nodeIndex =
    exactIndex >= 0
      ? exactIndex
      : targetId
        ? nodes.findIndex((n) => n.data.pipeId === targetId)
        : -1;

  if (nodeIndex < 0) {
    return {
      applied: false,
      nodes,
      triggers,
      pendingDraftConnections: [...pendingDraftConnections],
      selectedNodeId: null,
      focusTriggerId: null,
      message: `Could not find step "${origin.label}" in this workflow.`,
    };
  }

  const targetNode = nodes[nodeIndex]!;
  const config = parseConfig(targetNode.data.config);
  config.sql = sql;

  const credChanged = Boolean(nextCredId && targetNode.data.credentialId !== nextCredId);
  if (credChanged && 'connectionId' in config) {
    delete config.connectionId;
  }

  const nextNodes = nodes.map((n, idx) =>
    idx === nodeIndex
      ? {
          ...n,
          data: {
            ...n.data,
            config: JSON.stringify(config, null, 2),
            ...(credChanged && nextCredId ? { credentialId: nextCredId } : {}),
          },
        }
      : n,
  );

  const nextPending =
    credChanged && connectionId
      ? appendPendingConnection(pendingDraftConnections, connectionId, connectionName)
      : [...pendingDraftConnections];

  return {
    applied: true,
    nodes: nextNodes,
    triggers,
    pendingDraftConnections: nextPending,
    selectedNodeId: targetNode.id,
    focusTriggerId: null,
  };
}
