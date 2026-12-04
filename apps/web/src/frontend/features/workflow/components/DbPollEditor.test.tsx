/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowConnectionSummary } from '@foxschema/shared';
import { workflowConnections } from '../api/workflowApi';
import { DbPollEditor } from './DbPollEditor';

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Poll SQL text" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('@/features/sql-editor/monaco', () => ({ monacoLanguage: (dialect: string) => dialect }));
vi.mock('../lib/jsonEditorOptions', () => ({ JSON_EDITOR_OPTIONS: {}, useJsonEditorTheme: () => 'vs' }));
vi.mock('../api/engineQueries', () => ({ invalidateEngineQueries: vi.fn() }));
vi.mock('../api/workflowApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/workflowApi')>()),
  workflowConnections: { list: vi.fn(), grant: vi.fn(), revoke: vi.fn() },
}));

const PRIMARY_DB: WorkflowConnectionSummary = {
  id: 'conn-1',
  name: 'Orders DB',
  dialect: 'postgres',
  schema: 'public',
  database: 'orders',
  hasPassword: true,
  granted: false,
};

const SECONDARY_DB: WorkflowConnectionSummary = {
  id: 'conn-2',
  name: 'Events DB',
  dialect: 'postgres',
  schema: 'events',
  database: 'telemetry',
  hasPassword: true,
  granted: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(workflowConnections.list).mockResolvedValue([PRIMARY_DB, SECONDARY_DB]);
  vi.mocked(workflowConnections.grant).mockResolvedValue({ ok: true, credentialId: 'foxschema-conn-1' });
});

describe('DbPollEditor', () => {
  it('links a saved connection, clears stale config.connectionId, and edits schema and watermarkColumn', async () => {
    vi.mocked(workflowConnections.grant).mockResolvedValue({ ok: true, credentialId: 'foxschema-conn-2' });
    const onConfigChange = vi.fn();
    const onCredentialChange = vi.fn();
    render(
      <DbPollEditor
        config={{
          connectionId: 'foxschema-conn-1',
          sql: 'SELECT id, updated_at FROM events WHERE updated_at > :cursor',
          watermarkColumn: 'updated_at',
        }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={onCredentialChange}
      />,
    );

    const picker = (await screen.findByLabelText('Database')) as HTMLButtonElement;
    await waitFor(() => expect(picker.textContent).toContain('Orders DB'));

    fireEvent.click(picker);
    fireEvent.click(screen.getByTestId('db-poll-connection-option-conn-2'));
    await waitFor(() => expect(onCredentialChange).toHaveBeenCalledWith('foxschema-conn-2'));
    expect(onConfigChange).toHaveBeenCalledWith({
      sql: 'SELECT id, updated_at FROM events WHERE updated_at > :cursor',
      watermarkColumn: 'updated_at',
    });

    fireEvent.change(screen.getByTestId('workflow-db-poll-schema'), { target: { value: 'analytics' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ schema: 'analytics' }));

    fireEvent.change(screen.getByTestId('workflow-db-poll-watermark-column'), { target: { value: 'seq_id' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ watermarkColumn: 'seq_id' }));
  });

  it('handles initialCursor string vs number cleanly without mid-typing coercion friction', () => {
    const onConfigChange = vi.fn();
    render(
      <DbPollEditor
        config={{ sql: 'SELECT id FROM outbox WHERE id > :cursor', watermarkColumn: 'id' }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={vi.fn()}
      />,
    );

    const cursorInput = screen.getByTestId('workflow-db-poll-initial-cursor') as HTMLInputElement;

    // Partial numeric draft '-' should not emit yet
    fireEvent.change(cursorInput, { target: { value: '-' } });
    expect(cursorInput.value).toBe('-');
    expect(onConfigChange).not.toHaveBeenCalled();

    // Clean number emits numeric cursor
    fireEvent.change(cursorInput, { target: { value: '42' } });
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ initialCursor: 42 }));

    // ISO timestamp emits string
    fireEvent.change(cursorInput, { target: { value: '2026-01-01T00:00:00Z' } });
    expect(onConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ initialCursor: '2026-01-01T00:00:00Z' }),
    );

    // Keep-as-text forces numeric text to remain string
    fireEvent.change(cursorInput, { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('workflow-db-poll-initial-cursor-as-text'));
    expect(onConfigChange).toHaveBeenLastCalledWith(expect.objectContaining({ initialCursor: '100' }));
  });

  it('guards starter SQL templates against silently overwriting custom SQL', () => {
    const onConfigChange = vi.fn();
    render(
      <DbPollEditor
        config={{ sql: 'SELECT id FROM custom_audit WHERE id > :cursor', watermarkColumn: 'id' }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('workflow-db-poll-template-incremental-id'));
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('workflow-db-poll-template-confirm-bar')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-db-poll-template-confirm'));
    expect(onConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        watermarkColumn: 'id',
        initialCursor: 0,
        sql: expect.stringContaining('FROM outbox'),
      }),
    );
  });

  it('clamps maxRows and timeoutMs on blur without prematurely clamping while typing', () => {
    const onConfigChange = vi.fn();
    render(
      <DbPollEditor
        config={{ sql: 'SELECT id FROM outbox WHERE id > :cursor', watermarkColumn: 'id' }}
        credentialId=""
        onConfigChange={onConfigChange}
        onCredentialChange={vi.fn()}
      />,
    );

    const maxRowsInput = screen.getByTestId('workflow-db-poll-max-rows') as HTMLInputElement;
    fireEvent.change(maxRowsInput, { target: { value: '250000' } });
    expect(maxRowsInput.value).toBe('250000');
    expect(onConfigChange).not.toHaveBeenCalled();
    fireEvent.blur(maxRowsInput);
    expect(onConfigChange).toHaveBeenCalledWith(expect.objectContaining({ maxRows: 100000 }));

    const timeoutInput = screen.getByTestId('workflow-db-poll-timeout-ms') as HTMLInputElement;
    fireEvent.change(timeoutInput, { target: { value: '5' } });
    expect(timeoutInput.value).toBe('5');
    fireEvent.blur(timeoutInput);
    expect(onConfigChange).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 100 }));
  });
});
