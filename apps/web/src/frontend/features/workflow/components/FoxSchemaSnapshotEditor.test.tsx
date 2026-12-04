/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowConnectionSummary } from '@foxschema/shared';
import { workflowConnections } from '../api/workflowApi';
import { FoxSchemaSnapshotEditor } from './FoxSchemaSnapshotEditor';

vi.mock('../api/engineQueries', () => ({ invalidateEngineQueries: vi.fn() }));
vi.mock('../api/workflowApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/workflowApi')>()),
  workflowConnections: { list: vi.fn(), grant: vi.fn(), revoke: vi.fn() },
}));

const PROD: WorkflowConnectionSummary = {
  id: 'conn-prod',
  name: 'Prod DB',
  dialect: 'postgres',
  schema: 'public',
  database: 'app_prod',
  hasPassword: true,
  granted: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(workflowConnections.list).mockResolvedValue([PROD]);
  vi.mocked(workflowConnections.grant).mockResolvedValue({
    ok: true,
    credentialId: 'foxschema-conn-prod',
  });
});

describe('FoxSchemaSnapshotEditor', () => {
  it('grants and selects connection and edits schema, label, note, and onlyWhenInputNonEmpty', async () => {
    const onConfigChange = vi.fn();
    render(
      <FoxSchemaSnapshotEditor
        config={{ connectionId: '', onlyWhenInputNonEmpty: false }}
        onConfigChange={onConfigChange}
      />,
    );

    const picker = (await screen.findByLabelText('Target connection')) as HTMLButtonElement;
    await waitFor(() => expect(picker.disabled).toBe(false));
    fireEvent.click(picker);
    fireEvent.click(screen.getByTestId('foxschema-snapshot-connection-option-conn-prod'));
    await waitFor(() => expect(workflowConnections.grant).toHaveBeenCalledWith('conn-prod'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'conn-prod' }),
    );

    fireEvent.change(screen.getByTestId('workflow-foxschema-snapshot-schema'), {
      target: { value: 'billing' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ schema: 'billing' }));

    fireEvent.change(screen.getByTestId('workflow-foxschema-snapshot-label'), {
      target: { value: 'Nightly {{workflow.name}}' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Nightly {{workflow.name}}' }),
    );

    fireEvent.change(screen.getByTestId('workflow-foxschema-snapshot-note'), {
      target: { value: 'Captured before deploy' },
    });
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ note: 'Captured before deploy' }),
    );

    expect(
      screen.getByText(/Pair with Schema Compare \(Only on drift\) to snapshot only when drift is detected/i),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-foxschema-snapshot-only-non-empty'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ onlyWhenInputNonEmpty: true }),
    );
  });

  it('warns inline when label or note references {{secrets.*}}', () => {
    render(
      <FoxSchemaSnapshotEditor
        config={{
          connectionId: 'conn-prod',
          label: 'Leak {{secrets.DB_PASS}}',
          note: 'Token {{secrets.API_KEY}}',
        }}
        onConfigChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('workflow-foxschema-snapshot-label-secret-error')).toBeTruthy();
    expect(screen.getByTestId('workflow-foxschema-snapshot-note-secret-error')).toBeTruthy();
  });
});
