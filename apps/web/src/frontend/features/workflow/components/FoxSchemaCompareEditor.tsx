/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `source.foxschema.compare` — compare two saved
 * FoxSchema database connections and emit a drift summary or individual
 * schema change items.
 */
import { ArrowLeftRight } from 'lucide-react';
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
import { Button, Input, Select } from './controls';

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

export function FoxSchemaCompareEditor({ config, onConfigChange }: Props) {
  const [connections, setConnections] = useState<WorkflowConnectionSummary[] | null>(null);
  const [linkingSide, setLinkingSide] = useState<'source' | 'target' | null>(null);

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

  const sourceId = resolveRawId(config.sourceConnectionId);
  const targetId = resolveRawId(config.targetConnectionId);
  const sourceConn = connections?.find((c) => c.id === sourceId);
  const targetConn = connections?.find((c) => c.id === targetId);
  const sourceSchema = typeof config.sourceSchema === 'string' ? config.sourceSchema : '';
  const targetSchema = typeof config.targetSchema === 'string' ? config.targetSchema : '';
  const mode: 'summary' | 'changes' = config.mode === 'changes' ? 'changes' : 'summary';
  const onlyOnDrift = config.onlyOnDrift !== false;
  const includeStatements = config.includeStatements === true;

  const patchConfig = (updates: Record<string, unknown>) => {
    const next = { ...config, ...updates };
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined) delete next[k];
    }
    onConfigChange(next);
  };

  const selectConnection = async (side: 'source' | 'target', id: string) => {
    const key = side === 'source' ? 'sourceConnectionId' : 'targetConnectionId';
    if (!id) {
      patchConfig({ [key]: '' });
      return;
    }
    setLinkingSide(side);
    try {
      await workflowConnections.grant(id);
      invalidateEngineQueries('credentials');
      setConnections(
        (current) =>
          current?.map((candidate) =>
            candidate.id === id ? { ...candidate, granted: true } : candidate,
          ) ?? null,
      );
      patchConfig({ [key]: id });
    } catch (error) {
      toast.error('Could not link the connection', { description: (error as Error).message });
    } finally {
      setLinkingSide(null);
    }
  };

  const formatSummary = (
    side: 'source' | 'target',
    rawId: string,
    conn: WorkflowConnectionSummary | undefined,
  ): string => {
    if (linkingSide === side) return 'Linking…';
    if (connections === null) return 'Loading saved connections…';
    if (conn) {
      return [conn.name, dialectLabel(conn.dialect), conn.database].filter(Boolean).join(' · ');
    }
    if (rawId) return `Saved connection: ${rawId}`;
    return `Select ${side} connection…`;
  };

  const sameConnectionAndSchema =
    sourceId !== '' &&
    sourceId === targetId &&
    (sourceSchema.trim() || sourceConn?.schema || '') ===
      (targetSchema.trim() || targetConn?.schema || '');

  return (
    <div className="sql-pipe-editor">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="foxschema-compare-source-connection" className="m-0">
          Source connection
        </label>
        {(sourceId || targetId) && (
          <Button
            size="sm"
            variant="ghost"
            data-testid="workflow-foxschema-compare-swap"
            title="Swap source and target connections"
            onClick={() =>
              patchConfig({
                sourceConnectionId: targetId,
                targetConnectionId: sourceId,
                sourceSchema: targetSchema || undefined,
                targetSchema: sourceSchema || undefined,
              })
            }
          >
            <ArrowLeftRight size={11} aria-hidden /> Swap
          </Button>
        )}
      </div>
      <FilterPicker
        id="foxschema-compare-source-connection"
        mode="single"
        testId="foxschema-compare-source-connection"
        options={(connections ?? []).map((candidate) => ({
          ...connectionPickerOption(candidate),
          note: candidate.granted ? undefined : 'links it',
          testId: `foxschema-compare-source-connection-option-${candidate.id}`,
        }))}
        selectedId={sourceId || null}
        onSelect={(id) => {
          if (id !== sourceId) void selectConnection('source', id);
        }}
        clearLabel={sourceId ? 'Clear' : undefined}
        disabled={linkingSide !== null || connections === null}
        placeholder="Filter by name, dialect, host…"
        summary={formatSummary('source', sourceId, sourceConn)}
      />
      {sourceConn &&
        !sourceConn.hasPassword &&
        connectionNeedsSecret(sourceConn.dialect, sourceConn.authMethod, sourceConn.username) && (
          <div className="field-error">
            Source connection was saved without its password. Save its password in FoxSchema first.
          </div>
        )}

      <label htmlFor="foxschema-compare-target-connection">Target connection</label>
      <FilterPicker
        id="foxschema-compare-target-connection"
        mode="single"
        testId="foxschema-compare-target-connection"
        options={(connections ?? []).map((candidate) => ({
          ...connectionPickerOption(candidate),
          note: candidate.granted ? undefined : 'links it',
          testId: `foxschema-compare-target-connection-option-${candidate.id}`,
        }))}
        selectedId={targetId || null}
        onSelect={(id) => {
          if (id !== targetId) void selectConnection('target', id);
        }}
        clearLabel={targetId ? 'Clear' : undefined}
        disabled={linkingSide !== null || connections === null}
        placeholder="Filter by name, dialect, host…"
        summary={formatSummary('target', targetId, targetConn)}
      />
      {targetConn &&
        !targetConn.hasPassword &&
        connectionNeedsSecret(targetConn.dialect, targetConn.authMethod, targetConn.username) && (
          <div className="field-error">
            Target connection was saved without its password. Save its password in FoxSchema first.
          </div>
        )}

      {connections !== null && connections.length === 0 && (
        <div className="hint">
          No saved connections found. Add database connections in FoxSchema first, then select them here.
        </div>
      )}

      {sameConnectionAndSchema && (
        <div className="hint">
          Source and target point to the same connection and schema — set different schemas below or pick two
          different connections to detect drift.
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '6px',
          marginTop: '6px',
        }}
      >
        <div>
          <label>Source schema</label>
          <Input
            aria-label="Source schema override"
            data-testid="workflow-foxschema-compare-source-schema"
            placeholder={sourceConn?.schema || 'Default'}
            value={sourceSchema}
            onChange={(ev) => {
              const val = ev.target.value;
              patchConfig({ sourceSchema: val.trim() ? val : undefined });
            }}
          />
        </div>
        <div>
          <label>Target schema</label>
          <Input
            aria-label="Target schema override"
            data-testid="workflow-foxschema-compare-target-schema"
            placeholder={targetConn?.schema || 'Default'}
            value={targetSchema}
            onChange={(ev) => {
              const val = ev.target.value;
              patchConfig({ targetSchema: val.trim() ? val : undefined });
            }}
          />
        </div>
      </div>

      <label>Output mode</label>
      <Select
        aria-label="Schema compare output mode"
        data-testid="workflow-foxschema-compare-mode"
        value={mode}
        onChange={(ev) => patchConfig({ mode: ev.target.value })}
      >
        <option value="summary">Drift summary (1 record with counts)</option>
        <option value="changes">Individual changes (1 record per diff)</option>
      </Select>

      {mode === 'summary' ? (
        <>
          <label className="checkbox-row" style={{ marginTop: '6px' }}>
            <input
              type="checkbox"
              data-testid="workflow-foxschema-compare-only-on-drift"
              checked={onlyOnDrift}
              onChange={(ev) => patchConfig({ onlyOnDrift: ev.target.checked })}
            />
            Only emit when drift is detected
          </label>
          <div className="hint">Quiet mode: emits nothing when schemas match.</div>
        </>
      ) : (
        <div className="hint">
          Emits one record per added, modified, or removed object. Emits nothing when schemas match.
        </div>
      )}

      <label className="checkbox-row" style={{ marginTop: '6px' }}>
        <input
          type="checkbox"
          data-testid="workflow-foxschema-compare-include-statements"
          checked={includeStatements}
          onChange={(ev) => patchConfig({ includeStatements: ev.target.checked })}
        />
        Include generated migration SQL statements
      </label>
      <div className="hint">
        Attaches read-only migration DDL preview to the emitted record(s) — never executes DDL.
      </div>
    </div>
  );
}
