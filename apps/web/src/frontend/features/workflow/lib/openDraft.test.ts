/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkflowUiStore } from '../store/workflowUiStore';
import { applySqlToWorkflowDraft, openWorkflowDraft } from './openDraft';

const grant = vi.fn();
const error = vi.fn();
vi.mock('../api/workflowApi', () => ({ workflowConnections: { grant: (id: string) => grant(id) } }));
vi.mock('../api/engineQueries', () => ({ invalidateEngineQueries: vi.fn() }));
vi.mock('./notify', () => ({ toast: { error: (...args: unknown[]) => error(...args) } }));

beforeEach(() => {
  vi.clearAllMocks();
  useWorkflowUiStore.setState({ incomingDraft: null, pendingSqlPatch: null, view: 'workflows' });
});

describe('openWorkflowDraft', () => {
  it('hands the draft and its connections to the designer without eagerly granting connections', async () => {
    await openWorkflowDraft({ id: 'w' }, [{ id: 'a', name: 'shop' }, { id: 'b', name: 'mart' }]);
    expect(grant).not.toHaveBeenCalled();
    expect(useWorkflowUiStore.getState().incomingDraft).toEqual({ id: 'w' });
    expect(useWorkflowUiStore.getState().incomingDraftConnections).toEqual([
      { id: 'a', name: 'shop' },
      { id: 'b', name: 'mart' },
    ]);
    expect(useWorkflowUiStore.getState().view).toBe('designer');
    expect(error).not.toHaveBeenCalled();
  });
});

describe('applySqlToWorkflowDraft', () => {
  it('queues the SQL patch and switches the workflow pane to designer without granting connections', async () => {
    const patch = {
      origin: {
        workflowId: 'daily-audit',
        workflowName: 'Daily Audit',
        targetKind: 'pipe' as const,
        nodeId: 'main::run_sql',
        label: 'Run SQL Query',
        connectionId: 'conn-1',
      },
      sql: 'SELECT COUNT(*) FROM orders;',
      connectionId: 'conn-2',
      connectionName: 'Reporting DB',
    };
    await applySqlToWorkflowDraft(patch);
    expect(grant).not.toHaveBeenCalled();
    expect(useWorkflowUiStore.getState().pendingSqlPatch).toEqual(patch);
    expect(useWorkflowUiStore.getState().view).toBe('designer');
  });
});
