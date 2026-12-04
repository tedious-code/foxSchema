/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `transform.sort` — multi-key sort & Top-N with
 * stable local row IDs and blur-time integer clamping.
 */
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Input, Select } from './controls';

export const DEFAULT_SORT_MAX_RECORDS = 50_000;
export const MAX_SORT_MAX_RECORDS = 200_000;
export const MAX_SORT_KEYS = 10;
export const MAX_SORT_LIMIT = 100_000;

interface SortKeyEntry {
  field: string;
  direction: 'asc' | 'desc';
  nulls: 'first' | 'last';
}

interface SortKeyRow extends SortKeyEntry {
  id: string;
}

interface Props {
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
}

function parseRawKeys(raw: unknown): SortKeyEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [{ field: 'amount', direction: 'desc', nulls: 'last' }];
  }
  const parsed = raw
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item)),
    )
    .map((item) => ({
      field: typeof item.field === 'string' ? item.field : '',
      direction: item.direction === 'desc' ? ('desc' as const) : ('asc' as const),
      nulls: item.nulls === 'first' ? ('first' as const) : ('last' as const),
    }));
  return parsed.length > 0
    ? parsed
    : [{ field: 'amount', direction: 'desc', nulls: 'last' }];
}

function toPayload(rows: SortKeyRow[]): SortKeyEntry[] {
  return rows.map(({ id: _dropId, ...entry }) => ({
    field: entry.field,
    direction: entry.direction,
    nulls: entry.nulls,
  }));
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function ClampedIntInput({
  value,
  min,
  max,
  defaultOnEmpty,
  placeholder,
  ariaLabel,
  testId,
  onCommit,
}: {
  value: number | undefined;
  min: number;
  max: number;
  /** Value emitted when cleared and blurred (`undefined` deletes the key). */
  defaultOnEmpty: number | undefined;
  placeholder: string;
  ariaLabel: string;
  testId: string;
  onCommit: (next: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  useEffect(() => {
    setDraft(null);
  }, [value]);

  const displayValue =
    draft !== null ? draft : value === undefined ? '' : String(value);

  return (
    <Input
      aria-label={ariaLabel}
      data-testid={testId}
      type="text"
      inputMode="numeric"
      placeholder={placeholder}
      value={displayValue}
      onChange={(ev) => {
        setDraft(ev.target.value);
      }}
      onBlur={() => {
        if (draft === null) return;
        const raw = draft.trim();
        setDraft(null);
        if (raw === '') {
          onCommit(defaultOnEmpty);
          return;
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
          return;
        }
        onCommit(clampInt(parsed, min, max));
      }}
    />
  );
}

export function SortPipeEditor({ config, onConfigChange }: Props) {
  const nextIdRef = useRef(1);
  const allocateId = () => `sort-key-${nextIdRef.current++}`;
  const initialKeys = parseRawKeys(config.keys);
  const lastEmittedRef = useRef<string>(JSON.stringify(initialKeys));

  const [rows, setRows] = useState<SortKeyRow[]>(() =>
    initialKeys.map((entry) => ({
      ...entry,
      id: allocateId(),
    })),
  );

  // Sync only when `config.keys` changed externally (e.g. raw JSON edit).
  useEffect(() => {
    const parsed = parseRawKeys(config.keys);
    const incoming = JSON.stringify(parsed);
    if (incoming === lastEmittedRef.current) return;
    lastEmittedRef.current = incoming;
    setRows(
      parsed.map((entry) => ({
        ...entry,
        id: allocateId(),
      })),
    );
  }, [config.keys]);

  const limit =
    typeof config.limit === 'number' && Number.isFinite(config.limit)
      ? clampInt(config.limit, 1, MAX_SORT_LIMIT)
      : undefined;
  const offset =
    typeof config.offset === 'number' && Number.isFinite(config.offset)
      ? clampInt(config.offset, 0, MAX_SORT_LIMIT)
      : 0;
  const maxRecords =
    typeof config.maxRecords === 'number' && Number.isFinite(config.maxRecords)
      ? clampInt(config.maxRecords, 1, MAX_SORT_MAX_RECORDS)
      : DEFAULT_SORT_MAX_RECORDS;
  const caseInsensitive = Boolean(config.caseInsensitive);

  const patch = (updates: Record<string, unknown>) => {
    const next = { ...config, ...updates };
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined) delete next[k];
    }
    onConfigChange(next);
  };

  const commitRows = (nextRows: SortKeyRow[]) => {
    setRows(nextRows);
    const payload = toPayload(nextRows);
    lastEmittedRef.current = JSON.stringify(payload);
    onConfigChange({ ...config, keys: payload });
  };

  const updateRow = (rowId: string, updater: (row: SortKeyRow) => SortKeyRow) => {
    commitRows(rows.map((r) => (r.id === rowId ? updater(r) : r)));
  };

  const moveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    commitRows(next);
  };

  const addKey = () => {
    if (rows.length >= MAX_SORT_KEYS) return;
    commitRows([
      ...rows,
      { id: allocateId(), field: '', direction: 'asc', nulls: 'last' },
    ]);
  };

  const removeKey = (rowId: string) => {
    if (rows.length <= 1) return;
    commitRows(rows.filter((r) => r.id !== rowId));
  };

  return (
    <div className="sort-pipe-editor">
      <div className="hint" style={{ marginBottom: '8px' }}>
        Sorts globally across all incoming batches using the ordered keys below
        (original order breaks ties).
      </div>

      {rows.map((row, index) => (
        <div
          key={row.id}
          style={{
            border: '1px solid var(--border)',
            borderRadius: '6px',
            padding: '6px',
            marginBottom: '6px',
            display: 'flex',
            flexDirection: 'column',
            gap: '5px',
            background: 'var(--panel-2)',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr auto auto auto',
              gap: '4px',
              alignItems: 'center',
            }}
          >
            <Input
              aria-label={`Sort key ${index + 1} field`}
              data-testid={`workflow-sort-key-field-${index}`}
              placeholder="Field (e.g. amount, user.created_at)"
              value={row.field}
              onChange={(ev) =>
                updateRow(row.id, (r) => ({ ...r, field: ev.target.value }))
              }
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Move sort key ${index + 1} up`}
              title="Move sort key up"
              data-testid={`workflow-sort-key-up-${index}`}
              disabled={index === 0}
              onClick={() => moveRow(index, -1)}
            >
              <ArrowUp size={12} aria-hidden />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Move sort key ${index + 1} down`}
              title="Move sort key down"
              data-testid={`workflow-sort-key-down-${index}`}
              disabled={index === rows.length - 1}
              onClick={() => moveRow(index, 1)}
            >
              <ArrowDown size={12} aria-hidden />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove sort key ${index + 1}`}
              title={
                rows.length <= 1
                  ? 'At least one sort key is required'
                  : 'Remove sort key'
              }
              data-testid={`workflow-sort-key-remove-${index}`}
              disabled={rows.length <= 1}
              onClick={() => removeKey(row.id)}
            >
              <X size={12} aria-hidden />
            </Button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '4px',
            }}
          >
            <Select
              aria-label={`Sort key ${index + 1} direction`}
              data-testid={`workflow-sort-key-direction-${index}`}
              value={row.direction}
              onChange={(ev) =>
                updateRow(row.id, (r) => ({
                  ...r,
                  direction: ev.target.value === 'desc' ? 'desc' : 'asc',
                }))
              }
            >
              <option value="asc">Ascending (A→Z, 0→9)</option>
              <option value="desc">Descending (Z→A, 9→0)</option>
            </Select>
            <Select
              aria-label={`Sort key ${index + 1} null placement`}
              data-testid={`workflow-sort-key-nulls-${index}`}
              value={row.nulls}
              onChange={(ev) =>
                updateRow(row.id, (r) => ({
                  ...r,
                  nulls: ev.target.value === 'first' ? 'first' : 'last',
                }))
              }
            >
              <option value="last">Nulls last</option>
              <option value="first">Nulls first</option>
            </Select>
          </div>
        </div>
      ))}

      <Button
        size="sm"
        data-testid="workflow-sort-add-key"
        disabled={rows.length >= MAX_SORT_KEYS}
        onClick={addKey}
      >
        <Plus size={12} aria-hidden />
        Add sort key
      </Button>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '8px',
          marginTop: '8px',
        }}
      >
        <div>
          <label>Top-N limit (optional)</label>
          <ClampedIntInput
            value={limit}
            min={1}
            max={MAX_SORT_LIMIT}
            defaultOnEmpty={undefined}
            placeholder="All rows"
            ariaLabel="Sort Top-N limit"
            testId="workflow-sort-limit"
            onCommit={(next) => patch({ limit: next })}
          />
        </div>
        <div>
          <label>Offset (skip rows)</label>
          <ClampedIntInput
            value={offset}
            min={0}
            max={MAX_SORT_LIMIT}
            defaultOnEmpty={0}
            placeholder="0"
            ariaLabel="Sort offset"
            testId="workflow-sort-offset"
            onCommit={(next) => patch({ offset: next ?? 0 })}
          />
        </div>
      </div>

      <label>Max buffered records (1–{MAX_SORT_MAX_RECORDS.toLocaleString()})</label>
      <ClampedIntInput
        value={maxRecords}
        min={1}
        max={MAX_SORT_MAX_RECORDS}
        defaultOnEmpty={DEFAULT_SORT_MAX_RECORDS}
        placeholder={String(DEFAULT_SORT_MAX_RECORDS)}
        ariaLabel="Sort max records ceiling"
        testId="workflow-sort-max-records"
        onCommit={(next) => patch({ maxRecords: next ?? DEFAULT_SORT_MAX_RECORDS })}
      />
      <div className="hint">
        Memory ceiling across all incoming batches (default 50,000). Runs fail safely if exceeded.
      </div>

      <label className="checkbox-row" style={{ marginTop: '8px' }}>
        <input
          type="checkbox"
          data-testid="workflow-sort-case-insensitive"
          checked={caseInsensitive}
          onChange={(ev) => patch({ caseInsensitive: ev.target.checked })}
        />
        Case-insensitive text sorting
      </label>
    </div>
  );
}
