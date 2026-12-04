/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../lib/catalog';
import { Input, Select } from './controls';
import { Inspector } from './Inspector';
import type { PipeData } from './PipeNode';
import { PIPE_NAME_MAX_LENGTH } from '@foxschema/shared';

vi.mock('@monaco-editor/react', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Monaco" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('../lib/jsonEditorOptions', () => ({ JSON_EDITOR_OPTIONS: {}, useJsonEditorTheme: () => 'vs' }));
vi.mock('./SqlPipeEditor', () => ({ SqlPipeEditor: () => <div data-testid="sql-editor" /> }));
vi.mock('./SqlLookupEditor', () => ({ SqlLookupEditor: () => <div data-testid="sql-lookup-editor" /> }));
vi.mock('./DbPollEditor', () => ({ DbPollEditor: () => <div data-testid="db-poll-editor" /> }));
vi.mock('./FoxSchemaCompareEditor', () => ({ FoxSchemaCompareEditor: () => <div data-testid="foxschema-compare-editor" /> }));
vi.mock('./FoxSchemaSnapshotEditor', () => ({ FoxSchemaSnapshotEditor: () => <div data-testid="foxschema-snapshot-editor" /> }));
vi.mock('./CronSqlEditor', () => ({ CronSqlEditor: () => <div data-testid="cron-sql-editor" /> }));
vi.mock('./HttpRequestEditor', () => ({
  EMPTY_HTTP_REQUEST: { method: 'GET', url: '', query: [], headers: [], body: { mode: 'none' }, auth: { type: 'none' } },
  HttpRequestEditor: () => <div data-testid="http-editor" />,
  toHttpRequestValue: (v: unknown) => v,
}));
vi.mock('./MultiHttpEditor', () => ({ MultiHttpEditor: () => <div data-testid="multi-http-editor" /> }));
vi.mock('./DelimitedSourceEditor', () => ({ DelimitedSourceEditor: () => <div data-testid="delimited-editor" /> }));

const CATALOG: CatalogEntry[] = [
  {
    type: 'transform.verify',
    role: 'transform',
    label: 'Verify',
    category: 'Transform',
    version: '0.1.0',
    configSchema: { type: 'object', properties: {} },
    inputs: [{ name: 'in', type: 'records' }],
    outputs: [{ name: 'out', type: 'records' }, { name: 'rejects', type: 'records' }],
  },
  {
    type: 'sink.file.delimited',
    role: 'sink',
    label: 'CSV / Delimited file',
    category: 'Output/File',
    version: '0.1.0',
    configSchema: { type: 'object', properties: {} },
    inputs: [{ name: 'in', type: 'records' }],
    outputs: [],
  },
  {
    type: 'transform.condition',
    role: 'transform',
    label: 'Condition',
    category: 'Transform',
    version: '0.1.0',
    configSchema: { type: 'object', properties: {} },
    inputs: [{ name: 'in', type: 'records' }],
    outputs: [{ name: 'true', type: 'records' }, { name: 'false', type: 'records' }],
  },
  {
    type: 'transform.map',
    role: 'transform',
    label: 'Map',
    category: 'Transform',
    version: '0.1.0',
    configSchema: { type: 'object', properties: {} },
    inputs: [{ name: 'in', type: 'records' }],
    outputs: [{ name: 'out', type: 'records' }],
  },
];

function makeData(type: string, config: Record<string, unknown>): PipeData {
  return {
    pipelineId: 'main',
    pipeId: 'node_1',
    role: type.startsWith('sink.') ? 'sink' : 'transform',
    type,
    config: JSON.stringify(config, null, 2),
    concurrency: 1,
    retryAttempts: 0,
    credentialId: '',
    inputs: [{ name: 'in', type: 'records' }],
    outputs: [{ name: 'out', type: 'records' }],
  };
}

function renderInspector(data: PipeData, onChange = vi.fn()) {
  return {
    onChange,
    ...render(
      <Inspector
        pipeId={data.pipeId}
        data={data}
        credentials={[]}
        categories={[]}
        catalog={CATALOG}
        triggers={[{ id: 'manual', kind: 'manual', enabled: true }]}
        workflowId="wf-1"
        workflows={[]}
        onChange={onChange}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    ),
  };
}

describe('Inspector pipe editors', () => {
  it('renders Verify rule builder and adds a rule', () => {
    const onChange = vi.fn();
    renderInspector(
      makeData('transform.verify', {
        rules: [{ field: 'population', op: 'gte', value: 10000, message: 'Too small' }],
        onInvalid: 'reject',
        minScore: 1,
        outputField: 'verification',
      }),
      onChange,
    );

    expect((screen.getByLabelText('Verify rule 1 field') as HTMLInputElement).value).toBe('population');
    expect((screen.getByLabelText('Verify rule 1 operator') as HTMLSelectElement).value).toBe('gte');
    expect((screen.getByLabelText('Verify rule 1 value') as HTMLInputElement).value).toBe('10000');
    expect((screen.getByLabelText('Verify rule 1 message') as HTMLInputElement).value).toBe('Too small');

    fireEvent.click(screen.getByText('+ Add verification rule'));
    const nextConfig = JSON.parse(onChange.mock.calls[0]![1].config);
    expect(nextConfig.rules).toHaveLength(2);
    expect(nextConfig.rules[1]).toEqual({ field: 'id', op: 'exists' });
  });

  it('renders Delimited file sink editor and parses comma-separated columns', () => {
    const onChange = vi.fn();
    renderInspector(
      makeData('sink.file.delimited', {
        path: 'out.csv',
        columns: ['city', 'country'],
        mode: 'overwrite',
        delimiter: ',',
      }),
      onChange,
    );

    expect((screen.getByLabelText('Output file path') as HTMLInputElement).value).toBe('out.csv');
    expect((screen.getByLabelText('Output columns') as HTMLInputElement).value).toBe('city, country');

    fireEvent.change(screen.getByLabelText('Output columns'), { target: { value: 'city, country, temp_c' } });
    const nextConfig = JSON.parse(onChange.mock.calls[0]![1].config);
    expect(nextConfig.columns).toEqual(['city', 'country', 'temp_c']);
  });

  it('normalizes legacy `op` alias on Condition pipe and replaces `op` on change', () => {
    const onChange = vi.fn();
    renderInspector(
      makeData('transform.condition', { field: 'amount', op: 'gt', value: 0 }),
      onChange,
    );

    const select = screen.getByLabelText('Condition operator') as HTMLSelectElement;
    expect(select.value).toBe('greaterThan');

    fireEvent.change(select, { target: { value: 'lessThanOrEqual' } });
    const nextConfig = JSON.parse(onChange.mock.calls[0]![1].config);
    expect(nextConfig).toEqual({ field: 'amount', value: 0, operator: 'lessThanOrEqual' });
  });

  it('defaults Map pipe Keep original fields checkbox to true', () => {
    renderInspector(
      makeData('transform.map', { mappings: { email: 'user.email' } }),
    );
    const checkbox = screen.getByLabelText('Keep original fields on each record') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
  });

  it('commits Pipe name changes immediately on input and trims trailing whitespace on blur', () => {
    const onChange = vi.fn();
    const data = makeData('transform.map', { mappings: {} });
    data.name = 'Initial Pipe Name';
    renderInspector(data, onChange);

    const idButton = screen.getByTestId('workflow-inspector-pipe-id');
    expect(idButton.textContent).toContain('node_1');

    const nameInput = screen.getByLabelText('Pipe name') as HTMLInputElement;
    expect(nameInput.value).toBe('Initial Pipe Name');

    fireEvent.change(nameInput, { target: { value: '  Renamed Pipe  ' } });
    expect(onChange).toHaveBeenCalledWith('node_1', { name: '  Renamed Pipe  ' });

    fireEvent.blur(nameInput);
    expect(onChange).toHaveBeenCalledWith('node_1', { name: 'Renamed Pipe' });
  });

  it('omits w-full when workflow Select or Input provides an explicit width utility', () => {
    render(
      <div>
        <Select aria-label="Toolbar select" className="w-auto stage-select">
          <option value="main">Main</option>
        </Select>
        <Input aria-label="Toolbar input" className="w-[220px] workflow-name-input" defaultValue="wf" />
        <Select aria-label="Default select">
          <option value="1">One</option>
        </Select>
      </div>,
    );
    expect(screen.getByLabelText('Toolbar select').className).not.toMatch(/\bw-full\b/);
    expect(screen.getByLabelText('Toolbar select').className).toMatch(/\bw-auto\b/);
    expect(screen.getByLabelText('Toolbar input').className).not.toMatch(/\bw-full\b/);
    expect(screen.getByLabelText('Default select').className).toMatch(/\bw-full\b/);
  });

  it('stops the pipe name at the length the engine accepts', () => {
    renderInspector(makeData('transform.map', { mappings: {} }));

    const nameInput = screen.getByLabelText('Pipe name') as HTMLInputElement;
    expect(nameInput.maxLength).toBe(PIPE_NAME_MAX_LENGTH);
  });

  it('inserts starter transform.script snippets and formats raw JSON config', () => {
    const scriptCatalog: CatalogEntry = {
      type: 'transform.script',
      role: 'transform',
      label: 'Script',
      category: 'Transform',
      version: '0.1.0',
      configSchema: { type: 'object', properties: { script: { type: 'string' } } },
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
    };
    const onChange = vi.fn();
    render(
      <Inspector
        pipeId="script_1"
        data={makeData('transform.script', { script: 'return records;' })}
        credentials={[]}
        categories={[]}
        catalog={[...CATALOG, scriptCatalog]}
        triggers={[{ id: 'manual', kind: 'manual', enabled: true }]}
        workflowId="wf-1"
        workflows={[]}
        onChange={onChange}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('workflow-script-snippet-dedupe'));
    expect(JSON.parse(onChange.mock.calls[0]![1].config).script).toContain('seen.has(key)');

    fireEvent.click(screen.getByTestId('workflow-inspector-show-raw'));
    fireEvent.click(screen.getByTestId('workflow-inspector-format-raw'));
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('renders visual editors for transform.dedupe, transform.aggregate, and transform.redact pipes', () => {
    const newCatalog: CatalogEntry[] = [
      ...CATALOG,
      {
        type: 'transform.dedupe',
        role: 'transform',
        label: 'Deduplicate',
        category: 'Transform',
        version: '0.1.0',
        configSchema: { type: 'object', properties: { keys: { type: 'array' }, keep: { type: 'string' } } },
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [{ name: 'out', type: 'records' }, { name: 'rejects', type: 'records' }],
      },
      {
        type: 'transform.aggregate',
        role: 'transform',
        label: 'Aggregate',
        category: 'Transform',
        version: '0.1.0',
        configSchema: { type: 'object', properties: { groupBy: { type: 'array' }, metrics: { type: 'array' } } },
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [{ name: 'out', type: 'records' }],
      },
      {
        type: 'transform.redact',
        role: 'transform',
        label: 'Redact PII',
        category: 'Transform',
        version: '0.1.0',
        configSchema: { type: 'object', properties: { fields: { type: 'array' }, strategy: { type: 'string' } } },
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [{ name: 'out', type: 'records' }],
      },
    ];

    const onDedupeChange = vi.fn();
    const { unmount: u1 } = render(
      <Inspector
        pipeId="d1"
        data={makeData('transform.dedupe', { keys: ['id'], keep: 'last' })}
        credentials={[]}
        categories={[]}
        catalog={newCatalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={onDedupeChange}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId('workflow-dedupe-keys'), { target: { value: 'tenant_id, user_id' } });
    expect(JSON.parse(onDedupeChange.mock.calls[0]![1].config).keys).toEqual(['tenant_id', 'user_id']);
    u1();

    const onAggChange = vi.fn();
    const { unmount: u2 } = render(
      <Inspector
        pipeId="a1"
        data={makeData('transform.aggregate', { groupBy: ['region'], metrics: [{ fn: 'count', as: 'rows' }] })}
        credentials={[]}
        categories={[]}
        catalog={newCatalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={onAggChange}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('workflow-aggregate-add-metric'));
    expect(JSON.parse(onAggChange.mock.calls[0]![1].config).metrics).toHaveLength(2);
    u2();

    const onRedactChange = vi.fn();
    render(
      <Inspector
        pipeId="r1"
        data={makeData('transform.redact', { fields: ['email'], strategy: 'mask' })}
        credentials={[]}
        categories={[]}
        catalog={newCatalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={onRedactChange}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId('workflow-redact-strategy'), { target: { value: 'hash' } });
    expect(JSON.parse(onRedactChange.mock.calls[0]![1].config).strategy).toBe('hash');
  });

  it('preserves both rows and warns when transform.map keys collide mid-typing', () => {
    const onChange = vi.fn();
    renderInspector(
      makeData('transform.map', { mappings: { email: 'user.email', name: 'user.name' } }),
      onChange,
    );

    const row1Target = screen.getByTestId('workflow-map-target-1') as HTMLInputElement;
    expect(row1Target.value).toBe('name');

    // Rename second row to collide with first row ("email").
    fireEvent.change(row1Target, { target: { value: 'email' } });

    // Both rows must remain mounted (no silent deletion) and a warning appears.
    expect(screen.getByTestId('workflow-map-row-0')).toBeTruthy();
    expect(screen.getByTestId('workflow-map-row-1')).toBeTruthy();
    expect(screen.getByTestId('workflow-map-duplicate-warning')).toBeTruthy();
  });

  it('supports Compare as text and preserves leading-zero codes on Condition value', () => {
    const onChange = vi.fn();
    renderInspector(
      makeData('transform.condition', { field: 'zip', operator: 'equals', value: '00123' }),
      onChange,
    );

    const valueInput = screen.getByTestId('workflow-condition-value') as HTMLInputElement;
    fireEvent.change(valueInput, { target: { value: '00987' } });
    expect(JSON.parse(onChange.mock.calls[0]![1].config).value).toBe('00987');

    // Toggle "Compare as text" off -> "42" coerces to number; toggle on -> stays string.
    const asText = screen.getByTestId('workflow-condition-as-text') as HTMLInputElement;
    if (asText.checked) fireEvent.click(asText);
    fireEvent.change(valueInput, { target: { value: '42' } });
    expect(JSON.parse(onChange.mock.calls.at(-1)![1].config).value).toBe(42);

    fireEvent.click(asText);
    expect(JSON.parse(onChange.mock.calls.at(-1)![1].config).value).toBe('42');
  });

  it('asks for confirmation before overwriting custom transform.script code with a starter template', () => {
    const scriptCatalog: CatalogEntry = {
      type: 'transform.script',
      role: 'transform',
      label: 'Script',
      category: 'Transform',
      version: '0.1.0',
      configSchema: { type: 'object', properties: { script: { type: 'string' } } },
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
    };
    const onChange = vi.fn();
    render(
      <Inspector
        pipeId="script_custom"
        data={makeData('transform.script', { script: 'return records.slice(0, 5);' })}
        credentials={[]}
        categories={[]}
        catalog={[...CATALOG, scriptCatalog]}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={onChange}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('workflow-script-snippet-filter'));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('workflow-script-snippet-confirm-bar')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-script-snippet-cancel'));
    expect(screen.queryByTestId('workflow-script-snippet-confirm-bar')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('workflow-script-snippet-filter'));
    fireEvent.click(screen.getByTestId('workflow-script-snippet-confirm'));
    expect(JSON.parse(onChange.mock.calls[0]![1].config).script).toContain('records.filter');
  });

  it('exposes ARIA tablist, error indicator badge, duplicate/delete actions, and debug run CTA', () => {
    const onDuplicatePipe = vi.fn();
    const onDeletePipe = vi.fn();
    const onRunTest = vi.fn();
    const data = makeData('transform.map', { mappings: {} });
    data.retryAttempts = 5;

    render(
      <Inspector
        pipeId={data.pipeId}
        data={data}
        credentials={[]}
        categories={[]}
        catalog={CATALOG}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
        onDuplicatePipe={onDuplicatePipe}
        onDeletePipe={onDeletePipe}
        onRunTest={onRunTest}
      />,
    );

    expect(screen.getByRole('tablist', { name: 'Pipe inspector sections' })).toBeTruthy();
    expect(screen.getByTestId('workflow-inspector-tab-settings').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('workflow-inspector-error-indicator')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-inspector-duplicate-pipe'));
    expect(onDuplicatePipe).toHaveBeenCalledWith('node_1');

    fireEvent.click(screen.getByTestId('workflow-inspector-delete-pipe'));
    expect(onDeletePipe).toHaveBeenCalledWith('node_1');

    // Empty debug tab offers a direct Run Test run CTA.
    fireEvent.click(screen.getByTestId('workflow-inspector-tab-output'));
    fireEvent.click(screen.getByTestId('workflow-inspector-debug-run'));
    expect(onRunTest).toHaveBeenCalledTimes(1);
  });

  it('shows Credential picker immediately for sink.notify.chat', () => {
    const chatCatalog: CatalogEntry = {
      type: 'sink.notify.chat',
      role: 'sink',
      label: 'Send chat alert',
      category: 'Output/Notification',
      version: '0.1.0',
      configSchema: { type: 'object', properties: {} },
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
    };
    render(
      <Inspector
        pipeId="chat_1"
        data={makeData('sink.notify.chat', { provider: 'slack', webhookUrl: '{{secrets.SLACK_WEBHOOK}}' })}
        credentials={[]}
        categories={[]}
        catalog={[...CATALOG, chatCatalog]}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Credential')).toBeTruthy();
  });

  it('preserves trailing comma in transform.verify oneOf and intermediate numeric drafts', () => {
    const onChange = vi.fn();
    renderInspector(
      makeData('transform.verify', {
        rules: [
          { field: 'status', op: 'oneOf', value: ['paid'] },
          { field: 'amount', op: 'gte', value: 10 },
        ],
      }),
      onChange,
    );

    const oneOfInput = screen.getByTestId('workflow-verify-rule-value-0') as HTMLInputElement;
    fireEvent.change(oneOfInput, { target: { value: 'paid, ' } });
    expect(oneOfInput.value).toBe('paid, ');

    const numInput = screen.getByTestId('workflow-verify-rule-value-1') as HTMLInputElement;
    onChange.mockClear();
    fireEvent.change(numInput, { target: { value: '-' } });
    expect(numInput.value).toBe('-');
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(numInput, { target: { value: '-12.5' } });
    expect(JSON.parse(onChange.mock.calls[0]![1].config).rules[1].value).toBe(-12.5);
  });

  it('wires dedicated editors for sink.file.json, logic.switch, and transform.sort without duplicate generic fields', () => {
    const batch2Catalog: CatalogEntry[] = [
      ...CATALOG,
      {
        type: 'sink.file.json',
        role: 'sink',
        label: 'Write JSON file',
        category: 'Output/File',
        version: '0.1.0',
        configSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            format: { type: 'string' },
            mode: { type: 'string' },
            pretty: { type: 'boolean' },
            fields: { type: 'array' },
            maxBytes: { type: 'integer' },
          },
        },
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [{ name: 'out', type: 'records' }],
      },
      {
        type: 'logic.switch',
        role: 'transform',
        label: 'Switch router',
        category: 'Logic',
        version: '0.1.0',
        configSchema: {
          type: 'object',
          properties: {
            cases: { type: 'array' },
            firstMatchOnly: { type: 'boolean' },
          },
        },
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [
          { name: 'case1', type: 'records' },
          { name: 'case2', type: 'records' },
          { name: 'case3', type: 'records' },
          { name: 'case4', type: 'records' },
          { name: 'default', type: 'records' },
        ],
      },
      {
        type: 'transform.sort',
        role: 'transform',
        label: 'Sort & Top-N',
        category: 'Transform',
        version: '0.1.0',
        configSchema: {
          type: 'object',
          properties: {
            keys: { type: 'array' },
            limit: { type: 'integer' },
            offset: { type: 'integer' },
            maxRecords: { type: 'integer' },
            caseInsensitive: { type: 'boolean' },
          },
        },
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [{ name: 'out', type: 'records' }],
      },
    ];

    const { rerender } = render(
      <Inspector
        pipeId="json_1"
        data={makeData('sink.file.json', { path: 'out.ndjson', format: 'ndjson', mode: 'overwrite' })}
        credentials={[]}
        categories={[]}
        catalog={batch2Catalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workflow-json-sink-path')).toBeTruthy();
    expect(screen.queryByTestId('workflow-config-field-path')).toBeNull();
    expect(screen.queryByTestId('workflow-config-field-maxBytes')).toBeNull();

    rerender(
      <Inspector
        pipeId="switch_1"
        data={makeData('logic.switch', {
          cases: [{ port: 'case1', field: 'status', op: 'equals', value: 'paid' }],
          firstMatchOnly: true,
        })}
        credentials={[]}
        categories={[]}
        catalog={batch2Catalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workflow-switch-add-case')).toBeTruthy();
    expect(screen.queryByTestId('workflow-config-field-cases')).toBeNull();
    expect(screen.queryByTestId('workflow-config-field-firstMatchOnly')).toBeNull();

    rerender(
      <Inspector
        pipeId="sort_1"
        data={makeData('transform.sort', {
          keys: [{ field: 'amount', direction: 'desc', nulls: 'last' }],
          limit: 10,
        })}
        credentials={[]}
        categories={[]}
        catalog={batch2Catalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workflow-sort-add-key')).toBeTruthy();
    expect(screen.queryByTestId('workflow-config-field-keys')).toBeNull();
    expect(screen.queryByTestId('workflow-config-field-limit')).toBeNull();
  });

  it('mounts dedicated Batch 3 FoxSchema-native editors and hides generic schema fields', () => {
    const batch3Catalog: CatalogEntry[] = [
      {
        type: 'source.trigger.db-poll',
        role: 'source',
        label: 'DB watermark poll',
        category: 'Source/Database',
        version: '0.1.0',
        configSchema: {
          type: 'object',
          properties: {
            connectionId: { type: 'string' },
            sql: { type: 'string' },
            watermarkColumn: { type: 'string' },
            maxRows: { type: 'integer' },
          },
        },
        inputs: [],
        outputs: [{ name: 'out', type: 'records' }],
      },
      {
        type: 'source.foxschema.compare',
        role: 'source',
        label: 'Schema compare',
        category: 'Source/FoxSchema',
        version: '0.1.0',
        configSchema: {
          type: 'object',
          properties: {
            sourceConnectionId: { type: 'string' },
            targetConnectionId: { type: 'string' },
            mode: { type: 'string', enum: ['summary', 'changes'] },
            onlyOnDrift: { type: 'boolean' },
          },
        },
        inputs: [],
        outputs: [{ name: 'out', type: 'records' }],
      },
      {
        type: 'sink.foxschema.snapshot',
        role: 'sink',
        label: 'Capture snapshot',
        category: 'Output/FoxSchema',
        version: '0.1.0',
        configSchema: {
          type: 'object',
          properties: {
            connectionId: { type: 'string' },
            label: { type: 'string' },
            note: { type: 'string' },
            onlyWhenInputNonEmpty: { type: 'boolean' },
          },
        },
        inputs: [{ name: 'in', type: 'records' }],
        outputs: [{ name: 'out', type: 'records' }],
      },
    ];

    const { rerender } = render(
      <Inspector
        pipeId="poll_1"
        data={makeData('source.trigger.db-poll', {
          sql: 'SELECT id FROM events WHERE id > :cursor',
          watermarkColumn: 'id',
        })}
        credentials={[]}
        categories={[]}
        catalog={batch3Catalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    expect(screen.getByTestId('db-poll-editor')).toBeTruthy();
    expect(screen.queryByTestId('workflow-inspector-field-watermarkColumn')).toBeNull();
    expect(screen.queryByTestId('workflow-inspector-field-maxRows')).toBeNull();

    rerender(
      <Inspector
        pipeId="compare_1"
        data={makeData('source.foxschema.compare', {
          sourceConnectionId: 'conn-1',
          targetConnectionId: 'conn-2',
        })}
        credentials={[]}
        categories={[]}
        catalog={batch3Catalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    expect(screen.getByTestId('foxschema-compare-editor')).toBeTruthy();
    expect(screen.queryByTestId('workflow-inspector-field-sourceConnectionId')).toBeNull();
    expect(screen.queryByTestId('workflow-inspector-field-onlyOnDrift')).toBeNull();

    rerender(
      <Inspector
        pipeId="snap_1"
        data={makeData('sink.foxschema.snapshot', {
          connectionId: 'conn-1',
          onlyWhenInputNonEmpty: true,
        })}
        credentials={[]}
        categories={[]}
        catalog={batch3Catalog}
        triggers={[]}
        workflowId="wf-1"
        workflows={[]}
        onChange={vi.fn()}
        onTriggersChange={vi.fn()}
        onEditTrigger={vi.fn()}
      />,
    );
    expect(screen.getByTestId('foxschema-snapshot-editor')).toBeTruthy();
    expect(screen.queryByTestId('workflow-inspector-field-connectionId')).toBeNull();
    expect(screen.queryByTestId('workflow-inspector-field-onlyWhenInputNonEmpty')).toBeNull();
  });
});
