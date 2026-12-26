/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * How fragmented the edited table's indexes are, from the dialect's own probe
 * or a SELECT the user supplies when that one fails.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchIndexFragmentation,
  type IndexFragmentationApiRow,
  type IndexFragmentationResponse,
} from '@/shared/api/schemaApi';
import type { TableSchema } from '@/shared/lib/types';
import {
  buildIndexFragmentationCustomTemplate,
  dialectSupportsIndexFragmentation,
} from '@foxschema/ui-shared';
import type { BlueprintMode } from './useColumnDrafts';

interface Options {
  mode: BlueprintMode;
  liveTable: TableSchema | null;
  dialect: string;
  tableName: string;
  connectionId: string;
  connectionSchema: string;
  sessionPasswords: Record<string, string | undefined>;
}

export function useIndexFragmentation({
  mode,
  liveTable,
  dialect,
  tableName,
  connectionId,
  connectionSchema,
  sessionPasswords,
}: Options) {
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error' | 'unsupported'>(
    'idle'
  );
  const [rows, setRows] = useState<Record<string, IndexFragmentationApiRow>>({});
  const [defrag, setDefrag] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [source, setSource] = useState<'default' | 'custom' | null>(null);
  const [probeMode, setProbeMode] = useState<string | null>(null);
  const [showCustom, setShowCustom] = useState(false);
  const [customSql, setCustomSql] = useState('');
  const [customTemplate, setCustomTemplate] = useState('');

  const support = useMemo(() => dialectSupportsIndexFragmentation(dialect), [dialect]);

  const applyResponse = useCallback((data: IndexFragmentationResponse) => {
    const map: Record<string, IndexFragmentationApiRow> = {};
    for (const row of data.rows ?? []) {
      map[row.indexName] = row;
      map[row.indexName.toLowerCase()] = row;
    }
    setRows(map);
    setDefrag(data.defrag ?? {});
    setSource(data.source);
    setProbeMode(data.mode);
    setWarning(data.warning ?? null);
    if (data.customSqlTemplate) setCustomTemplate(data.customSqlTemplate);
    setStatus('ready');
    setError(null);
  }, []);

  // Declared before the probe below, so a reload resets first and probes after.
  useEffect(() => {
    if (mode !== 'create' && !liveTable) return;
    setStatus('idle');
    setRows({});
    setDefrag({});
    setError(null);
    setWarning(null);
    setShowCustom(false);
    setCustomSql('');
  }, [mode, liveTable, dialect]);

  const load = useCallback(
    async (opts?: { customSql?: string; preferCustom?: boolean }) => {
      if (mode !== 'edit' || !tableName) return;
      setStatus('loading');
      setError(null);
      try {
        const data = await fetchIndexFragmentation(
          {
            connectionId,
            password: sessionPasswords[connectionId] || undefined,
            schema: connectionSchema || undefined,
          },
          {
            table: tableName,
            schema: connectionSchema || undefined,
            customSql: opts?.customSql,
            preferCustom: opts?.preferCustom,
          }
        );
        applyResponse(data);
      } catch (err: unknown) {
        const payload =
          err && typeof err === 'object' && 'payload' in err
            ? (err as { payload?: IndexFragmentationResponse }).payload
            : undefined;
        const message = err instanceof Error ? err.message : String(err);
        const template =
          payload?.customSqlTemplate ||
          buildIndexFragmentationCustomTemplate({
            dialect,
            schema: connectionSchema,
            table: tableName,
          });
        setCustomTemplate(template);
        if (!support.query && !opts?.customSql) {
          setStatus('unsupported');
          setError(payload?.support?.hint || support.hint || message);
          setShowCustom(true);
          setCustomSql((prev) => prev || template);
          return;
        }
        setStatus('error');
        setError(message);
        setShowCustom(true);
        setCustomSql((prev) => prev || template);
      }
    },
    [
      mode,
      tableName,
      connectionId,
      sessionPasswords,
      connectionSchema,
      applyResponse,
      dialect,
      support.query,
      support.hint,
    ]
  );

  useEffect(() => {
    if (mode !== 'edit' || !tableName) return;
    if (!(liveTable?.indices?.length)) {
      setStatus('idle');
      return;
    }
    void load();
  }, [mode, tableName, liveTable?.indices?.length, liveTable?.name, load]);

  /** Show or hide the custom SELECT, starting it from the template. */
  const toggleCustom = () => {
    setShowCustom((v) => !v);
    if (!customSql) {
      setCustomSql(
        customTemplate ||
          buildIndexFragmentationCustomTemplate({
            dialect,
            schema: connectionSchema,
            table: tableName,
          })
      );
    }
  };

  return {
    status,
    rows,
    defrag,
    error,
    warning,
    source,
    probeMode,
    showCustom,
    customSql,
    setCustomSql,
    support,
    load,
    toggleCustom,
  };
}

export type IndexFragmentation = ReturnType<typeof useIndexFragmentation>;
