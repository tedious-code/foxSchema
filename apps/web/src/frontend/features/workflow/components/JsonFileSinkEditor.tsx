/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `sink.file.json` — write records as NDJSON or a JSON
 * array file inside the workflow files root with bounded output size.
 */
import { useEffect, useState } from 'react';
import { CommaListInput } from './CommaListInput';
import { Input, Select } from './controls';

export const DEFAULT_JSON_SINK_MAX_BYTES = 50 * 1024 * 1024; // 52,428,800 (50 MB)
export const MAX_JSON_SINK_MAX_BYTES = 200 * 1024 * 1024; // 209,715,200 (200 MB)

interface Props {
  pipeId: string;
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function clampMaxBytes(raw: number): number {
  return Math.min(MAX_JSON_SINK_MAX_BYTES, Math.max(1, Math.floor(raw)));
}

export function JsonFileSinkEditor({ pipeId, config, onConfigChange }: Props) {
  const path = typeof config.path === 'string' ? config.path : '';
  const format: 'ndjson' | 'array' = config.format === 'array' ? 'array' : 'ndjson';
  const mode: 'overwrite' | 'append' =
    format === 'array'
      ? 'overwrite'
      : config.mode === 'append'
        ? 'append'
        : 'overwrite';
  const pretty = Boolean(config.pretty);
  const fields = Array.isArray(config.fields)
    ? config.fields.map(String).filter(Boolean)
    : [];
  const maxBytes =
    typeof config.maxBytes === 'number' && Number.isFinite(config.maxBytes)
      ? clampMaxBytes(config.maxBytes)
      : DEFAULT_JSON_SINK_MAX_BYTES;

  const [maxBytesDraft, setMaxBytesDraft] = useState<string | null>(null);

  // Drop stale local draft when maxBytes changes externally (e.g. raw JSON edit).
  useEffect(() => {
    setMaxBytesDraft(null);
  }, [maxBytes]);

  const patch = (updates: Record<string, unknown>) => {
    const next = { ...config, ...updates };
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined) delete next[k];
    }
    onConfigChange(next);
  };

  const commitMaxBytes = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === '') {
      patch({ maxBytes: DEFAULT_JSON_SINK_MAX_BYTES });
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return;
    }
    patch({ maxBytes: clampMaxBytes(parsed) });
  };

  const displayMaxBytes = maxBytesDraft !== null ? maxBytesDraft : String(maxBytes);

  return (
    <div className="json-file-sink-editor">
      <label>Output file path</label>
      <Input
        aria-label="JSON output file path"
        data-testid="workflow-json-sink-path"
        placeholder="e.g. exports/orders.ndjson"
        value={path}
        onChange={(ev) => patch({ path: ev.target.value })}
      />
      <div className="hint">
        Relative path inside the workflow files root (never escapes the workspace directory).
      </div>

      <label>Format</label>
      <Select
        aria-label="JSON output format"
        data-testid="workflow-json-sink-format"
        value={format}
        onChange={(ev) => {
          const nextFormat = ev.target.value === 'array' ? 'array' : 'ndjson';
          if (nextFormat === 'array' && config.mode === 'append') {
            patch({ format: nextFormat, mode: 'overwrite' });
          } else {
            patch({ format: nextFormat });
          }
        }}
      >
        <option value="ndjson">NDJSON — one JSON object per line (streaming)</option>
        <option value="array">JSON array — single [...] document</option>
      </Select>

      <label>Write mode</label>
      <Select
        aria-label="JSON write mode"
        data-testid="workflow-json-sink-mode"
        value={mode}
        onChange={(ev) => {
          const nextMode = ev.target.value === 'append' ? 'append' : 'overwrite';
          if (format === 'array' && nextMode === 'append') {
            patch({ mode: 'overwrite' });
          } else {
            patch({ mode: nextMode });
          }
        }}
      >
        <option value="overwrite">Overwrite file on each run</option>
        <option value="append" disabled={format === 'array'}>
          Append to existing file{format === 'array' ? ' (NDJSON only)' : ''}
        </option>
      </Select>
      {format === 'array' && (
        <div className="hint" data-testid="workflow-json-sink-mode-hint">
          JSON array format always overwrites the file on each run. Switch to NDJSON to append.
        </div>
      )}

      {format === 'array' && (
        <label className="checkbox-row" style={{ marginTop: '8px' }}>
          <input
            type="checkbox"
            data-testid="workflow-json-sink-pretty"
            checked={pretty}
            onChange={(ev) => patch({ pretty: ev.target.checked })}
          />
          Pretty-print with 2-space indentation
        </label>
      )}

      <label>Fields allowlist (optional)</label>
      <CommaListInput
        key={pipeId}
        aria-label="JSON output fields allowlist"
        data-testid="workflow-json-sink-fields"
        placeholder="id, customer, amount (empty = all fields)"
        values={fields}
        onChange={(items) => patch({ fields: items.length > 0 ? items : undefined })}
      />
      <div className="hint">
        Comma-separated fields to export in order. Leave empty to include all record fields.
      </div>

      <label>
        Max file size in bytes{' '}
        <span className="muted">({formatByteSize(maxBytes)})</span>
      </label>
      <Input
        aria-label="Max output bytes"
        data-testid="workflow-json-sink-max-bytes"
        type="text"
        inputMode="numeric"
        placeholder={String(DEFAULT_JSON_SINK_MAX_BYTES)}
        value={displayMaxBytes}
        onChange={(ev) => {
          const raw = ev.target.value;
          setMaxBytesDraft(raw);
        }}
        onBlur={() => {
          if (maxBytesDraft === null) return;
          const raw = maxBytesDraft;
          setMaxBytesDraft(null);
          commitMaxBytes(raw);
        }}
      />
      <div className="hint">
        Safety cap between 1 byte and 200 MB ({MAX_JSON_SINK_MAX_BYTES.toLocaleString()} B).
        Default is 50 MB.
      </div>
    </div>
  );
}
