/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowConnectionSummary } from '@foxschema/shared';
import { workflowConnections } from '../api/workflowApi';
import { SqlLookupEditor } from './SqlLookupEditor';

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Lookup SQL text" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('@/features/sql-editor/monaco', () => ({ monacoLanguage: (dialect: string) => dialect }));
vi.mock('../lib/jsonEditorOptions', () => ({ JSON_EDITOR_OPTIONS: {}, useJsonEditorTheme: () => 'vs' }));
vi.mock('../api/engineQueries', () => ({ invalidateEngineQueries: vi.fn() }));
vi.mock('../api/workflowApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/workflowApi')>()),
  workflowConnections: { list: vi.fn(), grant: vi.fn(), revoke: vi.fn() },
}));

const WAREHOUSE: WorkflowConnectionSummary = {
  id: 'conn-1',
  name: 'Warehouse',
  dialect: 'postgres',
  schema: 'public',
  database: 'dw',
  hasPassword: true,
  granted: false,
};

beforeEach(() => {
  vi.mocked(workflowConnections.list).mockResolvedValue([WAREHOUSE]);
  vi.mocked(workflowConnections.grant).mockResolvedValue({ ok: true, credentialId: 'foxschema-conn-1' });
});

describe('SqlLookupEditor', () => {
  it('links a saved connection and edits mode, targetField, onMiss, and caching options', async () => {
    const onConfigChange = vi.fn();
    const onCredentialChange = vi.fn();
    render(
      <SqlLookupEditor
        config={{ sql: '', mode: 'single', onMiss: 'pass', cache: true }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={onCredentialChange}
      />,
    );

    const picker = (await screen.findByLabelText('Database')) as HTMLButtonElement;
    await waitFor(() => expect(picker.disabled).toBe(false));
    fireEvent.click(picker);
    fireEvent.click(screen.getByTestId('sql-lookup-connection-option-conn-1'));
    await waitFor(() => expect(onCredentialChange).toHaveBeenCalledWith('foxschema-conn-1'));

    fireEvent.change(screen.getByTestId('workflow-lookup-mode'), { target: { value: 'multi' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ mode: 'multi' }));

    fireEvent.change(screen.getByTestId('workflow-lookup-target-field'), { target: { value: 'customer' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ targetField: 'customer' }));

    fireEvent.change(screen.getByTestId('workflow-lookup-on-miss'), { target: { value: 'reject' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ onMiss: 'reject' }));

    fireEvent.click(screen.getByTestId('workflow-lookup-cache'));
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ cache: false }));
  });

  it('guards starter lookup SQL templates against silently overwriting custom SQL', () => {
    const onConfigChange = vi.fn();
    render(
      <SqlLookupEditor
        config={{ sql: 'SELECT * FROM custom_dim WHERE id = :id' }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('workflow-lookup-template-single-by-id'));
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('workflow-lookup-template-confirm-bar')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-lookup-template-confirm'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ sql: expect.stringContaining('FROM customers') }),
    );
  });

  it('displays config.connectionId when present and clears stale config.connectionId when linking a new connection', async () => {
    const SECOND: WorkflowConnectionSummary = {
      id: 'conn-2',
      name: 'Analytics',
      dialect: 'postgres',
      schema: 'public',
      database: 'analytics',
      hasPassword: true,
      granted: true,
    };
    vi.mocked(workflowConnections.list).mockResolvedValue([WAREHOUSE, SECOND]);
    vi.mocked(workflowConnections.grant).mockResolvedValue({ ok: true, credentialId: 'foxschema-conn-2' });

    const onConfigChange = vi.fn();
    const onCredentialChange = vi.fn();
    render(
      <SqlLookupEditor
        config={{ connectionId: 'foxschema-conn-1', sql: 'SELECT 1' }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={onCredentialChange}
      />,
    );

    const picker = (await screen.findByLabelText('Database')) as HTMLButtonElement;
    await waitFor(() => expect(picker.textContent).toContain('Warehouse'));

    fireEvent.click(picker);
    fireEvent.click(screen.getByTestId('sql-lookup-connection-option-conn-2'));
    await waitFor(() => expect(onCredentialChange).toHaveBeenCalledWith('foxschema-conn-2'));
    expect(onConfigChange).toHaveBeenCalledWith({ sql: 'SELECT 1' });
  });

  it('does not prematurely clamp timeoutMs while typing 5000 and clamps bounds on blur', () => {
    const onConfigChange = vi.fn();
    render(
      <SqlLookupEditor
        config={{ sql: 'SELECT 1' }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={vi.fn()}
      />,
    );

    const timeoutInput = screen.getByTestId('workflow-lookup-timeout-ms') as HTMLInputElement;
    fireEvent.change(timeoutInput, { target: { value: '5' } });
    expect(timeoutInput.value).toBe('5');
    expect(onConfigChange).not.toHaveBeenCalled();

    fireEvent.change(timeoutInput, { target: { value: '5000' } });
    expect(timeoutInput.value).toBe('5000');
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 5000 }));

    fireEvent.change(timeoutInput, { target: { value: '999999' } });
    fireEvent.blur(timeoutInput);
    expect(onConfigChange).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 300000 }));
  });
});
