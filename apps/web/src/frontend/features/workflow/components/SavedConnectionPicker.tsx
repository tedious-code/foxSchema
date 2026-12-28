/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A step's saved connection. Picking one lets workflows use it, so it is linked
 * before the step names it.
 */
import { useEffect, useState } from 'react';
import { linkedConnectionId, type WorkflowConnectionSummary } from '@foxschema/shared';
import { FilterPicker, connectionPickerOption } from '@/shared/components/FilterPicker';
import { dialectLabel } from '@/shared/lib/dialectLabel';
import { connectionNeedsSecret } from '@/shared/lib/provider-settings';
import { workflowConnections } from '../api/workflowApi';
import { invalidateEngineQueries } from '../api/engineQueries';
import { toast } from '../lib/notify';

export function resolveRawId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return linkedConnectionId(trimmed) ?? trimmed;
}

export function useSavedConnections() {
  const [connections, setConnections] = useState<WorkflowConnectionSummary[] | null>(null);
  const [linking, setLinking] = useState(false);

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

  /** False when it could not be linked; the person has been told. */
  const link = async (id: string): Promise<boolean> => {
    setLinking(true);
    try {
      await workflowConnections.grant(id);
      invalidateEngineQueries('credentials');
      setConnections((current) => current?.map((c) => (c.id === id ? { ...c, granted: true } : c)) ?? null);
      return true;
    } catch (error) {
      toast.error('Could not link the connection', { description: (error as Error).message });
      return false;
    } finally {
      setLinking(false);
    }
  };

  return { connections, linking, link };
}

export function SavedConnectionPicker({
  label,
  testId,
  connectionId,
  saved,
  onSelect,
}: {
  label: string;
  testId: string;
  connectionId: string;
  saved: ReturnType<typeof useSavedConnections>;
  /** With the raw id, or an empty one when cleared. */
  onSelect: (id: string) => void;
}) {
  const { connections, linking, link } = saved;
  const connection = connections?.find((c) => c.id === connectionId);
  const select = async (id: string) => {
    if (!id || (await link(id))) onSelect(id);
  };
  return (
    <>
      <label htmlFor={testId}>{label}</label>
      <FilterPicker
        id={testId}
        mode="single"
        testId={testId}
        options={(connections ?? []).map((candidate) => ({
          ...connectionPickerOption(candidate),
          note: candidate.granted ? undefined : 'links it',
          testId: `${testId}-option-${candidate.id}`,
        }))}
        selectedId={connectionId || null}
        onSelect={(id) => {
          if (id !== connectionId) void select(id);
        }}
        clearLabel={connectionId ? 'Clear' : undefined}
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
                : connectionId
                  ? `Saved connection: ${connectionId}`
                  : 'Select a saved connection…'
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
      {connections !== null && connections.length === 0 && (
        <div className="hint">
          No saved connections found. Add a database connection in FoxSchema first, then select it here.
        </div>
      )}
    </>
  );
}
