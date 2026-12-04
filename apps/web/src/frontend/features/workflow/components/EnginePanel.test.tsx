/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { COMMUNITY_WORKSPACE_ID, DEFAULT_ROLE_PERMISSIONS, type WorkflowEngineConfig } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import {
  fetchWorkflowEngineHealth,
  fetchWorkflowSettings,
  saveWorkflowSettings,
} from '../api/workflowApi';
import { toast } from '../lib/notify';
import { EnginePanel } from './EnginePanel';

vi.mock('../api/workflowApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/workflowApi')>();
  return {
    ...actual,
    fetchWorkflowSettings: vi.fn(),
    saveWorkflowSettings: vi.fn(),
    fetchWorkflowEngineHealth: vi.fn(),
  };
});

vi.mock('../lib/notify', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function makeConfig(overrides: Partial<WorkflowEngineConfig> = {}): WorkflowEngineConfig {
  return {
    state: 'enabled',
    endpoint: '',
    maxParallel: 4,
    onOverlap: 'skip',
    processes: [],
    sinks: [
      { kind: 'events', enabled: false },
      { kind: 'json', enabled: false },
      { kind: 'text', enabled: false },
    ],
    workspaceId: COMMUNITY_WORKSPACE_ID,
    ...overrides,
  };
}

function seedRole(role: 'viewer' | 'owner') {
  useAuthStore.setState({
    user: {
      id: role,
      email: `${role}@example.com`,
      onboardingCompleted: true,
      role,
      permissions: [...DEFAULT_ROLE_PERMISSIONS[role]],
    },
    status: 'ready',
    error: null,
    busy: false,
    refreshMe: vi.fn(async () => {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  seedRole('owner');
  vi.mocked(fetchWorkflowSettings).mockResolvedValue(makeConfig());
  vi.mocked(fetchWorkflowEngineHealth).mockResolvedValue({ ok: true, acceptsRuns: true });
  vi.mocked(saveWorkflowSettings).mockImplementation(async (body) =>
    makeConfig({
      state: body.state ?? 'enabled',
      maxParallel: body.maxParallel ?? 4,
      onOverlap: body.onOverlap ?? 'skip',
      sinks: body.sinks ?? makeConfig().sinks,
    }),
  );
});

describe('EnginePanel', () => {
  it('enables immediately without a confirmation dialog and shows a success toast', async () => {
    vi.mocked(fetchWorkflowSettings).mockResolvedValue(makeConfig({ state: 'disabled' }));
    vi.mocked(fetchWorkflowEngineHealth)
      .mockResolvedValueOnce({ ok: true, acceptsRuns: false })
      .mockResolvedValueOnce({ ok: true, acceptsRuns: true });

    render(<EnginePanel />);
    const badge = await screen.findByTestId('workflow-engine-health');
    expect(badge.textContent).toContain('Disabled — not accepting new runs');

    fireEvent.click(screen.getByTestId('workflow-engine-enabled'));

    await waitFor(() => expect(saveWorkflowSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(saveWorkflowSettings).mock.calls[0]?.[0].state).toBe('enabled');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('enabled'));
    expect(screen.getByTestId('workflow-engine-health').textContent).toContain(
      'Running — accepting new runs',
    );
  });

  it('requires confirmation before disabling and supports Escape to cancel', async () => {
    render(<EnginePanel />);
    await screen.findByTestId('workflow-engine-disabled');

    fireEvent.click(screen.getByTestId('workflow-engine-disabled'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(saveWorkflowSettings).not.toHaveBeenCalled();

    // Escape closes without saving.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveWorkflowSettings).not.toHaveBeenCalled();

    // Confirming persists immediately and updates badge.
    vi.mocked(fetchWorkflowEngineHealth).mockResolvedValue({ ok: true, acceptsRuns: false });
    fireEvent.click(screen.getByTestId('workflow-engine-disabled'));
    fireEvent.click(screen.getByTestId('workflow-engine-confirm-apply'));

    await waitFor(() => expect(saveWorkflowSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(saveWorkflowSettings).mock.calls[0]?.[0].state).toBe('disabled');
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('disabled'));
    expect(screen.getByTestId('workflow-engine-health').textContent).toContain(
      'Disabled — not accepting new runs',
    );
  });

  it('requires confirmation before draining and updates badge to draining', async () => {
    render(<EnginePanel />);
    await screen.findByTestId('workflow-engine-draining');

    vi.mocked(fetchWorkflowEngineHealth).mockResolvedValue({ ok: true, acceptsRuns: false });
    fireEvent.click(screen.getByTestId('workflow-engine-draining'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-engine-confirm-apply'));
    await waitFor(() => expect(saveWorkflowSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(saveWorkflowSettings).mock.calls[0]?.[0].state).toBe('draining');
    expect(screen.getByTestId('workflow-engine-health').textContent).toContain('Draining');
  });

  it('tracks dirty execution settings and disables sink targets when unchecked', async () => {
    render(<EnginePanel />);
    const saveBtn = (await screen.findByTestId('workflow-engine-save')) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect((screen.getByTestId('workflow-engine-target-json') as HTMLInputElement).disabled).toBe(
      true,
    );

    fireEvent.click(screen.getByTestId('workflow-sink-json'));
    expect((screen.getByTestId('workflow-engine-target-json') as HTMLInputElement).disabled).toBe(
      false,
    );
    expect(screen.getByTestId('workflow-engine-unsaved')).toBeTruthy();
    expect(saveBtn.disabled).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() => expect(saveWorkflowSettings).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith('Engine execution settings saved');
  });

  it('shows an error banner with Retry when loading settings fails', async () => {
    vi.mocked(fetchWorkflowSettings)
      .mockRejectedValueOnce(new Error('network offline'))
      .mockResolvedValueOnce(makeConfig());

    render(<EnginePanel />);
    const retryBtn = await screen.findByTestId('workflow-engine-retry');
    expect(screen.getByText(/network offline/i)).toBeTruthy();

    fireEvent.click(retryBtn);
    await screen.findByTestId('workflow-engine-enabled');
  });

  it('renders read-only notice and disables all controls without workflow.admin', async () => {
    seedRole('viewer');
    render(<EnginePanel />);
    await screen.findByTestId('workflow-engine-readonly');

    expect((screen.getByTestId('workflow-engine-enabled') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('workflow-engine-disabled') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('workflow-engine-max-parallel') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('workflow-engine-save') as HTMLButtonElement).disabled).toBe(true);
  });
});
