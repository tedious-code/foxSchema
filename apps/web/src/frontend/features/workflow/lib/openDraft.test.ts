/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkflowUiStore } from '../store/workflowUiStore';
import { openWorkflowDraft } from './openDraft';

const grant = vi.fn();
const error = vi.fn();
vi.mock('../api/workflowApi', () => ({ workflowConnections: { grant: (id: string) => grant(id) } }));
vi.mock('../api/engineQueries', () => ({ invalidateEngineQueries: vi.fn() }));
vi.mock('./notify', () => ({ toast: { error: (...args: unknown[]) => error(...args) } }));

beforeEach(() => {
  vi.clearAllMocks();
  useWorkflowUiStore.setState({ incomingDraft: null });
});

describe('openWorkflowDraft', () => {
  it('links exactly the draft\'s connections and hands it to the designer', async () => {
    grant.mockResolvedValue({ ok: true });
    await openWorkflowDraft({ id: 'w' }, [{ id: 'a', name: 'shop' }, { id: 'b', name: 'mart' }]);
    expect(grant.mock.calls).toEqual([['a'], ['b']]);
    expect(useWorkflowUiStore.getState().incomingDraft).toEqual({ id: 'w' });
    expect(error).not.toHaveBeenCalled();
  });
  it('still opens it, and says which connection could not be linked', async () => {
    grant.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error('Not yours.'));
    await openWorkflowDraft({ id: 'w' }, [{ id: 'a', name: 'shop' }, { id: 'b', name: 'mart' }]);
    expect(error.mock.calls[0]![0]).toContain('mart');
    expect(error.mock.calls[0]![0]).not.toContain('shop');
    expect(useWorkflowUiStore.getState().incomingDraft).toEqual({ id: 'w' });
  });
});
