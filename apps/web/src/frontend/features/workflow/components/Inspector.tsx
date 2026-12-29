/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow designer — ported from FoxAgent (components/Inspector.tsx).
 */
import Editor from '@monaco-editor/react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Braces,
  Check,
  Copy,
  Play,
  Settings2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FilterPicker } from '@/shared/components/FilterPicker';
import type { CredentialMeta, WorkflowSummary } from '../api/engineClient';
import type { CatalogCategory, CatalogEntry } from '../lib/catalog';
import {
  samplesForPipe,
  type DebugSample,
} from '../hooks/useDebugSamples';
import { CommaListInput } from './CommaListInput';
import { DelimitedSourceEditor } from './DelimitedSourceEditor';
import {
  EMPTY_HTTP_REQUEST,
  HttpRequestEditor,
  toHttpRequestValue,
  type HttpRequestValue,
} from './HttpRequestEditor';
import { MultiHttpEditor } from './MultiHttpEditor';
import { SqlPipeEditor, type SqlPipeType } from './SqlPipeEditor';
import { SqlLookupEditor } from './SqlLookupEditor';
import { DbPollEditor } from './DbPollEditor';
import { FoxSchemaCompareEditor } from './FoxSchemaCompareEditor';
import { FoxSchemaAskAiEditor } from './FoxSchemaAskAiEditor';
import { FoxSchemaSnapshotEditor } from './FoxSchemaSnapshotEditor';
import { ChatNotifyEditor } from './ChatNotifyEditor';
import { JsonFileSinkEditor } from './JsonFileSinkEditor';
import { SwitchRouterEditor } from './SwitchRouterEditor';
import { SortPipeEditor } from './SortPipeEditor';
import type { PipeData } from './PipeNode';
import { TriggerInlineSettings } from './TriggerInlineSettings';
import { JSON_EDITOR_OPTIONS, useJsonEditorTheme } from '../lib/jsonEditorOptions';
import { portLabel } from '../lib/ports';
import type { WorkflowTrigger } from '../lib/triggers';
import { Button, Input, Select } from './controls';
import { PIPE_NAME_MAX_LENGTH } from '@foxschema/shared';

/**
 * Config keys the HTTP request editor owns for `source.api.http`, kept out of
 * the generic fields so each key has exactly one editor.
 *
 * Derived from the editor's own value rather than listed by hand. The hand list
 * had missed `variables`, `session` and `tokenRefresh`, which then rendered
 * twice — in the editor's tabs and again as generic JSON fields.
 */
const HTTP_REQUEST_KEYS = new Set<string>([
  ...Object.keys(EMPTY_HTTP_REQUEST),
  // Optional on HttpRequestValue, so absent from the empty value.
  'tokenRefresh',
  // Legacy wrapper that toHttpRequestValue still unwraps.
  'request',
]);

/** The closed credential picker's text; an id the list no longer has still shows. */
function credentialSummary(credentials: readonly CredentialMeta[], credentialId: string): string {
  const credential = credentials.find((candidate) => candidate.id === credentialId);
  if (credential) return `${credential.name} (${credential.kind})`;
  return credentialId || 'none';
}

interface Props {
  pipeId: string | null;
  data: PipeData | null;
  credentials: CredentialMeta[];
  categories: CatalogCategory[];
  catalog: CatalogEntry[];
  /** Workflow-level triggers a trigger node can bind to. */
  triggers: WorkflowTrigger[];
  /** Id of the workflow being edited — excluded from the sub-workflow picker. */
  workflowId: string;
  /** Display name of the workflow being edited (for SQL Editor link banner). */
  workflowName?: string;
  /** Saved workflows a `workflow.sub` pipe can call. */
  workflows: WorkflowSummary[];
  /** Latest debug run id (Test run) — powers Input/Output sample tabs. */
  debugRunId?: string | null;
  debugSamples?: DebugSample[];
  debugRunStatus?: string | null;
  debugRunError?: string | null;
  onChange: (pipeId: string, patch: Partial<PipeData>) => void;
  /** Replaces the workflow trigger list (inline trigger editing). */
  onTriggersChange: (triggers: WorkflowTrigger[]) => void;
  /** Opens the trigger dialog focused on `triggerId`. */
  onEditTrigger: (triggerId: string) => void;
  /** Save and Test run from a manual trigger (its input data is the payload). */
  onRunManual?: (triggerId: string) => void;
  /** Why a manual trigger cannot run right now, per trigger id; absent when it can. */
  manualRunBlocked?: (triggerId: string) => string | null;
  /** Pipes selected on the canvas; above one, the inspector shows none. */
  selectionCount?: number;
  /** Duplicate the currently selected pipe on the canvas. */
  onDuplicatePipe?: (pipeId: string) => void;
  /** Delete the currently selected pipe from the canvas. */
  onDeletePipe?: (pipeId: string) => void;
  canDesign?: boolean;
  /** Trigger a Test run directly from empty debug tabs. */
  onRunTest?: () => void;
  canRun?: boolean;
  busy?: boolean;
  /** Jump to the Credentials view when no credentials exist. */
  onOpenCredentials?: () => void;
}

type SchemaProperty = {
  type?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  items?: { type?: string };
  additionalProperties?: unknown;
};

type InspectorTab = 'settings' | 'input' | 'output' | 'error';

const INSPECTOR_TABS: Array<{
  id: InspectorTab;
  label: string;
  icon: LucideIcon;
}> = [
  { id: 'settings', label: 'Settings', icon: Settings2 },
  { id: 'input', label: 'Input', icon: ArrowDownToLine },
  { id: 'output', label: 'Output', icon: Braces },
  { id: 'error', label: 'Error Handling', icon: AlertTriangle },
];

const TAB_DESCRIPTIONS: Record<Exclude<InspectorTab, 'settings'>, string> = {
  input: 'Data that entered this pipe on the latest debug run, keyed by upstream port.',
  output: 'Records this pipe emitted per output port (out / true / false / rejects).',
  error: 'Pipe failure from the latest debug run, plus retry settings.',
};

interface DebugIoPanelProps {
  direction: 'in' | 'out';
  data: PipeData;
  samples: DebugSample[];
  debugRunId: string | null | undefined;
  debugRunStatus: string | null | undefined;
  declaredPorts: { name: string }[];
  onRunTest?: () => void;
  canRun?: boolean;
  busy?: boolean;
}

function DebugIoPanel({
  direction,
  data,
  samples,
  debugRunId,
  debugRunStatus,
  declaredPorts,
  onRunTest,
  canRun = true,
  busy = false,
}: DebugIoPanelProps) {
  const pipeSamples = useMemo(
    () => samplesForPipe(samples, data.pipelineId, data.pipeId, direction),
    [samples, data.pipelineId, data.pipeId, direction],
  );
  const portNames = useMemo(() => {
    const names = new Set<string>();
    for (const port of declaredPorts) names.add(port.name);
    for (const sample of pipeSamples) names.add(sample.port);
    if (names.size === 0) names.add(direction === 'in' ? 'in' : 'out');
    return [...names];
  }, [declaredPorts, pipeSamples, direction]);
  const [activePort, setActivePort] = useState(portNames[0] ?? 'out');

  useEffect(() => {
    if (!portNames.includes(activePort)) {
      setActivePort(portNames[0] ?? 'out');
    }
  }, [portNames, activePort]);

  const activeSamples = pipeSamples.filter((sample) => sample.port === activePort);
  const active = activeSamples[0];

  if (!debugRunId) {
    return (
      <div className="inspector-tab-placeholder">
        <Braces size={22} />
        <strong>{direction === 'in' ? 'Input' : 'Output'}</strong>
        <p>
          Run <em>Test run</em> to capture per-port samples. Multi-output pipes
          (true/false, rejects) each get their own chip.
        </p>
        {onRunTest && (
          <Button
            size="sm"
            variant="primary"
            data-testid="workflow-inspector-debug-run"
            disabled={busy || !canRun}
            onClick={onRunTest}
            title={canRun ? 'Save and run a debug test to capture samples' : 'Running requires design and run permissions'}
          >
            <Play /> Run Test run
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="inspector-debug-io">
      <div className="inspector-debug-meta">
        <span>
          Run {debugRunId.slice(0, 8)}
          {debugRunStatus ? ` · ${debugRunStatus}` : ''}
        </span>
      </div>
      <div className="inspector-port-chips" role="tablist" aria-label="Ports">
        {portNames.map((port) => {
          const hit = pipeSamples.some((sample) => sample.port === port);
          return (
            <button data-testid={`workflow-inspector-sample-port-${port}`}
              key={port}
              type="button"
              role="tab"
              aria-selected={activePort === port}
              className={`inspector-port-chip${activePort === port ? ' active' : ''}${hit ? ' has-data' : ''}`}
              onClick={() => setActivePort(port)}
            >
              {portLabel(port)}
              {hit ? <small>{pipeSamples.find((s) => s.port === port)?.recordCount ?? 0}</small> : null}
            </button>
          );
        })}
      </div>
      {!active ? (
        <div className="inspector-tab-placeholder compact">
          <p>
            No sample on <strong>{portLabel(activePort)}</strong> yet
            {debugRunStatus === 'running' || debugRunStatus === 'queued'
              ? ' — run still in progress.'
              : ' — this branch did not fire.'}
          </p>
        </div>
      ) : (
        <>
          <div className="inspector-debug-meta">
            <span>
              {active.recordCount} record{active.recordCount === 1 ? '' : 's'}
              {active.truncated ? ' (truncated)' : ''}
              {active.fromPipe
                ? ` · from ${active.fromPipe}${active.fromPort ? `:${active.fromPort}` : ''}`
                : ''}
            </span>
          </div>
          <pre className="inspector-debug-json">
            {JSON.stringify(active.records, null, 2)}
          </pre>
        </>
      )}
    </div>
  );
}

function parseConfig(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}

function schemaProperties(
  configSchema: Record<string, unknown> | undefined,
): Record<string, SchemaProperty> {
  const props = configSchema?.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return {};
  return props as Record<string, SchemaProperty>;
}

interface InspectorHeaderProps {
  pipeId: string;
  pipeName?: string;
  pipeLabel: string;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  hasErrorIndicator?: boolean;
  onDuplicate?: () => void;
  onDelete?: () => void;
  canDesign?: boolean;
}

function InspectorHeader({
  pipeId,
  pipeName,
  pipeLabel,
  activeTab,
  onTabChange,
  hasErrorIndicator = false,
  onDuplicate,
  onDelete,
  canDesign = true,
}: InspectorHeaderProps) {
  const displayName = pipeName || pipeId;
  const [copiedId, setCopiedId] = useState(false);

  const copyPipeId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(pipeId);
    }
    setCopiedId(true);
    window.setTimeout(() => setCopiedId(false), 1500);
  };

  return (
    <>
      <div className="inspector-title-row">
        <h3>Pipe Configuration</h3>
        {(onDuplicate || onDelete) && (
          <div className="inspector-hero-actions">
            {onDuplicate && (
              <Button
                size="sm"
                variant="ghost"
                data-testid="workflow-inspector-duplicate-pipe"
                aria-label="Duplicate pipe"
                title={canDesign ? 'Duplicate this pipe' : 'Duplicating pipes needs workflow design permission'}
                disabled={!canDesign}
                onClick={onDuplicate}
              >
                <Copy size={12} />
              </Button>
            )}
            {onDelete && (
              <Button
                size="sm"
                variant="danger"
                data-testid="workflow-inspector-delete-pipe"
                aria-label="Delete pipe"
                title={canDesign ? 'Delete this pipe (Delete / Backspace)' : 'Deleting pipes needs workflow design permission'}
                disabled={!canDesign}
                onClick={onDelete}
              >
                <Trash2 size={12} />
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="inspector-hero">
        <span className="inspector-hero-icon" aria-hidden>
          <Braces size={16} />
        </span>
        <div className="inspector-hero-meta">
          <strong>{displayName}</strong>
          <div className="inspector-hero-sub">
            <small>{pipeLabel}</small>
            <button
              type="button"
              className="inspector-id-pill"
              data-testid="workflow-inspector-pipe-id"
              aria-label={`Copy pipe ID ${pipeId}`}
              title={copiedId ? 'Copied pipe ID' : `System ID: ${pipeId} (click to copy)`}
              onClick={copyPipeId}
            >
              <code>{pipeId}</code>
              {copiedId ? <Check size={10} aria-hidden /> : <Copy size={10} aria-hidden />}
            </button>
          </div>
        </div>
      </div>
      <div className="inspector-tabs" role="tablist" aria-label="Pipe inspector sections">
        {INSPECTOR_TABS.map(({ id, label, icon: Icon }) => (
          <button
            data-testid={`workflow-inspector-tab-${id}`}
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={activeTab === id ? 'active' : ''}
            onClick={() => onTabChange(id)}
          >
            <Icon size={11} aria-hidden /> {label}
            {id === 'error' && hasErrorIndicator && (
              <span
                className="inspector-tab-dot"
                data-testid="workflow-inspector-error-indicator"
                aria-label="Has error or custom retry settings"
              />
            )}
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * A JSON-valued config field with its own text buffer.
 *
 * The textarea used to render `JSON.stringify(value)` directly, so a keystroke
 * that left the text invalid — every keystroke of typing `{"a": 1}` except the
 * last — was dropped and the field snapped back. Only pasting complete JSON in
 * one go got through. The buffer keeps what was typed; only valid JSON is
 * lifted into the config.
 */
function JsonObjectField({
  name,
  value,
  onChange,
  onValidJson,
  onInvalidJson,
}: {
  name: string;
  value: unknown;
  onChange: (value: unknown) => void;
  onValidJson: () => void;
  onInvalidJson: () => void;
}) {
  const serialized =
    typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2);
  const [text, setText] = useState(serialized);

  // Follow changes made elsewhere — the raw JSON editor — without clobbering
  // half-typed text: adopt the incoming value only when this buffer holds
  // valid JSON that says something different.
  useEffect(() => {
    setText((current) => {
      try {
        return JSON.stringify(JSON.parse(current || '{}')) ===
          JSON.stringify(value ?? {})
          ? current
          : serialized;
      } catch {
        return current;
      }
    });
    // `value` is captured through `serialized`, which changes whenever it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialized]);

  return (
    <div>
      <label>{name} (JSON)</label>
      <textarea data-testid={`workflow-inspector-json-${name}`}
        value={text}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          try {
            onChange(JSON.parse(raw || '{}'));
            onValidJson();
          } catch {
            onInvalidJson();
          }
        }}
      />
    </div>
  );
}

interface ConfigFieldProps {
  name: string;
  schema: SchemaProperty;
  value: unknown;
  onChange: (value: unknown) => void;
  onValidJson: () => void;
  onInvalidJson: () => void;
}

function ConfigField({
  name,
  schema,
  value,
  onChange,
  onValidJson,
  onInvalidJson,
}: ConfigFieldProps) {
  if (schema.enum) {
    return (
      <div>
        <label>{name}</label>
        <select data-testid={`workflow-inspector-field-${name}`}
          value={String(value)}
          onChange={(event) => onChange(event.target.value)}
        >
          {schema.enum.map((option) => (
            <option key={String(option)} value={String(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (schema.type === 'boolean') {
    return (
      <label className="checkbox-row">
        <input data-testid={`workflow-inspector-field-${name}`}
          type="checkbox"
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked)}
        />
        {name}
      </label>
    );
  }

  if (schema.type === 'integer' || schema.type === 'number') {
    return (
      <div>
        <label>{name}</label>
        <input data-testid={`workflow-inspector-field-${name}`}
          type="number"
          min={schema.minimum}
          max={schema.maximum}
          value={value === '' ? '' : Number(value)}
          onChange={(event) =>
            onChange(
              event.target.value === '' ? undefined : Number(event.target.value),
            )
          }
        />
      </div>
    );
  }

  if (schema.type === 'array' && schema.items?.type !== 'object') {
    const items = Array.isArray(value)
      ? value.map((item) => String(item ?? ''))
      : typeof value === 'string' && value.trim()
        ? value.split(',').map((item) => item.trim()).filter(Boolean)
        : [];
    return (
      <div>
        <label>{name} (comma-separated)</label>
        <CommaListInput
          data-testid={`workflow-inspector-field-${name}`}
          aria-label={name}
          placeholder="item1, item2"
          values={items}
          onChange={onChange}
        />
      </div>
    );
  }

  if (
    schema.type === 'object' ||
    schema.type === 'array' ||
    schema.additionalProperties !== undefined
  ) {
    return (
      <JsonObjectField
        name={name}
        value={value}
        onChange={onChange}
        onValidJson={onValidJson}
        onInvalidJson={onInvalidJson}
      />
    );
  }

  return (
    <div>
      <label>{name}</label>
      <input data-testid={`workflow-inspector-field-${name}`}
        type="text"
        value={String(value ?? '')}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

const CONDITION_OP_ALIASES: Record<string, string> = {
  eq: 'equals',
  ne: 'notEquals',
  gt: 'greaterThan',
  gte: 'greaterThanOrEqual',
  lt: 'lessThan',
  lte: 'lessThanOrEqual',
};

function parseConditionValue(raw: string, forceText: boolean): unknown {
  if (forceText) return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  // Only coerce clean finite numbers without leading-zero string codes (e.g. "00123")
  // or partial numeric drafts (e.g. "-", "1.").
  if (
    raw.trim() !== '' &&
    !/^0\d+$/.test(raw.trim()) &&
    !/^-?$/.test(raw.trim()) &&
    !raw.trim().endsWith('.') &&
    !Number.isNaN(Number(raw))
  ) {
    return Number(raw);
  }
  return raw;
}

function ConditionEditor({
  config,
  onPatchConfig,
  onReplaceConfig,
}: {
  config: Record<string, unknown>;
  onPatchConfig: (key: string, value: unknown) => void;
  onReplaceConfig: (next: Record<string, unknown>) => void;
}) {
  const rawOperator =
    typeof config.operator === 'string'
      ? config.operator
      : typeof config.op === 'string'
        ? config.op
        : 'equals';
  const resolvedOperator = CONDITION_OP_ALIASES[rawOperator] ?? rawOperator;
  const [draftValue, setDraftValue] = useState<string | null>(null);
  const [keepAsText, setKeepAsText] = useState<boolean>(
    typeof config.value === 'string' &&
      (config.value === 'true' ||
        config.value === 'false' ||
        (config.value.trim() !== '' && !Number.isNaN(Number(config.value)))),
  );

  const displayValue =
    draftValue !== null
      ? draftValue
      : config.value === undefined
        ? ''
        : String(config.value);
  const valueKind =
    config.value === undefined || config.value === ''
      ? 'text'
      : typeof config.value;

  return (
    <>
      <h4 className="inspector-section">Condition rule</h4>
      <label>Field path</label>
      <Input
        aria-label="Condition field"
        data-testid="workflow-condition-field"
        placeholder="e.g. status, amount, user.role"
        value={typeof config.field === 'string' ? config.field : ''}
        onChange={(ev) => onPatchConfig('field', ev.target.value)}
      />
      <label>Operator</label>
      <Select
        aria-label="Condition operator"
        data-testid="workflow-condition-operator"
        value={resolvedOperator}
        onChange={(ev) => {
          const { op: _drop, ...rest } = config;
          onReplaceConfig({ ...rest, operator: ev.target.value });
        }}
      >
        <option value="equals">equals (=)</option>
        <option value="notEquals">does not equal (≠)</option>
        <option value="greaterThan">greater than (&gt;)</option>
        <option value="greaterThanOrEqual">greater than or equal (≥)</option>
        <option value="lessThan">less than (&lt;)</option>
        <option value="lessThanOrEqual">less than or equal (≤)</option>
        <option value="contains">contains</option>
        <option value="exists">exists (is not null)</option>
      </Select>
      {resolvedOperator !== 'exists' && (
        <>
          <div className="flex items-center justify-between gap-2">
            <label>Compare value</label>
            <span className="condition-type-pill" data-testid="workflow-condition-value-type">
              {valueKind}
            </span>
          </div>
          <Input
            aria-label="Condition value"
            data-testid="workflow-condition-value"
            placeholder="e.g. paid, 100, true"
            value={displayValue}
            onChange={(ev) => {
              const raw = ev.target.value;
              setDraftValue(raw);
              onPatchConfig('value', parseConditionValue(raw, keepAsText));
            }}
            onBlur={() => {
              if (draftValue !== null) {
                onPatchConfig('value', parseConditionValue(draftValue, keepAsText));
                setDraftValue(null);
              }
            }}
          />
          <label className="checkbox-row">
            <input
              type="checkbox"
              data-testid="workflow-condition-as-text"
              checked={keepAsText}
              onChange={(ev) => {
                const nextForceText = ev.target.checked;
                setKeepAsText(nextForceText);
                const currentRaw =
                  draftValue !== null
                    ? draftValue
                    : config.value === undefined
                      ? ''
                      : String(config.value);
                if (currentRaw !== '') {
                  onPatchConfig('value', parseConditionValue(currentRaw, nextForceText));
                }
              }}
            />
            Compare as text (don&apos;t convert numbers/booleans)
          </label>
        </>
      )}
      <div className="hint">
        Matching records exit on the <strong>true</strong> port; non-matching records exit on <strong>false</strong>.
      </div>
    </>
  );
}

type MapRow = { id: number; target: string; source: string };

function mappingsRecordToRows(
  mappings: unknown,
  nextId: () => number,
): MapRow[] {
  if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) {
    return [];
  }
  return Object.entries(mappings as Record<string, unknown>).map(([target, source]) => ({
    id: nextId(),
    target,
    source: String(source ?? ''),
  }));
}

function rowsToMappingsRecord(rows: MapRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (row.target !== '') {
      out[row.target] = row.source;
    }
  }
  return out;
}

function MapFieldsEditor({
  mappings,
  includeOriginal,
  onMappingsChange,
  onIncludeOriginalChange,
}: {
  mappings: unknown;
  includeOriginal: boolean;
  onMappingsChange: (next: Record<string, string>) => void;
  onIncludeOriginalChange: (next: boolean) => void;
}) {
  const nextIdRef = useRef(1);
  const allocId = () => nextIdRef.current++;

  const [rows, setRows] = useState<MapRow[]>(() =>
    mappingsRecordToRows(mappings, allocId),
  );
  const serializedExternal = JSON.stringify(
    mappings && typeof mappings === 'object' && !Array.isArray(mappings)
      ? mappings
      : {},
  );
  const prevExternalRef = useRef(serializedExternal);

  useEffect(() => {
    if (serializedExternal === prevExternalRef.current) return;
    prevExternalRef.current = serializedExternal;
    if (JSON.stringify(rowsToMappingsRecord(rows)) !== serializedExternal) {
      setRows(mappingsRecordToRows(mappings, allocId));
    }
  }, [serializedExternal, mappings, rows]);

  const targetCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (row.target) {
        counts.set(row.target, (counts.get(row.target) ?? 0) + 1);
      }
    }
    return counts;
  }, [rows]);

  const hasDuplicates = [...targetCounts.values()].some((count) => count > 1);

  const commitRows = (nextRows: MapRow[]) => {
    setRows(nextRows);
    onMappingsChange(rowsToMappingsRecord(nextRows));
  };

  return (
    <>
      <h4 className="inspector-section">Field mappings</h4>
      {rows.map((row, index) => {
        const isDuplicate = Boolean(row.target && (targetCounts.get(row.target) ?? 0) > 1);
        return (
          <div
            key={row.id}
            data-testid={`workflow-map-row-${index}`}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr auto',
              gap: '6px',
              marginBottom: '6px',
            }}
          >
            <Input
              aria-label={`Output field ${index + 1}`}
              data-testid={`workflow-map-target-${index}`}
              placeholder="Output field"
              className={isDuplicate ? 'border-amber-500' : undefined}
              value={row.target}
              onChange={(ev) => {
                const nextTarget = ev.target.value;
                commitRows(
                  rows.map((item) =>
                    item.id === row.id ? { ...item, target: nextTarget } : item,
                  ),
                );
              }}
            />
            <Input
              aria-label={`Source path ${index + 1}`}
              data-testid={`workflow-map-source-${index}`}
              placeholder="Source path (e.g. user.email)"
              value={row.source}
              onChange={(ev) => {
                const nextSource = ev.target.value;
                commitRows(
                  rows.map((item) =>
                    item.id === row.id ? { ...item, source: nextSource } : item,
                  ),
                );
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove field mapping ${index + 1}`}
              title="Remove field mapping"
              data-testid={`workflow-map-remove-${index}`}
              onClick={() => commitRows(rows.filter((item) => item.id !== row.id))}
            >
              ×
            </Button>
          </div>
        );
      })}
      {hasDuplicates && (
        <div className="field-error" role="alert" data-testid="workflow-map-duplicate-warning">
          Duplicate output field name — each output field must be unique.
        </div>
      )}
      <Button
        size="sm"
        data-testid="workflow-map-add"
        onClick={() => {
          const existing = new Set(rows.map((r) => r.target));
          let n = rows.length + 1;
          while (existing.has(`field_${n}`)) n++;
          const nextKey = `field_${n}`;
          commitRows([...rows, { id: allocId(), target: nextKey, source: nextKey }]);
        }}
      >
        + Add field mapping
      </Button>
      <label className="checkbox-row" style={{ marginTop: '8px' }}>
        <Input
          type="checkbox"
          data-testid="workflow-map-include-original"
          style={{ width: 'auto' }}
          checked={includeOriginal}
          onChange={(ev) => onIncludeOriginalChange(ev.target.checked)}
        />
        Keep original fields on each record
      </label>
    </>
  );
}

const VERIFY_NUMERIC_OPS = new Set(['gt', 'gte', 'lt', 'lte', 'minLength', 'maxLength']);

function parseVerifyCompareValue(op: string, raw: string): unknown {
  if (op === 'matches') return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const trimmed = raw.trim();
  if (
    trimmed !== '' &&
    !/^0\d+$/.test(trimmed) &&
    !/^-?$/.test(trimmed) &&
    !trimmed.endsWith('.') &&
    !Number.isNaN(Number(trimmed))
  ) {
    return Number(trimmed);
  }
  return raw;
}

function VerifyRuleValueInput({
  op,
  value,
  ariaLabel,
  testId,
  onChange,
}: {
  op: string;
  value: unknown;
  ariaLabel: string;
  testId: string;
  onChange: (next: unknown) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  if (op === 'oneOf') {
    const list = Array.isArray(value)
      ? value.map(String)
      : typeof value === 'string' && value.trim()
        ? value.split(',').map((item) => item.trim()).filter(Boolean)
        : [];
    return (
      <CommaListInput
        aria-label={ariaLabel}
        data-testid={testId}
        placeholder="Comma-separated values (e.g. paid, pending)"
        values={list}
        onChange={onChange}
      />
    );
  }

  const externalText = Array.isArray(value)
    ? value.map(String).join(', ')
    : value === undefined
      ? ''
      : String(value);
  const displayValue = draft !== null ? draft : externalText;
  const isNumericOp = VERIFY_NUMERIC_OPS.has(op);

  return (
    <Input
      aria-label={ariaLabel}
      data-testid={testId}
      placeholder={
        op === 'matches'
          ? 'Regex pattern (e.g. ^[A-Z]{2}$)'
          : 'Compare value'
      }
      value={displayValue}
      onChange={(ev) => {
        const raw = ev.target.value;
        setDraft(raw);
        const trimmed = raw.trim();
        if (isNumericOp && (trimmed === '' || trimmed === '-' || trimmed.endsWith('.'))) {
          return;
        }
        onChange(parseVerifyCompareValue(op, raw));
      }}
      onBlur={() => {
        if (draft === null) return;
        const raw = draft;
        setDraft(null);
        const trimmed = raw.trim();
        if (trimmed === '') {
          onChange(undefined);
        } else {
          onChange(parseVerifyCompareValue(op, raw));
        }
      }}
    />
  );
}

const DEFAULT_SCRIPT_BODY = 'return records;';

export function Inspector({
  pipeId,
  data,
  credentials,
  categories,
  catalog,
  triggers,
  workflowId,
  workflowName,
  workflows,
  debugRunId,
  debugSamples = [],
  debugRunStatus,
  debugRunError,
  onChange,
  onTriggersChange,
  onEditTrigger,
  onRunManual,
  manualRunBlocked,
  selectionCount = 0,
  onDuplicatePipe,
  onDeletePipe,
  canDesign = true,
  onRunTest,
  canRun = true,
  busy = false,
  onOpenCredentials,
}: Props) {
  const [configError, setConfigError] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [scriptExpanded, setScriptExpanded] = useState(false);
  const [pendingSnippet, setPendingSnippet] = useState<{ label: string; snippet: string } | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>('settings');
  const [draftName, setDraftName] = useState(data?.name ?? '');
  const jsonEditorTheme = useJsonEditorTheme();

  useEffect(() => {
    setDraftName(data?.name ?? '');
    setPendingSnippet(null);
  }, [pipeId, data?.name]);

  const entry = useMemo(
    () => catalog.find((item) => item.type === data?.type),
    [catalog, data?.type],
  );
  const properties = useMemo(
    () => schemaProperties(entry?.configSchema),
    [entry],
  );
  const config = useMemo(
    () => (data ? parseConfig(data.config) : {}),
    [data],
  );
  const isSubWorkflow = data?.type === 'workflow.sub';
  // `triggerId` and the sub-workflow `workflowId` get dedicated pickers below,
  // so keep them out of the generic schema-driven config fields.
  const isHttpSource = data?.type === 'source.api.http';
  const isHttpTransformOrSink =
    data?.type === 'transform.http' || data?.type === 'sink.http';
  const isHttpPipe = isHttpSource || isHttpTransformOrSink;
  const isMultiHttpSource = data?.type === 'source.api.http.multi';
  // The CSV/Text sources get a dedicated editor (parsing, schema, preview)
  // covering every config key, so the generic fields stay hidden for them.
  const isDelimitedSource =
    data?.type === 'source.file.csv' || data?.type === 'source.file.text';
  // The SQL pipes' editor owns the connection, table, columns, and statement text.
  const isSqlPipe =
    data?.type === 'source.db.sql' ||
    data?.type === 'sink.db.sql' ||
    data?.type === 'sink.db.mapped-insert';
  const isSqlLookupPipe = data?.type === 'transform.db.lookup';
  const isDbPollPipe = data?.type === 'source.trigger.db-poll';
  const isFoxSchemaComparePipe = data?.type === 'source.foxschema.compare';
  const isFoxSchemaSnapshotPipe = data?.type === 'sink.foxschema.snapshot';
  const isAskAiPipe = data?.type === 'transform.foxschema.ai';
  const isChatNotifyPipe = data?.type === 'sink.notify.chat';
  const isScriptPipe = data?.type === 'transform.script';
  const isConditionPipe = data?.type === 'transform.condition';
  const isMapPipe = data?.type === 'transform.map';
  const isDedupePipe = data?.type === 'transform.dedupe';
  const isAggregatePipe = data?.type === 'transform.aggregate';
  const isRedactPipe = data?.type === 'transform.redact';
  const isVerifyPipe = data?.type === 'transform.verify';
  const isFileSink = data?.type === 'sink.file.delimited';
  const isJsonFileSink = data?.type === 'sink.file.json';
  const isSwitchPipe = data?.type === 'logic.switch';
  const isSortPipe = data?.type === 'transform.sort';
  const needsEngineCredential =
    data?.type === 'sink.notify.email' ||
    data?.type === 'sink.notify.sms' ||
    data?.type === 'sink.notify.chat' ||
    data?.type === 'source.db.postgres' ||
    data?.type === 'source.db.mysql' ||
    data?.type === 'sink.postgres' ||
    data?.type === 'sink.mysql';
  const SQL_OWNED_KEYS = new Set([
    'sql',
    'dialect',
    'schema',
    'mode',
    'table',
    'columns',
    'upsertKey',
    'upsertKeys',
    'upsertCondition',
    'columnMapping',
    'createTableIfMissing',
    'transaction',
  ]);
  const propertyKeys = Object.keys(properties).filter(
    (key) =>
      !isDelimitedSource &&
      !isMultiHttpSource &&
      !isSqlLookupPipe &&
      !isDbPollPipe &&
      !isFoxSchemaComparePipe &&
      !isFoxSchemaSnapshotPipe &&
      !isAskAiPipe &&
      !isChatNotifyPipe &&
      !isConditionPipe &&
      !isMapPipe &&
      !isDedupePipe &&
      !isAggregatePipe &&
      !isRedactPipe &&
      !isVerifyPipe &&
      !isFileSink &&
      !isJsonFileSink &&
      !isSwitchPipe &&
      !isSortPipe &&
      !(isSqlPipe && SQL_OWNED_KEYS.has(key)) &&
      !(isScriptPipe && key === 'script') &&
      !(entry?.triggerKind && key === 'triggerId') &&
      !(isSubWorkflow && key === 'workflowId') &&
      !(isSubWorkflow && key === 'workflowVersion') &&
      !(isHttpSource && HTTP_REQUEST_KEYS.has(key)) &&
      !(isHttpTransformOrSink && key === 'request'),
  );
  const subWorkflowId =
    typeof config.workflowId === 'string' ? config.workflowId : '';
  const subWorkflowVersion =
    typeof config.workflowVersion === 'number' ? config.workflowVersion : '';
  const callableWorkflows = workflows.filter(
    (workflow) =>
      workflow.id !== workflowId &&
      (workflow.callable === true ||
        workflow.triggers.some(
          (trigger) => trigger.kind === 'parent' && trigger.enabled,
        ) ||
        workflow.triggers.some((trigger) => trigger.kind === 'manual')),
  );
  const boundTriggerId =
    typeof config.triggerId === 'string' ? config.triggerId : '';
  const bindableTriggers = entry?.triggerKind
    ? triggers.filter(
        (trigger) =>
          entry.triggerKind === '*' || trigger.kind === entry.triggerKind,
      )
    : [];
  const boundTrigger = bindableTriggers.find(
    (trigger) => trigger.id === boundTriggerId,
  );

  if (!pipeId || !data) {
    return (
      <aside className="inspector">
        <h3>Parameters</h3>
        {selectionCount > 1 ? (
          <p className="empty" data-testid="workflow-inspector-multi-selection">
            {selectionCount} pipes selected. Drag one to move them together,
            or press Delete to remove them. Select a single pipe to edit it.
          </p>
        ) : (
          <p className="empty">
            Select a node on the canvas to edit its settings. Drag between handles
            to connect pipes. Shift-drag to select several pipes.
          </p>
        )}
      </aside>
    );
  }

  const header = (
    <InspectorHeader
      pipeId={data.pipeId}
      pipeName={data.name}
      pipeLabel={entry?.label ?? data.type}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      hasErrorIndicator={Boolean(debugRunError) || data.retryAttempts !== 3}
      onDuplicate={onDuplicatePipe ? () => onDuplicatePipe(pipeId) : undefined}
      onDelete={onDeletePipe ? () => onDeletePipe(pipeId) : undefined}
      canDesign={canDesign}
    />
  );

  if (activeTab === 'input' || activeTab === 'output') {
    return (
      <aside className="inspector">
        {header}
        <DebugIoPanel
          direction={activeTab === 'input' ? 'in' : 'out'}
          data={data}
          samples={debugSamples}
          debugRunId={debugRunId}
          debugRunStatus={debugRunStatus}
          declaredPorts={
            activeTab === 'input' ? data.inputs : data.outputs
          }
          onRunTest={onRunTest}
          canRun={canRun}
          busy={busy}
        />
      </aside>
    );
  }

  if (activeTab === 'error') {
    return (
      <aside className="inspector">
        {header}
        <div className="inspector-debug-io">
          {debugRunError ? (
            <div className="field-error">{debugRunError}</div>
          ) : (
            <div className="inspector-tab-placeholder compact">
              <AlertTriangle size={18} />
              <p>{TAB_DESCRIPTIONS.error}</p>
              <p className="hint">
                Retry attempts: {data.retryAttempts}. Soft branches use ports
                (false / rejects); hard failures surface here after a debug run.
              </p>
            </div>
          )}
          <label>Retry attempts (0 = off)</label>
          <input data-testid="workflow-inspector-retry-attempts"
            type="number"
            min={0}
            max={20}
            value={data.retryAttempts}
            onChange={(ev) =>
              onChange(pipeId, {
                retryAttempts: Math.max(0, Number(ev.target.value) || 0),
              })
            }
          />
        </div>
      </aside>
    );
  }

  const patchConfig = (key: string, value: unknown) => {
    const next = { ...parseConfig(data.config), [key]: value };
    if (value === '' || value === undefined) delete next[key];
    onChange(pipeId, { config: JSON.stringify(next, null, 2) });
  };

  const isDatabasePipe =
    data.type.includes('.db.') ||
    data.type.includes('.sql') ||
    data.type.includes('.foxschema.') ||
    data.type === 'sink.postgres' ||
    data.type === 'sink.mysql';
  const pickerCredentials = isDatabasePipe
    ? credentials
    : credentials.filter((c) => c.source !== 'foxschema' || c.id === data.credentialId);

  const credentialPicker = (
    <>
      <FilterPicker
        id="pipe-credential"
        mode="single"
        testId="pipe-credential"
        options={pickerCredentials.map((c) => ({
          id: c.id,
          label: c.name,
          badge: c.kind,
          detail: c.source === 'foxschema' ? 'Saved database connection' : (c.source ?? 'local'),
          testId: `pipe-credential-option-${c.id}`,
        }))}
        selectedId={data.credentialId || null}
        onSelect={(credentialId) => onChange(pipeId, { credentialId })}
        clearLabel="none"
        placeholder="Filter by name or kind…"
        summary={credentialSummary(credentials, data.credentialId)}
      />
      {pickerCredentials.length === 0 && onOpenCredentials && (
        <button
          type="button"
          className="linkish"
          data-testid="workflow-inspector-manage-credentials"
          onClick={onOpenCredentials}
        >
          No credentials saved — add one in Credentials →
        </button>
      )}
    </>
  );

  return (
    <aside className="inspector">
      {header}

      <label htmlFor="workflow-inspector-pipe-name">Pipe name</label>
      <input
        id="workflow-inspector-pipe-name"
        data-testid="workflow-inspector-pipe-name"
        value={draftName}
        placeholder={entry?.label ?? data.type}
        maxLength={PIPE_NAME_MAX_LENGTH}
        onChange={(ev) => {
          const next = ev.target.value;
          setDraftName(next);
          onChange(pipeId, { name: next });
        }}
        onBlur={(ev) => {
          const trimmed = ev.target.value.trim();
          if (trimmed !== draftName) {
            setDraftName(trimmed);
            onChange(pipeId, { name: trimmed });
          }
        }}
        onKeyDown={(ev) => {
          if (ev.key === 'Enter') {
            ev.currentTarget.blur();
          }
        }}
      />

      {entry?.triggerKind && (
        <>
          <label>Workflow trigger</label>
          <select data-testid="workflow-inspector-trigger"
            value={boundTriggerId}
            onChange={(ev) => patchConfig('triggerId', ev.target.value)}
          >
            <option value="">
              {bindableTriggers.length ? 'Not bound' : 'No matching trigger'}
            </option>
            {bindableTriggers.map((trigger) => (
              <option key={trigger.id} value={trigger.id}>
                {trigger.id} ({trigger.kind})
              </option>
            ))}
          </select>
          {boundTrigger && (
            <TriggerInlineSettings
              key={boundTrigger.id}
              trigger={boundTrigger}
              credentials={credentials}
              workflows={workflows}
              currentWorkflowId={workflowId}
              workflowName={workflowName}
              onChange={(next) =>
                onTriggersChange(
                  triggers.map((trigger) =>
                    trigger.id === boundTrigger.id ? next : trigger,
                  ),
                )
              }
              {...(onRunManual && boundTrigger.kind === 'manual'
                ? {
                    onRun: () => onRunManual(boundTrigger.id),
                    runBlocked: manualRunBlocked?.(boundTrigger.id) ?? null,
                  }
                : {})}
            />
          )}
          <button data-testid="workflow-inspector-open-in-trigger"
            type="button"
            className="linkish"
            disabled={!boundTriggerId}
            onClick={() => boundTriggerId && onEditTrigger(boundTriggerId)}
          >
            Open in trigger dialog
          </button>
          <div className="hint">
            Stored on the workflow trigger — shared with the Triggers dialog.
          </div>
        </>
      )}

      {isSubWorkflow && (
        <>
          <label>Workflow to call</label>
          <select data-testid="workflow-inspector-sub-workflow-id"
            value={subWorkflowId}
            onChange={(ev) => {
              const id = ev.target.value;
              const selected = callableWorkflows.find((w) => w.id === id);
              const next: Record<string, unknown> = {
                ...parseConfig(data.config),
              };
              if (!id) {
                delete next.workflowId;
                delete next.workflowVersion;
              } else {
                next.workflowId = id;
                if (selected) next.workflowVersion = selected.version;
              }
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
            }}
          >
            <option value="">
              {callableWorkflows.length
                ? 'Choose a workflow…'
                : 'No saved workflows'}
            </option>
            {callableWorkflows.map((workflow) => (
              <option key={workflow.id} value={workflow.id}>
                {workflow.id}
                {workflow.purpose ? ` — ${workflow.purpose}` : ''}
                {` (v${workflow.version})`}
              </option>
            ))}
            {subWorkflowId &&
              !callableWorkflows.some((w) => w.id === subWorkflowId) && (
                <option value={subWorkflowId}>
                  {subWorkflowId} (not saved)
                </option>
              )}
          </select>
          <label>Version pin</label>
          <input data-testid="workflow-inspector-sub-workflow-version"
            type="number"
            min={1}
            placeholder="latest"
            value={subWorkflowVersion}
            onChange={(ev) => {
              const raw = ev.target.value.trim();
              patchConfig(
                'workflowVersion',
                raw ? Math.max(1, Number(raw) || 1) : undefined,
              );
            }}
          />
          <div className="hint">
            Prefer workflows with a parent trigger. Pin a version so callers
            keep a stable procedure; omit to use latest.
          </div>
        </>
      )}

      {isConditionPipe && (
        <ConditionEditor
          key={pipeId}
          config={config}
          onPatchConfig={patchConfig}
          onReplaceConfig={(next) =>
            onChange(pipeId, { config: JSON.stringify(next, null, 2) })
          }
        />
      )}

      {isMapPipe && (
        <MapFieldsEditor
          key={pipeId}
          mappings={config.mappings}
          includeOriginal={Boolean(config.includeOriginal ?? true)}
          onMappingsChange={(nextMappings) => patchConfig('mappings', nextMappings)}
          onIncludeOriginalChange={(checked) => patchConfig('includeOriginal', checked)}
        />
      )}

      {isDedupePipe && (() => {
        const keys = Array.isArray(config.keys) ? config.keys.map(String) : [];
        const keepValue = config.keep === 'first' ? 'first' : 'last';
        return (
          <>
            <h4 className="inspector-section">Deduplicate rows</h4>
            <label>Key fields (comma-separated)</label>
            <CommaListInput
              key={pipeId}
              aria-label="Dedupe key fields"
              data-testid="workflow-dedupe-keys"
              placeholder="id, or tenant_id, user_id"
              values={keys}
              onChange={(nextKeys) => patchConfig('keys', nextKeys)}
            />
            <label>Keep occurrence</label>
            <Select
              aria-label="Dedupe keep occurrence"
              data-testid="workflow-dedupe-keep"
              value={keepValue}
              onChange={(ev) => patchConfig('keep', ev.target.value)}
            >
              <option value="last">Keep last occurrence (latest wins)</option>
              <option value="first">Keep first occurrence (earliest wins)</option>
            </Select>
            <div className="hint">
              Unique records exit on <strong>out</strong>; duplicate records exit on <strong>rejects</strong>.
            </div>
          </>
        );
      })()}

      {isAggregatePipe && (() => {
        type MetricItem = { fn: string; field?: string; as: string };
        const groupBy = Array.isArray(config.groupBy)
          ? config.groupBy.map(String)
          : [];
        const metrics: MetricItem[] = Array.isArray(config.metrics)
          ? (config.metrics as MetricItem[])
          : [];
        const updateMetrics = (next: MetricItem[]) => {
          patchConfig('metrics', next);
          setConfigError(null);
        };
        return (
          <>
            <h4 className="inspector-section">Aggregate &amp; Group By</h4>
            <label>Group by fields (comma-separated, leave blank for total)</label>
            <CommaListInput
              key={pipeId}
              aria-label="Aggregate group by fields"
              data-testid="workflow-aggregate-group-by"
              placeholder="e.g. region, status"
              values={groupBy}
              onChange={(cols) => patchConfig('groupBy', cols)}
            />
            <label>Metrics</label>
            {metrics.map((m, idx) => (
              <div
                key={idx}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr 1fr auto',
                  gap: '4px',
                  marginBottom: '6px',
                }}
              >
                <Select
                  aria-label={`Aggregate metric ${idx + 1} function`}
                  data-testid={`workflow-aggregate-fn-${idx}`}
                  value={m.fn || 'count'}
                  onChange={(ev) =>
                    updateMetrics(
                      metrics.map((item, i) =>
                        i === idx ? { ...item, fn: ev.target.value } : item,
                      ),
                    )
                  }
                >
                  <option value="count">COUNT</option>
                  <option value="sum">SUM</option>
                  <option value="avg">AVG</option>
                  <option value="min">MIN</option>
                  <option value="max">MAX</option>
                </Select>
                <Input
                  aria-label={`Aggregate metric ${idx + 1} source field`}
                  data-testid={`workflow-aggregate-field-${idx}`}
                  placeholder={m.fn === 'count' ? '* (all rows)' : 'amount'}
                  value={m.field ?? ''}
                  onChange={(ev) =>
                    updateMetrics(
                      metrics.map((item, i) => {
                        if (i !== idx) return item;
                        const field = ev.target.value.trim();
                        if (!field) {
                          const { field: _drop, ...rest } = item;
                          return rest;
                        }
                        return { ...item, field };
                      }),
                    )
                  }
                />
                <Input
                  aria-label={`Aggregate metric ${idx + 1} output alias`}
                  data-testid={`workflow-aggregate-as-${idx}`}
                  placeholder="Output field"
                  value={m.as ?? ''}
                  onChange={(ev) =>
                    updateMetrics(
                      metrics.map((item, i) =>
                        i === idx ? { ...item, as: ev.target.value } : item,
                      ),
                    )
                  }
                />
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove aggregate metric ${idx + 1}`}
                  title="Remove metric"
                  data-testid={`workflow-aggregate-remove-${idx}`}
                  onClick={() => updateMetrics(metrics.filter((_, i) => i !== idx))}
                >
                  ×
                </Button>
              </div>
            ))}
            <Button
              size="sm"
              data-testid="workflow-aggregate-add-metric"
              onClick={() =>
                updateMetrics([
                  ...metrics,
                  { fn: 'count', as: `metric_${metrics.length + 1}` },
                ])
              }
            >
              + Add metric
            </Button>
          </>
        );
      })()}

      {isRedactPipe && (() => {
        const fields = Array.isArray(config.fields)
          ? config.fields.map(String)
          : [];
        const strategy =
          typeof config.strategy === 'string' ? config.strategy : 'mask';
        return (
          <>
            <h4 className="inspector-section">PII Redaction</h4>
            <label>Fields to redact (comma-separated)</label>
            <CommaListInput
              key={pipeId}
              aria-label="Redact fields"
              data-testid="workflow-redact-fields"
              placeholder="email, phone, ssn, tax_id"
              values={fields}
              onChange={(nextFields) => patchConfig('fields', nextFields)}
            />
            <label>Redaction strategy</label>
            <Select
              aria-label="Redact strategy"
              data-testid="workflow-redact-strategy"
              value={strategy}
              onChange={(ev) => patchConfig('strategy', ev.target.value)}
            >
              <option value="mask">Mask characters (a***@domain.com / ***1234)</option>
              <option value="hash">Deterministic SHA-256 prefix (preserves join keys)</option>
              <option value="null">Replace value with NULL</option>
              <option value="drop">Remove field from record</option>
            </Select>
            <div className="hint">
              Sanitizes sensitive columns before exporting files or copying production data into staging databases.
            </div>
          </>
        );
      })()}

      {isVerifyPipe && (() => {
        type VerifyRuleItem = { field: string; op: string; value?: unknown; message?: string };
        const rules: VerifyRuleItem[] = Array.isArray(config.rules)
          ? (config.rules as VerifyRuleItem[])
          : [];
        const updateRules = (nextRules: VerifyRuleItem[]) => {
          patchConfig('rules', nextRules);
          setConfigError(null);
        };
        const onInvalid =
          typeof config.onInvalid === 'string' ? config.onInvalid : 'reject';
        const minScore =
          typeof config.minScore === 'number' ? config.minScore : 1;
        const outputField =
          typeof config.outputField === 'string'
            ? config.outputField
            : 'verification';

        return (
          <>
            <h4 className="inspector-section">Verification rules</h4>
            {rules.map((rule, index) => {
              const needsValue =
                rule.op !== 'exists' && rule.op !== 'notEmpty';
              return (
                <div
                  key={index}
                  style={{
                    border: '1px solid var(--border-soft)',
                    borderRadius: '4px',
                    padding: '6px',
                    marginBottom: '6px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    background: 'var(--panel-2)',
                  }}
                >
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr auto',
                      gap: '4px',
                    }}
                  >
                    <Input
                      aria-label={`Verify rule ${index + 1} field`}
                      data-testid={`workflow-verify-rule-field-${index}`}
                      placeholder="Field path (e.g. amount)"
                      value={rule.field ?? ''}
                      onChange={(ev) => {
                        const next = rules.map((r, i) =>
                          i === index ? { ...r, field: ev.target.value } : r,
                        );
                        updateRules(next);
                      }}
                    />
                    <Select
                      aria-label={`Verify rule ${index + 1} operator`}
                      data-testid={`workflow-verify-rule-op-${index}`}
                      value={rule.op || 'exists'}
                      onChange={(ev) => {
                        const nextOp = ev.target.value;
                        const next = rules.map((r, i) => {
                          if (i !== index) return r;
                          if (nextOp === 'exists' || nextOp === 'notEmpty') {
                            const { value: _drop, ...rest } = r;
                            return { ...rest, op: nextOp };
                          }
                          return { ...r, op: nextOp };
                        });
                        updateRules(next);
                      }}
                    >
                      <option value="exists">exists (not null)</option>
                      <option value="notEmpty">not empty</option>
                      <option value="equals">equals (=)</option>
                      <option value="notEquals">does not equal (≠)</option>
                      <option value="gt">greater than (&gt;)</option>
                      <option value="gte">greater or equal (≥)</option>
                      <option value="lt">less than (&lt;)</option>
                      <option value="lte">less or equal (≤)</option>
                      <option value="matches">matches regex</option>
                      <option value="oneOf">one of (a, b)</option>
                      <option value="minLength">min length</option>
                      <option value="maxLength">max length</option>
                    </Select>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove verify rule ${index + 1}`}
                      title="Remove rule"
                      data-testid={`workflow-verify-rule-remove-${index}`}
                      onClick={() =>
                        updateRules(rules.filter((_, i) => i !== index))
                      }
                    >
                      ×
                    </Button>
                  </div>
                  {needsValue && (
                    <VerifyRuleValueInput
                      key={`${pipeId}:verify:${index}:${rule.op || 'equals'}`}
                      op={rule.op || 'equals'}
                      value={rule.value}
                      ariaLabel={`Verify rule ${index + 1} value`}
                      testId={`workflow-verify-rule-value-${index}`}
                      onChange={(nextVal) => {
                        const next = rules.map((r, i) => {
                          if (i !== index) return r;
                          if (nextVal === undefined) {
                            const { value: _drop, ...rest } = r;
                            return rest;
                          }
                          return { ...r, value: nextVal };
                        });
                        updateRules(next);
                      }}
                    />
                  )}
                  <Input
                    aria-label={`Verify rule ${index + 1} message`}
                    data-testid={`workflow-verify-rule-message-${index}`}
                    placeholder="Failure message (optional)"
                    value={rule.message ?? ''}
                    onChange={(ev) => {
                      const next = rules.map((r, i) => {
                        if (i !== index) return r;
                        const msg = ev.target.value;
                        if (!msg) {
                          const { message: _drop, ...rest } = r;
                          return rest;
                        }
                        return { ...r, message: msg };
                      });
                      updateRules(next);
                    }}
                  />
                </div>
              );
            })}
            <Button
              size="sm"
              data-testid="workflow-verify-add-rule"
              onClick={() =>
                updateRules([
                  ...rules,
                  { field: 'id', op: 'exists' },
                ])
              }
            >
              + Add verification rule
            </Button>

            <label style={{ marginTop: '8px' }}>On invalid record</label>
            <Select
              aria-label="On invalid record"
              data-testid="workflow-verify-on-invalid"
              value={onInvalid}
              onChange={(ev) => patchConfig('onInvalid', ev.target.value)}
            >
              <option value="reject">Send to rejects port (dead-letter)</option>
              <option value="annotate">Annotate record with verdict and pass through</option>
              <option value="fail">Stop and fail workflow run</option>
            </Select>

            <label>Minimum score (0–1)</label>
            <Input
              aria-label="Minimum score"
              data-testid="workflow-verify-min-score"
              type="number"
              min={0}
              max={1}
              step={0.1}
              value={minScore}
              onChange={(ev) => {
                const n = Number(ev.target.value);
                patchConfig(
                  'minScore',
                  Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1,
                );
              }}
            />

            <label>Verdict output field</label>
            <Input
              aria-label="Verdict output field"
              data-testid="workflow-verify-output-field"
              placeholder="verification"
              value={outputField}
              onChange={(ev) => patchConfig('outputField', ev.target.value)}
            />
            <div className="hint">
              Passing records exit on <strong>out</strong>; failed records route
              according to <em>On invalid record</em> (<strong>rejects</strong>,
              annotated pass-through, or hard fail).
            </div>
          </>
        );
      })()}

      {isFileSink && (() => {
        const columns = Array.isArray(config.columns)
          ? config.columns.map(String)
          : [];
        const modeValue =
          config.mode === 'overwrite' ? 'overwrite' : 'append';
        const delimiterValue =
          typeof config.delimiter === 'string' ? config.delimiter : ',';
        const newlineValue = config.newline === '\r\n' ? '\r\n' : '\n';
        const headerChecked = config.header !== false;
        const escapeChecked = config.escapeFormulas !== false;

        return (
          <>
            <h4 className="inspector-section">CSV / Delimited file output</h4>
            <label>File path (inside workflow-files/)</label>
            <Input
              aria-label="Output file path"
              data-testid="workflow-file-sink-path"
              placeholder="exports/data.csv"
              value={typeof config.path === 'string' ? config.path : ''}
              onChange={(ev) => patchConfig('path', ev.target.value)}
            />

            <label>Columns to write (comma-separated)</label>
            <CommaListInput
              key={pipeId}
              aria-label="Output columns"
              data-testid="workflow-file-sink-columns"
              placeholder="id, name, country"
              values={columns}
              onChange={(cols) => patchConfig('columns', cols)}
            />

            <label>Write mode</label>
            <Select
              aria-label="File write mode"
              data-testid="workflow-file-sink-mode"
              value={modeValue}
              onChange={(ev) => patchConfig('mode', ev.target.value)}
            >
              <option value="overwrite">Overwrite file each run</option>
              <option value="append">Append rows to file</option>
            </Select>

            <label>Delimiter</label>
            <Select
              aria-label="Delimiter"
              data-testid="workflow-file-sink-delimiter"
              value={delimiterValue}
              onChange={(ev) => patchConfig('delimiter', ev.target.value)}
            >
              <option value=",">Comma (,)</option>
              <option value={'\t'}>Tab (\t)</option>
              <option value=";">Semicolon (;)</option>
              <option value="|">Pipe (|)</option>
            </Select>

            <label>Line ending</label>
            <Select
              aria-label="Line ending"
              data-testid="workflow-file-sink-newline"
              value={newlineValue}
              onChange={(ev) => patchConfig('newline', ev.target.value)}
            >
              <option value={'\n'}>LF — Unix / macOS (\n)</option>
              <option value={'\r\n'}>CRLF — Windows / Excel (\r\n)</option>
            </Select>

            <label className="checkbox-row" style={{ marginTop: '6px' }}>
              <Input
                type="checkbox"
                data-testid="workflow-file-sink-header"
                style={{ width: 'auto' }}
                checked={headerChecked}
                onChange={(ev) => patchConfig('header', ev.target.checked)}
              />
              Write header row
            </label>

            <label className="checkbox-row">
              <Input
                type="checkbox"
                data-testid="workflow-file-sink-escape"
                style={{ width: 'auto' }}
                checked={escapeChecked}
                onChange={(ev) =>
                  patchConfig('escapeFormulas', ev.target.checked)
                }
              />
              Escape spreadsheet formulas
            </label>
          </>
        );
      })()}

      {isHttpPipe && (
        <>
          <h4 className="inspector-section">HTTP request</h4>
          <HttpRequestEditor
            // Remount per node: the editor keeps local buffers (body JSON,
            // Zod schema, test data) that must never bleed across pipes.
            key={pipeId}
            value={toHttpRequestValue(
              isHttpTransformOrSink &&
                config.request &&
                typeof config.request === 'object' &&
                !Array.isArray(config.request)
                ? (config.request as Record<string, unknown>)
                : config,
            )}
            credentials={credentials}
            onChange={(request: HttpRequestValue) => {
              const current = parseConfig(data.config);
              const next: Record<string, unknown> = isHttpTransformOrSink
                ? { ...current, request }
                : { ...current, ...request };
              if (!isHttpTransformOrSink) delete next.request;
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isDelimitedSource && (
        <>
          <h4 className="inspector-section">
            {data.type === 'source.file.csv' ? 'CSV source' : 'Text source'}
          </h4>
          <DelimitedSourceEditor
            // Remount per node: the editor keeps local buffers (Zod code,
            // sample text, preview) that must never bleed across pipes.
            key={pipeId}
            kind={data.type === 'source.file.csv' ? 'csv' : 'text'}
            config={config}
            onChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isMultiHttpSource && (
        <>
          <h4 className="inspector-section">Parallel HTTP endpoints</h4>
          <MultiHttpEditor
            key={pipeId}
            config={config}
            credentials={credentials}
            onChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isSqlPipe && (
        <>
          <h4 className="inspector-section">
            {data.type === 'sink.db.mapped-insert'
              ? 'Mapped SQL write'
              : data.type === 'sink.db.sql'
                ? 'SQL write'
                : 'SQL query'}
          </h4>
          <SqlPipeEditor
            key={pipeId}
            type={data.type as SqlPipeType}
            config={config}
            credentialId={data.credentialId}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
            onCredentialChange={(credentialId) => onChange(pipeId, { credentialId })}
            sqlEditorContext={{
              workflowId,
              workflowName,
              nodeId: pipeId,
              label: data.name || data.pipeId,
            }}
          />
        </>
      )}

      {isSqlLookupPipe && (
        <>
          <h4 className="inspector-section">SQL lookup</h4>
          <SqlLookupEditor
            key={pipeId}
            config={config}
            credentialId={data.credentialId}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
            onCredentialChange={(credentialId) => onChange(pipeId, { credentialId })}
            sqlEditorContext={{
              workflowId,
              workflowName,
              nodeId: pipeId,
              label: data.name || data.pipeId,
            }}
          />
        </>
      )}

      {isDbPollPipe && (
        <>
          <h4 className="inspector-section">DB watermark poll</h4>
          <DbPollEditor
            key={pipeId}
            config={config}
            credentialId={data.credentialId}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
            onCredentialChange={(credentialId) => onChange(pipeId, { credentialId })}
            sqlEditorContext={{
              workflowId,
              workflowName,
              nodeId: pipeId,
              label: data.name || data.pipeId,
            }}
          />
        </>
      )}

      {isFoxSchemaComparePipe && (
        <>
          <h4 className="inspector-section">Schema compare</h4>
          <FoxSchemaCompareEditor
            key={pipeId}
            config={config}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isFoxSchemaSnapshotPipe && (
        <>
          <h4 className="inspector-section">Capture snapshot</h4>
          <FoxSchemaSnapshotEditor
            key={pipeId}
            config={config}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isAskAiPipe && (
        <>
          <h4 className="inspector-section">Ask AI</h4>
          <FoxSchemaAskAiEditor
            key={pipeId}
            config={config}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isChatNotifyPipe && (
        <>
          <h4 className="inspector-section">Chat alert</h4>
          <ChatNotifyEditor
            key={pipeId}
            config={config}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isJsonFileSink && (
        <>
          <h4 className="inspector-section">Write JSON file</h4>
          <JsonFileSinkEditor
            key={pipeId}
            pipeId={pipeId}
            config={config}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isSwitchPipe && (
        <>
          <h4 className="inspector-section">Switch cases</h4>
          <SwitchRouterEditor
            key={pipeId}
            config={config}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isSortPipe && (
        <>
          <h4 className="inspector-section">Sort &amp; Top-N</h4>
          <SortPipeEditor
            key={pipeId}
            config={config}
            onConfigChange={(next) => {
              onChange(pipeId, { config: JSON.stringify(next, null, 2) });
              setConfigError(null);
            }}
          />
        </>
      )}

      {isScriptPipe && (
        <>
          <div className="flex items-center justify-between gap-2 mt-2 mb-1">
            <h4 className="inspector-section m-0">Script</h4>
            <button
              type="button"
              data-testid="workflow-script-expand"
              className="linkish"
              onClick={() => setScriptExpanded((v) => !v)}
            >
              {scriptExpanded ? 'Compact editor' : 'Expand editor'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
            {(
              [
                [
                  'map',
                  'Map fields',
                  `return records.map((r) => ({\n  ...r,\n  processed_at: new Date().toISOString(),\n}));`,
                ],
                [
                  'filter',
                  'Filter rows',
                  `return records.filter((r) => r.status === 'active' && Number(r.amount ?? 0) > 0);`,
                ],
                [
                  'dedupe',
                  'Dedupe by ID',
                  `const seen = new Set();\nreturn records.filter((r) => {\n  const key = String(r.id ?? '');\n  if (!key || seen.has(key)) return false;\n  seen.add(key);\n  return true;\n});`,
                ],
                [
                  'rollup',
                  'Group / Rollup',
                  `const groups = new Map();\nfor (const r of records) {\n  const key = String(r.category ?? 'default');\n  const cur = groups.get(key) ?? { category: key, count: 0, total: 0 };\n  cur.count += 1;\n  cur.total += Number(r.amount ?? 0);\n  groups.set(key, cur);\n}\nreturn [...groups.values()];`,
                ],
              ] as const
            ).map(([id, label, snippet]) => (
              <Button
                key={id}
                size="sm"
                variant="ghost"
                data-testid={`workflow-script-snippet-${id}`}
                onClick={() => {
                  const currentScript =
                    typeof config.script === 'string' ? config.script.trim() : '';
                  if (!currentScript || currentScript === DEFAULT_SCRIPT_BODY) {
                    patchConfig('script', snippet);
                    setPendingSnippet(null);
                  } else {
                    setPendingSnippet({ label, snippet });
                  }
                }}
                title={`Apply ${label} starter template`}
              >
                + {label}
              </Button>
            ))}
          </div>
          {pendingSnippet && (
            <div className="inline-confirm-bar" role="alert" data-testid="workflow-script-snippet-confirm-bar">
              <span>Replace current script with &ldquo;{pendingSnippet.label}&rdquo;?</span>
              <div className="inline-confirm-actions">
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="workflow-script-snippet-confirm"
                  onClick={() => {
                    patchConfig('script', pendingSnippet.snippet);
                    setPendingSnippet(null);
                  }}
                >
                  Replace
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="workflow-script-snippet-cancel"
                  onClick={() => setPendingSnippet(null)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
          <div className="monaco-frame">
            <Editor
              height={scriptExpanded ? '400px' : '220px'}
              language="javascript"
              theme={jsonEditorTheme}
              value={typeof config.script === 'string' ? config.script : ''}
              onChange={(value: string | undefined) => patchConfig('script', value ?? '')}
              options={{ ...JSON_EDITOR_OPTIONS, lineNumbers: 'on' }}
            />
          </div>
          <div className="hint">
            The body of a function that receives <code>records</code> and returns the new array. It runs in
            an isolated process with no file, network or environment access, and its <code>console.log</code>{' '}
            lines appear in the run log.
          </div>
        </>
      )}

      {propertyKeys.length > 0 && (
        <>
          <h4 className="inspector-section">
            {isHttpSource ? 'Response' : 'Config'}
          </h4>
          {propertyKeys.map((key) => {
            const schema = properties[key]!;
            const value = config[key] ?? schema.default ?? '';

            return (
              <ConfigField
                // Keyed by pipe as well as field: JSON fields hold a text
                // buffer that must not carry over to another pipe's config.
                key={`${pipeId}:${key}`}
                name={key}
                schema={schema}
                value={value}
                onChange={(nextValue) => patchConfig(key, nextValue)}
                onValidJson={() => setConfigError(null)}
                onInvalidJson={() => setConfigError(`${key}: invalid JSON`)}
              />
            );
          })}
        </>
      )}

      {!entry?.simple && needsEngineCredential && (
        <>
          <label htmlFor="pipe-credential">Credential</label>
          {credentialPicker}
        </>
      )}

      {!entry?.simple && (
        <details className="inspector-advanced" style={{ marginTop: '14px' }}>
          <summary className="linkish" style={{ cursor: 'pointer', userSelect: 'none' }}>
            Advanced &amp; execution options
          </summary>
          <div style={{ marginTop: '8px' }}>
            <label>Type</label>
            <select data-testid="workflow-inspector-type"
              value={data.type}
              onChange={(ev) => {
                const selected = catalog.find((e) => e.type === ev.target.value);
                if (selected) {
                  onChange(pipeId, { type: selected.type, role: selected.role });
                }
              }}
            >
              {categories.map((category) => (
                <optgroup key={category.id} label={category.label}>
                  {category.entries.map((e) => (
                    <option key={e.type} value={e.type}>
                      {e.label} ({e.type})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>

            <label>Intent</label>
            <input data-testid="workflow-inspector-intent"
              value={data.intent ?? ''}
              placeholder={entry?.label ?? 'What this pipe does'}
              onChange={(ev) =>
                onChange(pipeId, {
                  intent: ev.target.value.trim() || undefined,
                })
              }
            />
            <div className="hint">
              Optional one-liner for agents; defaults to the pipe type name.
            </div>

            {!needsEngineCredential && (
              <>
                <label htmlFor="pipe-credential">Credential override</label>
                {credentialPicker}
              </>
            )}

            <label>Concurrency (×N workers)</label>
            <input data-testid="workflow-inspector-concurrency"
              type="number"
              min={1}
              max={64}
              value={data.concurrency}
              onChange={(ev) =>
                onChange(pipeId, { concurrency: Math.max(1, Number(ev.target.value) || 1) })
              }
            />

            <div className="hint" style={{ marginTop: '8px' }}>
              Retries ({data.retryAttempts} attempt{data.retryAttempts === 1 ? '' : 's'}) are configured in{' '}
              <button
                type="button"
                className="linkish"
                data-testid="workflow-inspector-open-error-tab"
                onClick={() => setActiveTab('error')}
              >
                Error Handling →
              </button>
            </div>

            <button data-testid="workflow-inspector-show-raw"
              type="button"
              className="linkish"
              style={{ marginTop: '8px' }}
              onClick={() => setShowRaw((open) => !open)}
            >
              {showRaw ? 'Hide raw JSON' : 'Edit raw JSON'}
            </button>
            {showRaw && (
              <>
                <div className="flex items-center justify-between gap-2 mt-1">
                  <label className="m-0">Config (JSON)</label>
                  <button
                    type="button"
                    data-testid="workflow-inspector-format-raw"
                    className="linkish"
                    onClick={() => {
                      try {
                        const parsed = JSON.parse(data.config || '{}');
                        onChange(pipeId, { config: JSON.stringify(parsed, null, 2) });
                        setConfigError(null);
                      } catch {
                        setConfigError('Not valid JSON — fix syntax errors before formatting.');
                      }
                    }}
                  >
                    Format JSON
                  </button>
                </div>
                <div className="monaco-frame">
                  <Editor
                    height="220px"
                    language="json"
                    theme={jsonEditorTheme}
                    value={data.config}
                    onChange={(value: string | undefined) => {
                      const next = value ?? '';
                      onChange(pipeId, { config: next });
                      try {
                        JSON.parse(next || '{}');
                        setConfigError(null);
                      } catch {
                        setConfigError('Not valid JSON — fix before validating or saving.');
                      }
                    }}
                    options={JSON_EDITOR_OPTIONS}
                  />
                </div>
              </>
            )}
          </div>
        </details>
      )}
      {configError ? (
        <div className="field-error">{configError}</div>
      ) : (
        <div className="hint">
          {entry
            ? `${entry.type} v${entry.version}${
                entry.provider && entry.provider.origin !== 'builtin'
                  ? ` · ${entry.provider.package ?? entry.provider.namespace}`
                  : ''
              }`
            : 'Pipe-specific options, validated by the pipe implementation.'}
        </div>
      )}
    </aside>
  );
}
