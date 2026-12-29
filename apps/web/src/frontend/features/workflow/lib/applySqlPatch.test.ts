/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { connectionCredentialId } from '@foxschema/shared';
import type { PipeNodeType } from '../components/PipeNode';
import type { WorkflowTrigger } from './triggers';
import { applySqlPatchToDesignerState } from './applySqlPatch';

function makeNode(overrides: Partial<PipeNodeType['data']> & { id: string }): PipeNodeType {
  const { id, ...data } = overrides;
  return {
    id,
    type: 'pipe',
    position: { x: 0, y: 0 },
    data: {
      pipelineId: 'main',
      pipeId: id.includes('::') ? id.split('::')[1]! : id,
      role: 'source',
      type: 'source.db.sql',
      config: JSON.stringify({ dialect: 'postgres', sql: 'SELECT 1;' }, null, 2),
      concurrency: 1,
      retryAttempts: 3,
      credentialId: connectionCredentialId('conn-1'),
      inputs: [],
      outputs: [{ name: 'out', type: 'record' }],
      ...data,
    },
  };
}

describe('applySqlPatchToDesignerState', () => {
  it('patches a SQL pipe node config.sql and preserves credentialId when unchanged', () => {
    const nodes = [makeNode({ id: 'main::run_sql' })];
    const result = applySqlPatchToDesignerState({
      nodes,
      triggers: [],
      pendingDraftConnections: [],
      patch: {
        origin: {
          workflowId: 'wf-1',
          targetKind: 'pipe',
          nodeId: 'main::run_sql',
          label: 'Run SQL Query',
          connectionId: 'conn-1',
        },
        sql: 'SELECT * FROM orders LIMIT 10;',
        connectionId: 'conn-1',
        connectionName: 'Prod DB',
      },
    });

    expect(result.applied).toBe(true);
    expect(result.selectedNodeId).toBe('main::run_sql');
    expect(JSON.parse(result.nodes[0]!.data.config)).toEqual({
      dialect: 'postgres',
      sql: 'SELECT * FROM orders LIMIT 10;',
    });
    expect(result.nodes[0]!.data.credentialId).toBe(connectionCredentialId('conn-1'));
    expect(result.pendingDraftConnections).toEqual([]);
  });

  it('updates credentialId and queues pendingDraftConnections when connection changes on sql-lookup', () => {
    const nodes = [
      makeNode({
        id: 'main::lookup_1',
        type: 'transform.db.lookup',
        role: 'transform',
        config: JSON.stringify({ sql: 'SELECT name FROM users WHERE id = :id', connectionId: 'legacy-1' }),
      }),
    ];
    const result = applySqlPatchToDesignerState({
      nodes,
      triggers: [],
      pendingDraftConnections: [],
      patch: {
        origin: {
          workflowId: 'wf-1',
          targetKind: 'sql-lookup',
          nodeId: 'main::lookup_1',
          label: 'Lookup Customer',
        },
        sql: 'SELECT name, tier FROM users WHERE id = :id LIMIT 1',
        connectionId: 'conn-2',
        connectionName: 'Analytics DB',
      },
    });

    expect(result.applied).toBe(true);
    expect(result.nodes[0]!.data.credentialId).toBe(connectionCredentialId('conn-2'));
    const parsed = JSON.parse(result.nodes[0]!.data.config);
    expect(parsed.sql).toBe('SELECT name, tier FROM users WHERE id = :id LIMIT 1');
    expect(parsed.connectionId).toBeUndefined();
    expect(result.pendingDraftConnections).toEqual([{ id: 'conn-2', name: 'Analytics DB' }]);
  });

  it('patches a db-poll node config.sql', () => {
    const nodes = [
      makeNode({
        id: 'main::poll_1',
        type: 'source.trigger.db-poll',
        config: JSON.stringify({ sql: 'SELECT id FROM events', watermarkColumn: 'id' }),
      }),
    ];
    const result = applySqlPatchToDesignerState({
      nodes,
      triggers: [],
      pendingDraftConnections: [],
      patch: {
        origin: {
          workflowId: 'wf-1',
          targetKind: 'db-poll',
          nodeId: 'main::poll_1',
          label: 'Poll Events',
        },
        sql: 'SELECT id, updated_at FROM events WHERE updated_at > :cursor ORDER BY updated_at ASC',
      },
    });

    expect(result.applied).toBe(true);
    expect(JSON.parse(result.nodes[0]!.data.config)).toEqual({
      sql: 'SELECT id, updated_at FROM events WHERE updated_at > :cursor ORDER BY updated_at ASC',
      watermarkColumn: 'id',
    });
  });

  it('patches a cron-sql trigger script, selects bound trigger node, and queues changed connection', () => {
    const nodes = [
      makeNode({
        id: 'main::sched_node',
        type: 'source.trigger.cron',
        config: JSON.stringify({ triggerId: 'sched-1' }),
      }),
    ];
    const triggers: WorkflowTrigger[] = [
      {
        id: 'sched-1',
        kind: 'cron',
        enabled: false,
        cron: '0 * * * *',
        timezone: 'UTC',
        catchUp: 'none',
        executionType: 'sql',
        sql: {
          credentialId: connectionCredentialId('conn-1'),
          script: 'SELECT 1;',
          onlyWhenRows: true,
          transaction: false,
          maxRows: 500,
        },
      },
    ];

    const result = applySqlPatchToDesignerState({
      nodes,
      triggers,
      pendingDraftConnections: [],
      patch: {
        origin: {
          workflowId: 'wf-1',
          targetKind: 'cron-sql',
          triggerId: 'sched-1',
          label: 'Schedule Trigger',
        },
        sql: 'SELECT id FROM pending_jobs LIMIT 100;',
        connectionId: 'conn-3',
        connectionName: 'Jobs DB',
      },
    });

    expect(result.applied).toBe(true);
    expect(result.selectedNodeId).toBe('main::sched_node');
    expect(result.focusTriggerId).toBe('sched-1');
    const patched = result.triggers[0]!;
    expect(patched.kind).toBe('cron');
    if (patched.kind === 'cron') {
      expect(patched.sql?.script).toBe('SELECT id FROM pending_jobs LIMIT 100;');
      expect(patched.sql?.credentialId).toBe(connectionCredentialId('conn-3'));
      expect(patched.sql?.maxRows).toBe(500);
    }
    expect(result.pendingDraftConnections).toEqual([{ id: 'conn-3', name: 'Jobs DB' }]);
  });

  it('returns applied=false cleanly when the target node or trigger is missing', () => {
    const result = applySqlPatchToDesignerState({
      nodes: [],
      triggers: [],
      pendingDraftConnections: [],
      patch: {
        origin: {
          workflowId: 'wf-1',
          targetKind: 'pipe',
          nodeId: 'main::deleted_node',
          label: 'Deleted Step',
        },
        sql: 'SELECT 1;',
      },
    });
    expect(result.applied).toBe(false);
    expect(result.message).toContain('Deleted Step');
  });
});
