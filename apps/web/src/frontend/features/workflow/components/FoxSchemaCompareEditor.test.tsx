/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowConnectionSummary } from '@foxschema/shared';
import { workflowConnections } from '../api/workflowApi';
import { FoxSchemaCompareEditor } from './FoxSchemaCompareEditor';

vi.mock('../api/engineQueries', () => ({ invalidateEngineQueries: vi.fn() }));
vi.mock('../api/workflowApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/workflowApi')>()),
  workflowConnections: { list: vi.fn(), grant: vi.fn(), revoke: vi.fn() },
}));

const STAGING: WorkflowConnectionSummary = {
  id: 'conn-stg',
  name: 'Staging DB',
  dialect: 'postgres',
  schema: 'public',
  database: 'app_stg',
  hasPassword: true,
  granted: false,
};

const PROD: WorkflowConnectionSummary = {
  id: 'conn-prod',
  name: 'Prod DB',
  dialect: 'postgres',
  schema: 'public',
  database: 'app_prod',
  hasPassword: true,
  granted: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(workflowConnections.list).mockResolvedValue([STAGING, PROD]);
  vi.mocked(workflowConnections.grant).mockImplementation(async (id) => ({
    ok: true,
    credentialId: `foxschema-${id}`,
  }));
});

describe('FoxSchemaCompareEditor', () => {
  it('grants and selects source and target connections and edits schemas and mode flags', async () => {
    const onConfigChange = vi.fn();
    render(
      <FoxSchemaCompareEditor
        config={{
          sourceConnectionId: '',
          targetConnectionId: '',
          mode: 'summary',
          onlyOnDrift: true,
          includeStatements: false,
        }}
        onConfigChange={onConfigChange}
      />,
    );

    const sourcePicker = (await screen.findByLabelText('Source connection')) as HTMLButtonElement;
    await waitFor(() => expect(sourcePicker.disabled).toBe(false));
    fireEvent.click(sourcePicker);
    fireEvent.click(screen.getByTestId('foxschema-compare-source-connection-option-conn-stg'));
    await waitFor(() => expect(workflowConnections.grant).toHaveBeenCalledWith('conn-stg'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ sourceConnectionId: 'conn-stg' }),
    );

    const targetPicker = screen.getByLabelText('Target connection') as HTMLButtonElement;
    fireEvent.click(targetPicker);
    fireEvent.click(screen.getByTestId('foxschema-compare-target-connection-option-conn-prod'));
    await waitFor(() => expect(workflowConnections.grant).toHaveBeenCalledWith('conn-prod'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ targetConnectionId: 'conn-prod' }),
    );

    fireEvent.change(screen.getByTestId('workflow-foxschema-compare-source-schema'), {
      target: { value: 'app' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ sourceSchema: 'app' }));

    fireEvent.change(screen.getByTestId('workflow-foxschema-compare-target-schema'), {
      target: { value: 'app_v2' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ targetSchema: 'app_v2' }));

    expect(screen.getByText(/Quiet mode: emits nothing when schemas match/i)).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-foxschema-compare-only-on-drift'));
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ onlyOnDrift: false }));

    fireEvent.click(screen.getByTestId('workflow-foxschema-compare-include-statements'));
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ includeStatements: true }));

    fireEvent.change(screen.getByTestId('workflow-foxschema-compare-mode'), {
      target: { value: 'changes' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ mode: 'changes' }));
  });

  it('swaps source and target connections and schemas cleanly', async () => {
    const onConfigChange = vi.fn();
    render(
      <FoxSchemaCompareEditor
        config={{
          sourceConnectionId: 'conn-stg',
          targetConnectionId: 'conn-prod',
          sourceSchema: 's1',
          targetSchema: 's2',
        }}
        onConfigChange={onConfigChange}
      />,
    );

    await screen.findByLabelText('Source connection');
    fireEvent.click(screen.getByTestId('workflow-foxschema-compare-swap'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceConnectionId: 'conn-prod',
        targetConnectionId: 'conn-stg',
        sourceSchema: 's2',
        targetSchema: 's1',
      }),
    );
  });
});
