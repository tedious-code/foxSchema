/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Build an unsaved Workflow Designer draft from a SQL Editor query.
 * Uses `connectionCredentialId(connection.id)` so no raw credentials ever
 * enter the draft, and starts the schedule paused (`enabled: false`) until
 * the user reviews and saves it in Workflow.
 */
import { connectionCredentialId } from '@foxschema/shared';
import { isWriteStatement, splitSqlStatements } from '@/shared/lib/sql-splitter';
import type { WorkflowSqlOrigin } from '@/shared/lib/sqlWorkflowBridge';

export type ScheduledSqlPipeKind = 'source.db.sql' | 'sink.db.sql';

export interface SchedulePreset {
  id: string;
  label: string;
  cron: string;
}

export const SCHEDULE_PRESETS: readonly SchedulePreset[] = [
  { id: 'every-5m', label: 'Every 5 min', cron: '*/5 * * * *' },
  { id: 'every-15m', label: 'Every 15 min', cron: '*/15 * * * *' },
  { id: 'hourly', label: 'Hourly', cron: '0 * * * *' },
  { id: 'daily-9', label: 'Daily at 09:00', cron: '0 9 * * *' },
  { id: 'weekly-mon', label: 'Weekly Mon 09:00', cron: '0 9 * * 1' },
];

export interface ScheduleWorkflowConnection {
  id: string;
  name: string;
  dialect: string;
  schema?: string;
}

export interface BuildScheduledSqlWorkflowInput {
  name: string;
  sql: string;
  connection: ScheduleWorkflowConnection;
  cron: string;
  timezone: string;
  pipeKind?: ScheduledSqlPipeKind;
}

export interface BuiltScheduledSqlWorkflowDraft {
  document: Record<string, unknown>;
  connections: Array<{ id: string; name: string }>;
  origin: WorkflowSqlOrigin;
}

/** Auto-detect whether a SQL buffer is a write/DDL statement or a read query. */
export function detectScheduledSqlPipeKind(
  sql: string,
  dialect?: string,
): ScheduledSqlPipeKind {
  const statements = splitSqlStatements(sql, dialect ? [dialect] : []);
  if (statements.some((s) => isWriteStatement(s.text))) {
    return 'sink.db.sql';
  }
  return 'source.db.sql';
}

/** Convert a display workflow name into a safe URL/engine workflow id. */
export function slugifyWorkflowId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || 'scheduled-sql';
}

export function defaultBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function buildScheduledSqlWorkflowDraft({
  name,
  sql,
  connection,
  cron,
  timezone,
  pipeKind,
}: BuildScheduledSqlWorkflowInput): BuiltScheduledSqlWorkflowDraft {
  const displayName = name.trim() || 'Scheduled SQL';
  const workflowId = slugifyWorkflowId(displayName);
  const resolvedPipeKind = pipeKind ?? detectScheduledSqlPipeKind(sql, connection.dialect);
  const isSink = resolvedPipeKind === 'sink.db.sql';
  const pipeId = 'run_sql';
  const pipelineId = 'main';
  const pipeName = isSink ? 'Run SQL Statement' : 'Run SQL Query';

  const pipeConfig: Record<string, unknown> = {
    dialect: connection.dialect,
    ...(connection.schema ? { schema: connection.schema } : {}),
    ...(isSink ? { mode: 'statement' } : {}),
    sql,
  };

  const document: Record<string, unknown> = {
    version: 1,
    id: workflowId,
    name: displayName,
    origin: 'authored',
    onOverlap: 'skip',
    dependencies: [],
    middleware: [],
    triggers: [
      {
        id: 'schedule',
        kind: 'cron',
        enabled: false,
        cron: cron.trim() || '0 9 * * *',
        timezone: timezone.trim() || 'UTC',
        catchUp: 'none',
        executionType: 'workflow',
      },
      {
        id: 'manual',
        kind: 'manual',
        enabled: true,
      },
    ],
    pipelines: [
      {
        id: pipelineId,
        name: 'Scheduled SQL',
        pipes: [
          {
            id: 'schedule_trigger',
            name: 'Schedule Trigger',
            role: 'source',
            type: 'source.trigger.cron',
            config: { triggerId: 'schedule' },
          },
          {
            id: pipeId,
            name: pipeName,
            role: isSink ? 'sink' : 'source',
            type: resolvedPipeKind,
            credentialId: connectionCredentialId(connection.id),
            config: pipeConfig,
          },
        ],
        edges: [
          {
            from: 'schedule_trigger',
            to: pipeId,
            fromPort: 'out',
          },
        ],
      },
    ],
  };

  return {
    document,
    connections: [{ id: connection.id, name: connection.name || connection.id }],
    origin: {
      workflowId,
      workflowName: displayName,
      targetKind: 'pipe',
      nodeId: `${pipelineId}::${pipeId}`,
      label: pipeName,
      connectionId: connection.id,
    },
  };
}
