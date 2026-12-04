/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `logic.switch` — ordered multi-branch router with
 * stable local row IDs and intermediate numeric/text draft preservation.
 */
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Input, Select } from './controls';

export const SWITCH_CASE_PORTS = ['case1', 'case2', 'case3', 'case4'] as const;
export type SwitchCasePort = (typeof SWITCH_CASE_PORTS)[number];

export const MAX_SWITCH_CASES = 50;

export const SWITCH_OPERATORS = [
  { id: 'equals', label: 'equals (=)' },
  { id: 'notEquals', label: 'does not equal (≠)' },
  { id: 'greaterThan', label: 'greater than (>)' },
  { id: 'greaterThanOrEqual', label: 'greater or equal (≥)' },
  { id: 'lessThan', label: 'less than (<)' },
  { id: 'lessThanOrEqual', label: 'less or equal (≤)' },
  { id: 'contains', label: 'contains' },
  { id: 'exists', label: 'exists (not null)' },
] as const;

export type SwitchOperator = (typeof SWITCH_OPERATORS)[number]['id'];

const OP_ALIASES: Record<string, SwitchOperator> = {
  gt: 'greaterThan',
  gte: 'greaterThanOrEqual',
  lt: 'lessThan',
  lte: 'lessThanOrEqual',
};

const NUMERIC_OPS = new Set<SwitchOperator>([
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
]);

const PORT_DISPLAY: Record<SwitchCasePort, string> = {
  case1: 'Case 1',
  case2: 'Case 2',
  case3: 'Case 3',
  case4: 'Case 4',
};

interface SwitchCaseEntry {
  port: SwitchCasePort;
  label?: string;
  field: string;
  op: SwitchOperator;
  value?: unknown;
}

interface SwitchCaseRow extends SwitchCaseEntry {
  id: string;
}

interface Props {
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
}

function normalizePort(raw: unknown): SwitchCasePort {
  return typeof raw === 'string' &&
    (SWITCH_CASE_PORTS as readonly string[]).includes(raw)
    ? (raw as SwitchCasePort)
    : 'case1';
}

function normalizeOp(raw: unknown): SwitchOperator {
  if (typeof raw !== 'string') return 'equals';
  if (SWITCH_OPERATORS.some((o) => o.id === raw)) {
    return raw as SwitchOperator;
  }
  return Object.hasOwn(OP_ALIASES, raw) ? OP_ALIASES[raw] : 'equals';
}

function parseRawCases(raw: unknown): SwitchCaseEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [{ port: 'case1', field: 'status', op: 'equals', value: '' }];
  }
  return raw
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item)),
    )
    .map((item) => {
      const op = normalizeOp(item.op ?? item.operator);
      const entry: SwitchCaseEntry = {
        port: normalizePort(item.port),
        field: typeof item.field === 'string' ? item.field : '',
        op,
      };
      if (typeof item.label === 'string' && item.label.length > 0) {
        entry.label = item.label;
      }
      if (op !== 'exists' && item.value !== undefined) {
        entry.value = item.value;
      }
      return entry;
    });
}

function toPayload(rows: SwitchCaseRow[]): SwitchCaseEntry[] {
  return rows.map(({ id: _dropId, ...entry }) => {
    const out: SwitchCaseEntry = {
      port: entry.port,
      field: entry.field,
      op: entry.op,
    };
    if (entry.label && entry.label.length > 0) {
      out.label = entry.label;
    }
    if (entry.op !== 'exists' && entry.value !== undefined) {
      out.value = entry.value;
    }
    return out;
  });
}

function isIntermediateNumericDraft(trimmed: string): boolean {
  return trimmed === '' || trimmed === '-' || trimmed === '+' || trimmed.endsWith('.');
}

function parseCaseValue(op: SwitchOperator, raw: string): unknown {
  if (op === 'contains') return raw;
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  if (NUMERIC_OPS.has(op)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  const n = Number(trimmed);
  if (Number.isFinite(n)) return n;
  return raw;
}

function SwitchCaseValueInput({
  op,
  value,
  ariaLabel,
  testId,
  onChange,
}: {
  op: SwitchOperator;
  value: unknown;
  ariaLabel: string;
  testId: string;
  onChange: (next: unknown) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const externalText = value === undefined ? '' : String(value);
  const displayValue = draft !== null ? draft : externalText;
  const isNumeric = NUMERIC_OPS.has(op);

  return (
    <Input
      aria-label={ariaLabel}
      data-testid={testId}
      placeholder={isNumeric ? 'Numeric value (e.g. 100)' : 'Compare value'}
      value={displayValue}
      onChange={(ev) => {
        const raw = ev.target.value;
        setDraft(raw);
        const trimmed = raw.trim();
        if (isNumeric && isIntermediateNumericDraft(trimmed)) {
          return;
        }
        if ((op === 'equals' || op === 'notEquals') && (trimmed === '-' || trimmed.endsWith('.'))) {
          return;
        }
        onChange(parseCaseValue(op, raw));
      }}
      onBlur={() => {
        if (draft === null) return;
        const raw = draft;
        setDraft(null);
        const trimmed = raw.trim();
        if (trimmed === '') {
          onChange(undefined);
        } else {
          onChange(parseCaseValue(op, raw));
        }
      }}
    />
  );
}

export function SwitchRouterEditor({ config, onConfigChange }: Props) {
  const nextIdRef = useRef(1);
  const allocateId = () => `case-${nextIdRef.current++}`;
  const initialCases = parseRawCases(config.cases);
  const lastEmittedRef = useRef<string>(JSON.stringify(initialCases));

  const [rows, setRows] = useState<SwitchCaseRow[]>(() =>
    initialCases.map((entry) => ({
      ...entry,
      id: allocateId(),
    })),
  );

  // Sync only when `config.cases` changed externally (e.g. raw JSON edit).
  useEffect(() => {
    const parsed = parseRawCases(config.cases);
    const incoming = JSON.stringify(parsed);
    if (incoming === lastEmittedRef.current) return;
    lastEmittedRef.current = incoming;
    setRows(
      parsed.map((entry) => ({
        ...entry,
        id: allocateId(),
      })),
    );
  }, [config.cases]);

  const firstMatchOnly = config.firstMatchOnly !== false;

  const commitRows = (nextRows: SwitchCaseRow[]) => {
    setRows(nextRows);
    const payload = toPayload(nextRows);
    lastEmittedRef.current = JSON.stringify(payload);
    onConfigChange({ ...config, cases: payload });
  };

  const updateRow = (rowId: string, updater: (row: SwitchCaseRow) => SwitchCaseRow) => {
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

  const addCase = () => {
    if (rows.length >= MAX_SWITCH_CASES) return;
    const usedPorts = new Set(rows.map((r) => r.port));
    const nextPort =
      SWITCH_CASE_PORTS.find((p) => !usedPorts.has(p)) ??
      SWITCH_CASE_PORTS[rows.length % SWITCH_CASE_PORTS.length];
    commitRows([
      ...rows,
      {
        id: allocateId(),
        port: nextPort,
        field: '',
        op: 'equals',
        value: '',
      },
    ]);
  };

  const removeCase = (rowId: string) => {
    if (rows.length <= 1) return;
    commitRows(rows.filter((r) => r.id !== rowId));
  };

  return (
    <div className="switch-router-editor">
      <div className="hint" style={{ marginBottom: '8px' }}>
        Evaluates cases top-to-bottom. Records matching no case route to the{' '}
        <strong>Default</strong> output port.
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
              gridTemplateColumns: '100px 1fr auto auto auto',
              gap: '4px',
              alignItems: 'center',
            }}
          >
            <Select
              aria-label={`Switch case ${index + 1} port`}
              data-testid={`workflow-switch-case-port-${index}`}
              value={row.port}
              onChange={(ev) =>
                updateRow(row.id, (r) => ({
                  ...r,
                  port: normalizePort(ev.target.value),
                }))
              }
            >
              {SWITCH_CASE_PORTS.map((p) => (
                <option key={p} value={p}>
                  {PORT_DISPLAY[p]}
                </option>
              ))}
            </Select>
            <Input
              aria-label={`Switch case ${index + 1} label`}
              data-testid={`workflow-switch-case-label-${index}`}
              placeholder="Label (optional)"
              value={row.label ?? ''}
              onChange={(ev) => {
                const label = ev.target.value;
                updateRow(row.id, (r) => {
                  if (!label) {
                    const { label: _drop, ...rest } = r;
                    return rest;
                  }
                  return { ...r, label };
                });
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Move case ${index + 1} up`}
              title="Move case up"
              data-testid={`workflow-switch-case-up-${index}`}
              disabled={index === 0}
              onClick={() => moveRow(index, -1)}
            >
              <ArrowUp size={12} aria-hidden />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Move case ${index + 1} down`}
              title="Move case down"
              data-testid={`workflow-switch-case-down-${index}`}
              disabled={index === rows.length - 1}
              onClick={() => moveRow(index, 1)}
            >
              <ArrowDown size={12} aria-hidden />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove case ${index + 1}`}
              title={rows.length <= 1 ? 'At least one case is required' : 'Remove case'}
              data-testid={`workflow-switch-case-remove-${index}`}
              disabled={rows.length <= 1}
              onClick={() => removeCase(row.id)}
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
            <Input
              aria-label={`Switch case ${index + 1} field`}
              data-testid={`workflow-switch-case-field-${index}`}
              placeholder="Field (e.g. status, user.tier)"
              value={row.field}
              onChange={(ev) =>
                updateRow(row.id, (r) => ({ ...r, field: ev.target.value }))
              }
            />
            <Select
              aria-label={`Switch case ${index + 1} operator`}
              data-testid={`workflow-switch-case-op-${index}`}
              value={row.op}
              onChange={(ev) => {
                const nextOp = normalizeOp(ev.target.value);
                updateRow(row.id, (r) => {
                  if (nextOp === 'exists') {
                    const { value: _drop, ...rest } = r;
                    return { ...rest, op: nextOp };
                  }
                  return { ...r, op: nextOp };
                });
              }}
            >
              {SWITCH_OPERATORS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </Select>
          </div>

          {row.op !== 'exists' && (
            <SwitchCaseValueInput
              key={`${row.id}:${row.op}`}
              op={row.op}
              value={row.value}
              ariaLabel={`Switch case ${index + 1} value`}
              testId={`workflow-switch-case-value-${index}`}
              onChange={(nextVal) =>
                updateRow(row.id, (r) => {
                  if (nextVal === undefined) {
                    const { value: _drop, ...rest } = r;
                    return rest;
                  }
                  return { ...r, value: nextVal };
                })
              }
            />
          )}
        </div>
      ))}

      <Button
        size="sm"
        data-testid="workflow-switch-add-case"
        disabled={rows.length >= MAX_SWITCH_CASES}
        onClick={addCase}
      >
        <Plus size={12} aria-hidden />
        Add case
      </Button>

      <label className="checkbox-row" style={{ marginTop: '10px' }}>
        <input
          type="checkbox"
          data-testid="workflow-switch-first-match-only"
          checked={firstMatchOnly}
          onChange={(ev) =>
            onConfigChange({ ...config, firstMatchOnly: ev.target.checked })
          }
        />
        Stop after first matching case
      </label>
      <div className="hint">
        When unchecked, each record fans out to every matching case port (deduplicated per port).
      </div>
    </div>
  );
}
