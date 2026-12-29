/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `source.trigger.db-poll` — incremental database
 * watermark poll using a parameterized, read-only SQL query.
 */
import Editor from '@monaco-editor/react';
import { ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  linkedConnectionId,
  type WorkflowConnectionSummary,
} from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { useUiStore } from '@/platform/uiStore';
import { openSqlInEditor } from '@/features/sql-editor';
import { monacoLanguage } from '@/features/sql-editor/monaco';
import { FilterPicker, connectionPickerOption } from '@/shared/components/FilterPicker';
import { dialectLabel } from '@/shared/lib/dialectLabel';
import { connectionNeedsSecret } from '@/shared/lib/provider-settings';
import { formatSql, loadSqlFormatter } from '@/shared/utils/formatSql';
import { workflowConnections } from '../api/workflowApi';
import { invalidateEngineQueries } from '../api/engineQueries';
import { JSON_EDITOR_OPTIONS, useJsonEditorTheme } from '../lib/jsonEditorOptions';
import { toast } from '../lib/notify';
import { Button, Input, Select } from './controls';

export const DEFAULT_DB_POLL_SQL =
  'SELECT id, updated_at, status FROM events WHERE updated_at > :cursor ORDER BY updated_at ASC;';

const DEFAULT_MAX_ROWS = 1_000;
const MIN_MAX_ROWS = 1;
const MAX_MAX_ROWS = 100_000;

const DEFAULT_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 300_000;

const DB_POLL_TEMPLATES = [
  {
    id: 'updated-at',
    label: 'Updated timestamp',
    watermarkColumn: 'updated_at',
    initialCursor: '1970-01-01T00:00:00Z',
    sql: 'SELECT id, updated_at, status\nFROM events\nWHERE updated_at > :cursor\nORDER BY updated_at ASC;',
  },
  {
    id: 'incremental-id',
    label: 'Auto-increment ID',
    watermarkColumn: 'id',
    initialCursor: 0,
    sql: 'SELECT id, payload, created_at\nFROM outbox\nWHERE id > :cursor\nORDER BY id ASC;',
  },
] as const;

function isNumericDraft(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed === '-' || trimmed.endsWith('.');
}

function parseInitialCursor(
  raw: string,
  forceText: boolean,
): string | number | undefined {
  if (raw === '') return undefined;
  if (forceText) return raw;
  const trimmed = raw.trim();
  if (
    trimmed !== '' &&
    !/^0\d+$/.test(trimmed) &&
    !isNumericDraft(trimmed) &&
    Number.isFinite(Number(trimmed))
  ) {
    return Number(trimmed);
  }
  return raw;
}

interface Props {
  config: Record<string, unknown>;
  credentialId: string;
  onConfigChange: (next: Record<string, unknown>) => void;
  onCredentialChange: (credentialId: string) => void;
  sqlEditorContext?: {
    workflowId: string;
    workflowName?: string;
    nodeId: string;
    label: string;
  };
}

export function DbPollEditor({
  config,
  credentialId,
  onConfigChange,
  onCredentialChange,
  sqlEditorContext,
}: Props) {
  const canSqlEditor = useAuthStore((s) => s.can('editor.access'));
  const theme = useJsonEditorTheme();
  const [connections, setConnections] = useState<WorkflowConnectionSummary[] | null>(null);
  const [linking, setLinking] = useState(false);
  const [sqlExpanded, setSqlExpanded] = useState(false);
  const [pendingTemplate, setPendingTemplate] = useState<
    (typeof DB_POLL_TEMPLATES)[number] | null
  >(null);
  const [cursorDraft, setCursorDraft] = useState<string | null>(null);
  const [cursorAsText, setCursorAsText] = useState<boolean>(
    typeof config.initialCursor === 'string' &&
      config.initialCursor.trim() !== '' &&
      Number.isFinite(Number(config.initialCursor)),
  );
  const [maxRowsDraft, setMaxRowsDraft] = useState<string | null>(null);
  const [timeoutDraft, setTimeoutDraft] = useState<string | null>(null);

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

  const configConnectionId =
    typeof config.connectionId === 'string' && config.connectionId.trim()
      ? config.connectionId.trim()
      : '';
  const effectiveCredentialId = configConnectionId || credentialId;
  const linkedId = linkedConnectionId(effectiveCredentialId);
  const connection = connections?.find(
    (candidate) =>
      candidate.id === linkedId ||
      (configConnectionId !== '' && candidate.id === configConnectionId),
  );
  const selectedConnectionId = connection?.id ?? linkedId ?? null;
  const dialect =
    connection?.dialect ?? (typeof config.dialect === 'string' ? config.dialect : 'sqlite');
  const schema = typeof config.schema === 'string' ? config.schema : '';
  const sql = typeof config.sql === 'string' ? config.sql : '';
  const watermarkColumn =
    typeof config.watermarkColumn === 'string' ? config.watermarkColumn : '';
  const maxRows =
    typeof config.maxRows === 'number' && Number.isFinite(config.maxRows)
      ? config.maxRows
      : DEFAULT_MAX_ROWS;
  const timeoutMs =
    typeof config.timeoutMs === 'number' && Number.isFinite(config.timeoutMs)
      ? config.timeoutMs
      : DEFAULT_TIMEOUT_MS;

  const displayInitialCursor =
    cursorDraft !== null
      ? cursorDraft
      : config.initialCursor === undefined
        ? ''
        : String(config.initialCursor);
  const initialCursorKind =
    config.initialCursor === undefined || config.initialCursor === ''
      ? 'none'
      : typeof config.initialCursor === 'number'
        ? 'number'
        : 'text';

  const patchConfig = (updates: Record<string, unknown>) => {
    const next = { ...config, ...updates };
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined) delete next[k];
    }
    onConfigChange(next);
  };

  const clearStaleConfigConnectionId = () => {
    if ('connectionId' in config) {
      const { connectionId: _drop, ...rest } = config;
      onConfigChange(rest);
    }
  };

  const link = async (id: string) => {
    if (!id) {
      onCredentialChange('');
      clearStaleConfigConnectionId();
      return;
    }
    setLinking(true);
    try {
      const { credentialId: linked } = await workflowConnections.grant(id);
      invalidateEngineQueries('credentials');
      setConnections(
        (current) =>
          current?.map((candidate) =>
            candidate.id === id ? { ...candidate, granted: true } : candidate,
          ) ?? null,
      );
      onCredentialChange(linked);
      clearStaleConfigConnectionId();
    } catch (error) {
      toast.error('Could not link the connection', { description: (error as Error).message });
    } finally {
      setLinking(false);
    }
  };

  const applyTemplate = (tpl: (typeof DB_POLL_TEMPLATES)[number]) => {
    setCursorDraft(null);
    setCursorAsText(false);
    patchConfig({
      sql: tpl.sql,
      watermarkColumn: tpl.watermarkColumn,
      initialCursor: tpl.initialCursor,
    });
    setPendingTemplate(null);
  };

  return (
    <div className="sql-pipe-editor">
      <label htmlFor="db-poll-connection">Database</label>
      <FilterPicker
        id="db-poll-connection"
        mode="single"
        testId="db-poll-connection"
        options={(connections ?? []).map((candidate) => ({
          ...connectionPickerOption(candidate),
          note: candidate.granted ? undefined : 'links it',
          testId: `db-poll-connection-option-${candidate.id}`,
        }))}
        selectedId={selectedConnectionId}
        onSelect={(id) => {
          if (id !== selectedConnectionId) void link(id);
        }}
        clearLabel={effectiveCredentialId ? 'None' : undefined}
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
                : effectiveCredentialId
                  ? `Engine credential: ${effectiveCredentialId}`
                  : config.dialect === 'postgres'
                    ? 'PostgreSQL (localhost:5432/foxdb) · or choose a saved connection…'
                    : 'Built-in SQLite (in-memory) · or choose a saved connection…'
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
      {!effectiveCredentialId && (
        <>
          <label>Built-in database dialect</label>
          <Select
            aria-label="Poll fallback dialect"
            data-testid="workflow-db-poll-fallback-dialect"
            value={config.dialect === 'postgres' ? 'postgres' : 'sqlite'}
            onChange={(ev) => patchConfig({ dialect: ev.target.value })}
          >
            <option value="sqlite">Built-in SQLite (in-memory)</option>
            <option value="postgres">Local PostgreSQL (localhost:5432/foxdb)</option>
          </Select>
        </>
      )}

      <label>Schema override (optional)</label>
      <Input
        aria-label="Poll schema override"
        data-testid="workflow-db-poll-schema"
        placeholder={connection?.schema || 'Default schema'}
        value={schema}
        onChange={(ev) => {
          const val = ev.target.value;
          patchConfig({ schema: val.trim() ? val : undefined });
        }}
      />

      <div className="flex items-center justify-between gap-2 mt-2 mb-1">
        <label className="m-0">Poll SQL (read-only)</label>
        <div className="flex items-center gap-2">
          {canSqlEditor && sqlEditorContext && (
            <button
              type="button"
              data-testid="workflow-db-poll-open-in-editor"
              className="linkish inline-flex items-center gap-1"
              title="Open this poll SQL in SQL Editor to test & debug, then apply back"
              onClick={() => {
                void openSqlInEditor(sql, selectedConnectionId, {
                  workflowId: sqlEditorContext.workflowId,
                  workflowName: sqlEditorContext.workflowName,
                  targetKind: 'db-poll',
                  nodeId: sqlEditorContext.nodeId,
                  label: sqlEditorContext.label,
                  connectionId: selectedConnectionId,
                }).then(() => {
                  useUiStore.getState().setActiveView('sqlEditor');
                });
              }}
            >
              <ExternalLink size={12} /> Open in SQL Editor
            </button>
          )}
          <button
            type="button"
            data-testid="workflow-db-poll-sql-format"
            className="linkish"
            disabled={!sql.trim()}
            onClick={() => {
              void loadSqlFormatter().then(() => {
                const next = formatSql(sql, dialect === 'sql' ? 'sqlite' : dialect);
                if (next !== sql) patchConfig({ sql: next });
              });
            }}
          >
            Format SQL
          </button>
          <button
            type="button"
            data-testid="workflow-db-poll-sql-expand"
            className="linkish"
            onClick={() => setSqlExpanded((v) => !v)}
          >
            {sqlExpanded ? 'Compact' : 'Expand'}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
        {DB_POLL_TEMPLATES.map((tpl) => (
          <Button
            key={tpl.id}
            size="sm"
            variant="ghost"
            data-testid={`workflow-db-poll-template-${tpl.id}`}
            onClick={() => {
              if (!sql.trim() || sql.trim() === DEFAULT_DB_POLL_SQL) {
                applyTemplate(tpl);
              } else {
                setPendingTemplate(tpl);
              }
            }}
          >
            + {tpl.label}
          </Button>
        ))}
      </div>
      {pendingTemplate && (
        <div className="inline-confirm-bar" role="alert" data-testid="workflow-db-poll-template-confirm-bar">
          <span>Replace current SQL with &ldquo;{pendingTemplate.label}&rdquo;?</span>
          <div className="inline-confirm-actions">
            <Button
              size="sm"
              variant="primary"
              data-testid="workflow-db-poll-template-confirm"
              onClick={() => applyTemplate(pendingTemplate)}
            >
              Replace
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-testid="workflow-db-poll-template-cancel"
              onClick={() => setPendingTemplate(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      <div className="monaco-frame">
        <Editor
          height={sqlExpanded ? '320px' : '160px'}
          language={monacoLanguage(dialect)}
          theme={theme}
          value={sql}
          onChange={(value: string | undefined) => patchConfig({ sql: value ?? '' })}
          options={{ ...JSON_EDITOR_OPTIONS, lineNumbers: 'on' }}
        />
      </div>
      <div className="hint">
        Single read-only <code>SELECT</code> / <code>WITH</code> query. Reference the last checkpoint via{' '}
        <code>:cursor</code> or <code>{'{{cursor}}'}</code> — bound safely as a SQL parameter.
      </div>

      <label>Watermark column</label>
      <Input
        aria-label="Watermark column"
        data-testid="workflow-db-poll-watermark-column"
        placeholder="e.g. updated_at, id"
        value={watermarkColumn}
        onChange={(ev) => patchConfig({ watermarkColumn: ev.target.value })}
      />
      <div className="hint">
        Column from returned rows whose highest value advances the saved checkpoint.
      </div>

      <div className="flex items-center justify-between gap-2 mt-2">
        <label className="m-0">Initial cursor (first run, optional)</label>
        <span className="condition-type-pill" data-testid="workflow-db-poll-initial-cursor-type">
          {initialCursorKind}
        </span>
      </div>
      <Input
        aria-label="Initial cursor"
        data-testid="workflow-db-poll-initial-cursor"
        placeholder="e.g. 0 or 2026-01-01T00:00:00Z"
        value={displayInitialCursor}
        onChange={(ev) => {
          const raw = ev.target.value;
          setCursorDraft(raw);
          if (!cursorAsText && isNumericDraft(raw)) return;
          patchConfig({ initialCursor: parseInitialCursor(raw, cursorAsText) });
        }}
        onBlur={() => {
          if (cursorDraft === null) return;
          const raw = cursorDraft;
          setCursorDraft(null);
          patchConfig({ initialCursor: parseInitialCursor(raw, cursorAsText) });
        }}
      />
      <label className="checkbox-row">
        <input
          type="checkbox"
          data-testid="workflow-db-poll-initial-cursor-as-text"
          checked={cursorAsText}
          onChange={(ev) => {
            const nextForceText = ev.target.checked;
            setCursorAsText(nextForceText);
            const currentRaw =
              cursorDraft !== null
                ? cursorDraft
                : config.initialCursor === undefined
                  ? ''
                  : String(config.initialCursor);
            if (currentRaw !== '') {
              patchConfig({ initialCursor: parseInitialCursor(currentRaw, nextForceText) });
            }
          }}
        />
        Keep cursor as text (don&apos;t convert numbers)
      </label>

      <details style={{ marginTop: '10px' }}>
        <summary className="linkish" style={{ cursor: 'pointer', userSelect: 'none' }}>
          Limits &amp; timeout
        </summary>
        <div style={{ marginTop: '6px' }}>
          <label>Max rows per poll (1–100,000)</label>
          <Input
            aria-label="Max rows per poll"
            data-testid="workflow-db-poll-max-rows"
            type="number"
            min={MIN_MAX_ROWS}
            max={MAX_MAX_ROWS}
            value={maxRowsDraft !== null ? maxRowsDraft : String(maxRows)}
            onChange={(ev) => {
              const raw = ev.target.value;
              setMaxRowsDraft(raw);
              const n = Number(raw);
              if (raw.trim() !== '' && Number.isFinite(n) && n >= MIN_MAX_ROWS && n <= MAX_MAX_ROWS) {
                patchConfig({ maxRows: Math.floor(n) });
              }
            }}
            onBlur={() => {
              if (maxRowsDraft === null) return;
              const raw = maxRowsDraft.trim();
              setMaxRowsDraft(null);
              const n = Number(raw);
              const clamped =
                raw !== '' && Number.isFinite(n)
                  ? Math.min(MAX_MAX_ROWS, Math.max(MIN_MAX_ROWS, Math.floor(n)))
                  : DEFAULT_MAX_ROWS;
              patchConfig({ maxRows: clamped });
            }}
          />

          <label>Query timeout (ms, 100–300,000)</label>
          <Input
            aria-label="Poll query timeout ms"
            data-testid="workflow-db-poll-timeout-ms"
            type="number"
            min={MIN_TIMEOUT_MS}
            max={MAX_TIMEOUT_MS}
            value={timeoutDraft !== null ? timeoutDraft : String(timeoutMs)}
            onChange={(ev) => {
              const raw = ev.target.value;
              setTimeoutDraft(raw);
              const n = Number(raw);
              if (raw.trim() !== '' && Number.isFinite(n) && n >= MIN_TIMEOUT_MS && n <= MAX_TIMEOUT_MS) {
                patchConfig({ timeoutMs: Math.floor(n) });
              }
            }}
            onBlur={() => {
              if (timeoutDraft === null) return;
              const raw = timeoutDraft.trim();
              setTimeoutDraft(null);
              const n = Number(raw);
              const clamped =
                raw !== '' && Number.isFinite(n)
                  ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(n)))
                  : DEFAULT_TIMEOUT_MS;
              patchConfig({ timeoutMs: clamped });
            }}
          />
        </div>
      </details>
    </div>
  );
}
