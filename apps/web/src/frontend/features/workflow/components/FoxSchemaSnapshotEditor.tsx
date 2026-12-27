/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `sink.foxschema.snapshot` — capture a Lokee schema
 * snapshot for a saved FoxSchema connection, deduplicated per workflow run.
 */
import { SavedConnectionPicker, resolveRawId, useSavedConnections } from './SavedConnectionPicker';
import { hasSecretTemplate } from '../lib/secretTemplate';
import { Input } from './controls';

const LABEL_MAX_LENGTH = 120;
const NOTE_MAX_LENGTH = 4000;

interface Props {
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
}

export function FoxSchemaSnapshotEditor({ config, onConfigChange }: Props) {
  const saved = useSavedConnections();

  const connectionId = resolveRawId(config.connectionId);
  const connection = saved.connections?.find((c) => c.id === connectionId);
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

  return (
    <div className="sql-pipe-editor">
      <SavedConnectionPicker
        label="Target connection"
        testId="foxschema-snapshot-connection"
        connectionId={connectionId}
        saved={saved}
        onSelect={(id) => patchConfig({ connectionId: id })}
      />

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
