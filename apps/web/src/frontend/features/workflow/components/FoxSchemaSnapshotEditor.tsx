/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `sink.foxschema.snapshot` — capture a Lokee schema
 * snapshot for a saved FoxSchema connection, deduplicated per workflow run.
 */
import { useEffect, useState } from 'react';
import {
  linkedConnectionId,
  type WorkflowConnectionSummary,
} from '@foxschema/shared';
import { FilterPicker, connectionPickerOption } from '@/shared/components/FilterPicker';
import { dialectLabel } from '@/shared/lib/dialectLabel';
import { connectionNeedsSecret } from '@/shared/lib/provider-settings';
import { workflowConnections } from '../api/workflowApi';
import { invalidateEngineQueries } from '../api/engineQueries';
import { toast } from '../lib/notify';
import { Input } from './controls';

const LABEL_MAX_LENGTH = 120;
const NOTE_MAX_LENGTH = 4000;

function hasSecretTemplate(value: string): boolean {
  let cursor = 0;
  while (cursor < value.length) {
    const start = value.indexOf('{{', cursor);
    if (start === -1) return false;
    const end = value.indexOf('}}', start + 2);
    if (end === -1) return false;
    const inner = value.slice(start + 2, end).trim().toLowerCase();
    if (inner === 'secrets' || inner.startsWith('secrets.')) return true;
    cursor = end + 2;
  }
  return false;
}

interface Props {
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
}

function resolveRawId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return linkedConnectionId(trimmed) ?? trimmed;
}

export function FoxSchemaSnapshotEditor({ config, onConfigChange }: Props) {
  const [connections, setConnections] = useState<WorkflowConnectionSummary[] | null>(null);
  const [linking, setLinking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    workflowConnections.list().then(
      (list) => {
        if (!cancelled) setConnections(list);
      },
      (error: Error) => {
        if (cancelled) return;
        setConnections([]);
        toast.error('Could not list saved connections', { description: error.message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const connectionId = resolveRawId(config.connectionId);
  const connection = connections?.find((c) => c.id === connectionId);
  const schema = typeof config.schema === 'string' ? config.schema : '';
  const label = typeof config.label === 'string' ? config.label : '';
  const note = typeof config.note === 'string' ? config.note : '';
  const onlyWhenInputNonEmpty = config.onlyWhenInputNonEmpty === true;

  const hasSecretInLabel = hasSecretTemplate(label);
  const hasSecretInNote = hasSecretTemplate(note);

  const patchConfig = (updates: Record<string, unknown>) => {
    const next = { ...config, ...updates };
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined) delete next[k];
    }
    onConfigChange(next);
  };

  const selectConnection = async (id: string) => {
    if (!id) {
      patchConfig({ connectionId: '' });
      return;
    }
    setLinking(true);
    try {
      await workflowConnections.grant(id);
      invalidateEngineQueries('credentials');
      setConnections(
        (current) =>
          current?.map((candidate) =>
            candidate.id === id ? { ...candidate, granted: true } : candidate,
          ) ?? null,
      );
      patchConfig({ connectionId: id });
    } catch (error) {
      toast.error('Could not link the connection', { description: (error as Error).message });
    } finally {
      setLinking(false);
    }
  };

  return (
    <div className="sql-pipe-editor">
      <label htmlFor="foxschema-snapshot-connection">Target connection</label>
      <FilterPicker
        id="foxschema-snapshot-connection"
        mode="single"
        testId="foxschema-snapshot-connection"
        options={(connections ?? []).map((candidate) => ({
          ...connectionPickerOption(candidate),
          note: candidate.granted ? undefined : 'links it',
          testId: `foxschema-snapshot-connection-option-${candidate.id}`,
        }))}
        selectedId={connectionId || null}
        onSelect={(id) => {
          if (id !== connectionId) void selectConnection(id);
        }}
        clearLabel={connectionId ? 'Clear' : undefined}
        disabled={linking || connections === null}
        placeholder="Filter by name, dialect, host…"
        summary={
          linking
            ? 'Linking…'
            : connections === null
              ? 'Loading saved connections…'
              : connection
                ? [connection.name, dialectLabel(connection.dialect), connection.database]
                    .filter(Boolean)
                    .join(' · ')
                : connectionId
                  ? `Saved connection: ${connectionId}`
                  : 'Select a saved connection…'
        }
      />
      {connection &&
        !connection.hasPassword &&
        connectionNeedsSecret(connection.dialect, connection.authMethod, connection.username) && (
          <div className="field-error">
            This connection was saved without its password, so a run cannot sign in. Save the password with the
            connection in FoxSchema first.
          </div>
        )}
      {connections !== null && connections.length === 0 && (
        <div className="hint">
          No saved connections found. Add a database connection in FoxSchema first, then select it here.
        </div>
      )}

      <label>Schema override (optional)</label>
      <Input
        aria-label="Snapshot schema override"
        data-testid="workflow-foxschema-snapshot-schema"
        placeholder={connection?.schema || 'Default schema'}
        value={schema}
        onChange={(ev) => {
          const val = ev.target.value;
          patchConfig({ schema: val.trim() ? val : undefined });
        }}
      />

      <div className="flex items-center justify-between gap-2 mt-2">
        <label className="m-0">Snapshot label (optional)</label>
        {label.length > 90 && (
          <small className="hint m-0">
            {label.length}/{LABEL_MAX_LENGTH}
          </small>
        )}
      </div>
      <Input
        aria-label="Snapshot label"
        data-testid="workflow-foxschema-snapshot-label"
        maxLength={LABEL_MAX_LENGTH}
        placeholder="e.g. {{workflow.name}} ({{run.id}})"
        value={label}
        onChange={(ev) => {
          const val = ev.target.value;
          patchConfig({ label: val ? val : undefined });
        }}
      />
      {hasSecretInLabel && (
        <div className="field-error" data-testid="workflow-foxschema-snapshot-label-secret-error">
          Snapshot labels cannot reference <code>{'{{secrets.*}}'}</code>.
        </div>
      )}
      <div className="hint">
        Supports <code>{'{{vars.*}}'}</code>, <code>{'{{workflow.name}}'}</code>, and{' '}
        <code>{'{{run.id}}'}</code>. <code>{'{{secrets.*}}'}</code> is blocked so secrets are never written to
        snapshot history.
      </div>

      <div className="flex items-center justify-between gap-2 mt-2">
        <label className="m-0">Note (optional)</label>
        {note.length > 3500 && (
          <small className="hint m-0">
            {note.length}/{NOTE_MAX_LENGTH}
          </small>
        )}
      </div>
      <textarea
        aria-label="Snapshot note"
        data-testid="workflow-foxschema-snapshot-note"
        maxLength={NOTE_MAX_LENGTH}
        rows={3}
        placeholder="Optional description or change context…"
        value={note}
        onChange={(ev) => {
          const val = ev.target.value;
          patchConfig({ note: val ? val : undefined });
        }}
      />
      {hasSecretInNote && (
        <div className="field-error" data-testid="workflow-foxschema-snapshot-note-secret-error">
          Snapshot notes cannot reference <code>{'{{secrets.*}}'}</code>.
        </div>
      )}

      <label className="checkbox-row" style={{ marginTop: '6px' }}>
        <input
          type="checkbox"
          data-testid="workflow-foxschema-snapshot-only-non-empty"
          checked={onlyWhenInputNonEmpty}
          onChange={(ev) => patchConfig({ onlyWhenInputNonEmpty: ev.target.checked })}
        />
        Only capture when upstream emits records
      </label>
      <div className="hint">
        Pair with Schema Compare (Only on drift) to snapshot only when drift is detected.
      </div>
    </div>
  );
}
