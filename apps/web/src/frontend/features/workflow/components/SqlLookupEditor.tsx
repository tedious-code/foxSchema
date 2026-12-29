/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `transform.db.lookup` — enriches incoming records with
 * a parameterized, read-only SQL lookup against a saved database connection.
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

const DEFAULT_LOOKUP_SQL =
  'SELECT name, tier FROM customers WHERE id = :customer_id LIMIT 1';

const LOOKUP_TEMPLATES = [
  {
    id: 'single-by-id',
    label: 'Lookup by ID',
    sql: 'SELECT id, name, email, status\nFROM customers\nWHERE id = :customer_id\nLIMIT 1;',
  },
  {
    id: 'multi-recent',
    label: 'Recent rows',
    sql: 'SELECT id, total, created_at\nFROM orders\nWHERE customer_id = :customer_id\nORDER BY created_at DESC\nLIMIT 10;',
  },
] as const;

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

export function SqlLookupEditor({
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
  const [pendingTemplate, setPendingTemplate] = useState<{ label: string; sql: string } | null>(null);
  const [cacheMaxDraft, setCacheMaxDraft] = useState<string | null>(null);
  const [maxMatchesDraft, setMaxMatchesDraft] = useState<string | null>(null);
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
  const dialect = connection?.dialect ?? (typeof config.dialect === 'string' ? config.dialect : 'sqlite');
  const sql = typeof config.sql === 'string' ? config.sql : '';
  const mode = config.mode === 'multi' ? 'multi' : 'single';
  const onMiss =
    config.onMiss === 'drop' || config.onMiss === 'reject' ? config.onMiss : 'pass';
  const targetField = typeof config.targetField === 'string' ? config.targetField : '';
  const cacheEnabled = config.cache !== false;
  const cacheMaxEntries =
    typeof config.cacheMaxEntries === 'number' ? config.cacheMaxEntries : 1000;
  const maxMatches = typeof config.maxMatches === 'number' ? config.maxMatches : 100;
  const timeoutMs = typeof config.timeoutMs === 'number' ? config.timeoutMs : '';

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

  return (
    <div className="sql-pipe-editor">
      <label htmlFor="sql-lookup-connection">Database</label>
      <FilterPicker
        id="sql-lookup-connection"
        mode="single"
        testId="sql-lookup-connection"
        options={(connections ?? []).map((candidate) => ({
          ...connectionPickerOption(candidate),
          note: candidate.granted ? undefined : 'links it',
          testId: `sql-lookup-connection-option-${candidate.id}`,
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
            aria-label="Lookup fallback dialect"
            data-testid="workflow-lookup-fallback-dialect"
            value={config.dialect === 'postgres' ? 'postgres' : 'sqlite'}
            onChange={(ev) => onConfigChange({ ...config, dialect: ev.target.value })}
          >
            <option value="sqlite">Built-in SQLite (in-memory)</option>
            <option value="postgres">Local PostgreSQL (localhost:5432/foxdb)</option>
          </Select>
        </>
      )}

      <div className="flex items-center justify-between gap-2 mt-2 mb-1">
        <label className="m-0">Lookup SQL (read-only)</label>
        <div className="flex items-center gap-2">
          {canSqlEditor && sqlEditorContext && (
            <button
              type="button"
              data-testid="workflow-lookup-open-in-editor"
              className="linkish inline-flex items-center gap-1"
              title="Open this lookup SQL in SQL Editor to test & debug, then apply back"
              onClick={() => {
                void openSqlInEditor(sql, selectedConnectionId, {
                  workflowId: sqlEditorContext.workflowId,
                  workflowName: sqlEditorContext.workflowName,
                  targetKind: 'sql-lookup',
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
            data-testid="workflow-lookup-sql-format"
            className="linkish"
            disabled={!sql.trim()}
            onClick={() => {
              void loadSqlFormatter().then(() => {
                const next = formatSql(sql, dialect === 'sql' ? 'sqlite' : dialect);
                if (next !== sql) onConfigChange({ ...config, sql: next });
              });
            }}
          >
            Format SQL
          </button>
          <button
            type="button"
            data-testid="workflow-lookup-sql-expand"
            className="linkish"
            onClick={() => setSqlExpanded((v) => !v)}
          >
            {sqlExpanded ? 'Compact' : 'Expand'}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
        {LOOKUP_TEMPLATES.map((tpl) => (
          <Button
            key={tpl.id}
            size="sm"
            variant="ghost"
            data-testid={`workflow-lookup-template-${tpl.id}`}
            onClick={() => {
              if (!sql.trim() || sql.trim() === DEFAULT_LOOKUP_SQL) {
                onConfigChange({ ...config, sql: tpl.sql });
                setPendingTemplate(null);
              } else {
                setPendingTemplate({ label: tpl.label, sql: tpl.sql });
              }
            }}
          >
            + {tpl.label}
          </Button>
        ))}
      </div>
      {pendingTemplate && (
        <div className="inline-confirm-bar" role="alert" data-testid="workflow-lookup-template-confirm-bar">
          <span>Replace current SQL with &ldquo;{pendingTemplate.label}&rdquo;?</span>
          <div className="inline-confirm-actions">
            <Button
              size="sm"
              variant="primary"
              data-testid="workflow-lookup-template-confirm"
              onClick={() => {
                onConfigChange({ ...config, sql: pendingTemplate.sql });
                setPendingTemplate(null);
              }}
            >
              Replace
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-testid="workflow-lookup-template-cancel"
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
          onChange={(value: string | undefined) => onConfigChange({ ...config, sql: value ?? '' })}
          options={{ ...JSON_EDITOR_OPTIONS, lineNumbers: 'on' }}
        />
      </div>
      <div className="hint">
        Read-only <code>SELECT</code> / <code>WITH</code> only. Reference record fields via <code>:field</code> or{' '}
        <code>{'{{record.field}}'}</code> — values are always bound as safe SQL parameters.
      </div>

      <label>Match mode</label>
      <Select
        aria-label="Lookup match mode"
        data-testid="workflow-lookup-mode"
        value={mode}
        onChange={(ev) => onConfigChange({ ...config, mode: ev.target.value })}
      >
        <option value="single">Single row (first match)</option>
        <option value="multi">Multiple rows (array)</option>
      </Select>

      <label>Target field</label>
      <Input
        aria-label="Lookup target field"
        data-testid="workflow-lookup-target-field"
        placeholder={mode === 'multi' ? 'matches' : 'Leave blank to merge columns onto record'}
        value={targetField}
        onChange={(ev) => {
          const val = ev.target.value;
          if (!val) {
            const { targetField: _drop, ...rest } = config;
            onConfigChange(rest);
          } else {
            onConfigChange({ ...config, targetField: val });
          }
        }}
      />

      <label>When no row matches</label>
      <Select
        aria-label="When no row matches"
        data-testid="workflow-lookup-on-miss"
        value={onMiss}
        onChange={(ev) => onConfigChange({ ...config, onMiss: ev.target.value })}
      >
        <option value="pass">Pass record through unchanged</option>
        <option value="drop">Drop record</option>
        <option value="reject">Send to rejects port</option>
      </Select>

      <details style={{ marginTop: '10px' }}>
        <summary className="linkish" style={{ cursor: 'pointer', userSelect: 'none' }}>
          Caching &amp; limits
        </summary>
        <div style={{ marginTop: '6px' }}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              data-testid="workflow-lookup-cache"
              checked={cacheEnabled}
              onChange={(ev) => onConfigChange({ ...config, cache: ev.target.checked })}
            />
            Cache repeated lookups within this run
          </label>
          {cacheEnabled && (
            <>
              <label>Max cached entries (1–50,000)</label>
              <Input
                aria-label="Max cached entries"
                data-testid="workflow-lookup-cache-max"
                type="number"
                min={1}
                max={50000}
                value={cacheMaxDraft !== null ? cacheMaxDraft : String(cacheMaxEntries)}
                onChange={(ev) => {
                  const raw = ev.target.value;
                  setCacheMaxDraft(raw);
                  const n = Number(raw);
                  if (raw.trim() !== '' && Number.isFinite(n) && n >= 1 && n <= 50_000) {
                    onConfigChange({ ...config, cacheMaxEntries: Math.floor(n) });
                  }
                }}
                onBlur={() => {
                  if (cacheMaxDraft === null) return;
                  const raw = cacheMaxDraft.trim();
                  setCacheMaxDraft(null);
                  const n = Number(raw);
                  const clamped =
                    raw !== '' && Number.isFinite(n)
                      ? Math.min(50_000, Math.max(1, Math.floor(n)))
                      : 1000;
                  onConfigChange({ ...config, cacheMaxEntries: clamped });
                }}
              />
            </>
          )}
          {mode === 'multi' && (
            <>
              <label>Max matched rows per record (1–10,000)</label>
              <Input
                aria-label="Max matched rows"
                data-testid="workflow-lookup-max-matches"
                type="number"
                min={1}
                max={10000}
                value={maxMatchesDraft !== null ? maxMatchesDraft : String(maxMatches)}
                onChange={(ev) => {
                  const raw = ev.target.value;
                  setMaxMatchesDraft(raw);
                  const n = Number(raw);
                  if (raw.trim() !== '' && Number.isFinite(n) && n >= 1 && n <= 10_000) {
                    onConfigChange({ ...config, maxMatches: Math.floor(n) });
                  }
                }}
                onBlur={() => {
                  if (maxMatchesDraft === null) return;
                  const raw = maxMatchesDraft.trim();
                  setMaxMatchesDraft(null);
                  const n = Number(raw);
                  const clamped =
                    raw !== '' && Number.isFinite(n)
                      ? Math.min(10_000, Math.max(1, Math.floor(n)))
                      : 100;
                  onConfigChange({ ...config, maxMatches: clamped });
                }}
              />
            </>
          )}
          <label>Per-query timeout (ms, 100–300,000, optional)</label>
          <Input
            aria-label="Lookup timeout ms"
            data-testid="workflow-lookup-timeout-ms"
            type="number"
            min={100}
            max={300000}
            placeholder="Default"
            value={timeoutDraft !== null ? timeoutDraft : String(timeoutMs)}
            onChange={(ev) => {
              const raw = ev.target.value;
              setTimeoutDraft(raw);
              if (raw.trim() === '') {
                const { timeoutMs: _drop, ...rest } = config;
                onConfigChange(rest);
                return;
              }
              const n = Number(raw);
              if (Number.isFinite(n) && n >= 100 && n <= 300_000) {
                onConfigChange({ ...config, timeoutMs: Math.floor(n) });
              }
            }}
            onBlur={() => {
              if (timeoutDraft === null) return;
              const raw = timeoutDraft.trim();
              setTimeoutDraft(null);
              if (!raw) {
                const { timeoutMs: _drop, ...rest } = config;
                onConfigChange(rest);
                return;
              }
              const n = Number(raw);
              if (Number.isFinite(n)) {
                onConfigChange({
                  ...config,
                  timeoutMs: Math.min(300_000, Math.max(100, Math.floor(n))),
                });
              }
            }}
          />
        </div>
      </details>
    </div>
  );
}
