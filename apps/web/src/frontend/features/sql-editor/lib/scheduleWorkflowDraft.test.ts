/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { connectionCredentialId } from '@foxschema/shared';
import {
  SCHEDULE_PRESETS,
  buildScheduledSqlWorkflowDraft,
  detectScheduledSqlPipeKind,
  slugifyWorkflowId,
} from './scheduleWorkflowDraft';

describe('scheduleWorkflowDraft', () => {
  it('exposes the five standard schedule presets', () => {
    expect(SCHEDULE_PRESETS.map((p) => p.cron)).toEqual([
      '*/5 * * * *',
      '*/15 * * * *',
      '0 * * * *',
      '0 9 * * *',
      '0 9 * * 1',
    ]);
  });

  it('auto-detects SELECT queries as source.db.sql and DML/DDL as sink.db.sql', () => {
    expect(detectScheduledSqlPipeKind('SELECT * FROM orders LIMIT 10;')).toBe('source.db.sql');
    expect(detectScheduledSqlPipeKind('WITH a AS (SELECT 1) SELECT * FROM a;')).toBe('source.db.sql');
    expect(detectScheduledSqlPipeKind("UPDATE orders SET status = 'done' WHERE id = 1;")).toBe('sink.db.sql');
    expect(detectScheduledSqlPipeKind('DELETE FROM audit_log WHERE created_at < NOW();')).toBe('sink.db.sql');
    expect(detectScheduledSqlPipeKind('TRUNCATE TABLE temp_stage;')).toBe('sink.db.sql');
  });

  it('slugifies workflow names safely', () => {
    expect(slugifyWorkflowId('Daily Orders Audit!')).toBe('daily-orders-audit');
    expect(slugifyWorkflowId('   ')).toBe('scheduled-sql');
  });

  it('builds a paused cron + enabled manual trigger + source.db.sql workflow draft referencing connectionCredentialId', () => {
    const { document, connections, origin } = buildScheduledSqlWorkflowDraft({
      name: 'Hourly Order Check',
      sql: 'SELECT COUNT(*) FROM orders;',
      connection: { id: 'conn-42', name: 'Prod PG', dialect: 'postgres', schema: 'public' },
      cron: '0 * * * *',
      timezone: 'UTC',
    });

    expect(document.id).toBe('hourly-order-check');
    expect(document.name).toBe('Hourly Order Check');
    expect(document.version).toBe(1);

    const triggers = document.triggers as Array<Record<string, unknown>>;
    expect(triggers).toHaveLength(2);
    expect(triggers[0]).toMatchObject({
      id: 'schedule',
      kind: 'cron',
      enabled: false,
      cron: '0 * * * *',
      timezone: 'UTC',
      catchUp: 'none',
      executionType: 'workflow',
    });
    expect(triggers[1]).toEqual({
      id: 'manual',
      kind: 'manual',
      enabled: true,
    });

    const pipelines = document.pipelines as Array<{
      id: string;
      pipes: Array<Record<string, unknown>>;
      edges: Array<Record<string, unknown>>;
    }>;
    expect(pipelines).toHaveLength(1);
    expect(pipelines[0]!.pipes).toHaveLength(2);
    expect(pipelines[0]!.pipes[0]).toMatchObject({
      id: 'schedule_trigger',
      type: 'source.trigger.cron',
      config: { triggerId: 'schedule' },
    });
    expect(pipelines[0]!.pipes[1]).toMatchObject({
      id: 'run_sql',
      role: 'source',
      type: 'source.db.sql',
      credentialId: connectionCredentialId('conn-42'),
      config: {
        dialect: 'postgres',
        schema: 'public',
        sql: 'SELECT COUNT(*) FROM orders;',
      },
    });
    expect(pipelines[0]!.edges).toEqual([
      { from: 'schedule_trigger', to: 'run_sql', fromPort: 'out' },
    ]);

    expect(connections).toEqual([{ id: 'conn-42', name: 'Prod PG' }]);
    expect(origin).toEqual({
      workflowId: 'hourly-order-check',
      workflowName: 'Hourly Order Check',
      targetKind: 'pipe',
      nodeId: 'main::run_sql',
      label: 'Run SQL Query',
      connectionId: 'conn-42',
    });
  });

  it('builds a sink.db.sql statement step when SQL is a write or pipeKind is overridden', () => {
    const { document, origin } = buildScheduledSqlWorkflowDraft({
      name: 'Nightly Cleanup',
      sql: 'DELETE FROM sessions WHERE expired_at < CURRENT_TIMESTAMP;',
      connection: { id: 'conn-9', name: 'App DB', dialect: 'sqlite' },
      cron: '0 9 * * *',
      timezone: 'America/New_York',
    });

    const pipelines = document.pipelines as Array<{ pipes: Array<Record<string, unknown>> }>;
    expect(pipelines[0]!.pipes[1]).toMatchObject({
      role: 'sink',
      type: 'sink.db.sql',
      credentialId: connectionCredentialId('conn-9'),
      config: {
        dialect: 'sqlite',
        mode: 'statement',
        sql: 'DELETE FROM sessions WHERE expired_at < CURRENT_TIMESTAMP;',
      },
    });
    expect(origin.label).toBe('Run SQL Statement');
  });
});
