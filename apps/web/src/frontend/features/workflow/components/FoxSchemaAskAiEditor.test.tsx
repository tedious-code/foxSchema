/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowConnectionSummary } from '@foxschema/shared';
import { workflowConnections } from '../api/workflowApi';
import { FoxSchemaAskAiEditor } from './FoxSchemaAskAiEditor';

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

describe('FoxSchemaAskAiEditor', () => {
  it('links the picked connection, keeps the records within 50, and refuses a secret', async () => {
    const onConfigChange = vi.fn();
    const config = { connectionId: '', instruction: 'Use {{ secrets.KEY }}' };
    render(<FoxSchemaAskAiEditor config={config} onConfigChange={onConfigChange} />);
    const picker = (await screen.findByLabelText('About the connection')) as HTMLButtonElement;
    await waitFor(() => expect(picker.disabled).toBe(false));
    fireEvent.click(picker);
    fireEvent.click(screen.getByTestId('foxschema-ask-ai-connection-option-conn-prod'));
    await waitFor(() => expect(onConfigChange).toHaveBeenCalledWith({ ...config, connectionId: 'conn-prod' }));
    expect(workflowConnections.grant).toHaveBeenCalledWith('conn-prod');
    expect(screen.getByTestId('workflow-ask-ai-secret-error')).toBeTruthy();
    fireEvent.change(screen.getByTestId('workflow-ask-ai-max-records'), { target: { value: '500' } });
    expect(onConfigChange).toHaveBeenLastCalledWith({ ...config, maxRecords: 50 });
    fireEvent.change(screen.getByTestId('workflow-ask-ai-mode'), { target: { value: 'deep' } });
    expect(onConfigChange).toHaveBeenLastCalledWith({ ...config, mode: 'deep' });
  });

  it('does not name a connection that could not be linked', async () => {
    vi.mocked(workflowConnections.grant).mockRejectedValue(new Error('Not yours.'));
    const onConfigChange = vi.fn();
    render(<FoxSchemaAskAiEditor config={{ connectionId: '' }} onConfigChange={onConfigChange} />);
    const picker = (await screen.findByLabelText('About the connection')) as HTMLButtonElement;
    await waitFor(() => expect(picker.disabled).toBe(false));
    fireEvent.click(picker);
    fireEvent.click(screen.getByTestId('foxschema-ask-ai-connection-option-conn-prod'));
    await waitFor(() => expect(workflowConnections.grant).toHaveBeenCalled());
    expect(onConfigChange).not.toHaveBeenCalled();
  });
});
