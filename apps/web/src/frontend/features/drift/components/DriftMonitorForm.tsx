/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Create or edit a monitor.
 */
import React, { useEffect, useState } from 'react';
import {
  DRIFT_FREQUENCIES,
  driftFrequencyHasTime,
  type DriftBaselineInput,
  type DriftFrequency,
  type DriftMonitor,
  type DriftMonitorInput,
} from '@foxschema/shared';
import { schemaCompareBlocker } from '@foxschema/ui-shared';
import { listLokeeDatabases, listLokeeVersions, type LokeeDatabase, type LokeeVersion } from '@/features/lokee-weave/ui';
import type { SavedConnectionSummary } from '@/shared/api/authApi';
import { Field, inputCls, Segmented } from '@/shared/components/controls';
import { connectionOptionLabel } from '@/shared/lib/dialectLabel';
import { useEscapeKey } from '@/shared/lib/useEscapeKey';
import { errorText, FREQUENCY_LABEL, WEEKDAYS, when } from '../lib/driftText';

type BaselineChoice = 'keep' | 'now' | 'snapshot' | 'connection';

const databaseLabel = (d: LokeeDatabase): string => [d.host, d.database, d.schema].filter(Boolean).join(' / ') || d.dialect;
const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function DriftMonitorForm({
  monitor,
  connections,
  mailConfigured,
  onSave,
  onClose,
}: {
  /** Absent when creating. */
  monitor?: DriftMonitor;
  connections: SavedConnectionSummary[];
  mailConfigured: boolean;
  onSave: (input: DriftMonitorInput) => Promise<void>;
  onClose: () => void;
}): React.ReactElement {
  const [name, setName] = useState(monitor?.name ?? '');
  const [connectionId, setConnectionId] = useState(monitor?.connectionId ?? '');
  const [schema, setSchema] = useState(monitor?.schema ?? '');
  const [choice, setChoice] = useState<BaselineChoice>(monitor ? 'keep' : 'now');
  const [databases, setDatabases] = useState<LokeeDatabase[]>([]);
  const [databaseId, setDatabaseId] = useState('');
  const [versions, setVersions] = useState<LokeeVersion[]>([]);
  const [versionId, setVersionId] = useState('');
  const [otherId, setOtherId] = useState('');
  const [otherSchema, setOtherSchema] = useState('');
  const [every, setEvery] = useState<DriftFrequency>(monitor?.schedule.every ?? 'daily');
  const [time, setTime] = useState(monitor?.schedule.time ?? '08:00');
  const [weekday, setWeekday] = useState(monitor?.schedule.weekday ?? 1);
  const [recipients, setRecipients] = useState(monitor?.recipients.join(', ') ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeKey(onClose, !saving);

  const connection = connections.find((c) => c.id === connectionId);
  const usable = connections.filter((c) => !schemaCompareBlocker(c.dialect, c.dialect));
  const comparable = usable.filter((c) => !connection || !schemaCompareBlocker(connection.dialect, c.dialect));

  useEffect(() => {
    if (choice !== 'snapshot') return;
    let live = true;
    listLokeeDatabases()
      .then((list) => live && setDatabases(list))
      .catch((e: unknown) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [choice]);

  useEffect(() => {
    setVersions([]);
    setVersionId('');
    if (!databaseId) return;
    let live = true;
    listLokeeVersions(databaseId)
      .then((list) => live && setVersions(list))
      .catch((e: unknown) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [databaseId]);

  // A snapshot of one schema says nothing about another.
  const watchesSomethingElse =
    !!monitor && (monitor.connectionId !== connectionId || (monitor.schema ?? '') !== schema.trim());

  const baseline = (): DriftBaselineInput => {
    if (choice === 'keep' && monitor) return monitor.baseline;
    if (choice === 'snapshot') return { kind: 'snapshot', databaseId, versionId };
    if (choice === 'connection') {
      return { kind: 'connection', connectionId: otherId, ...(otherSchema.trim() ? { schema: otherSchema.trim() } : {}) };
    }
    return { kind: 'now' };
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave({
        name,
        connectionId,
        ...(schema.trim() ? { schema: schema.trim() } : {}),
        baseline: baseline(),
        schedule: {
          every,
          timezone: monitor?.schedule.timezone ?? localZone(),
          ...(driftFrequencyHasTime(every) ? { time } : {}),
          ...(every === 'weekly' ? { weekday } : {}),
        },
        recipients: recipients.split(/[\s,;]+/).filter(Boolean),
        enabled: monitor?.enabled ?? true,
      });
    } catch (err: unknown) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const connectionSelect = (value: string, set: (id: string) => void, list: SavedConnectionSummary[], testId: string, label: string) => (
    <select data-testid={testId} aria-label={label} required value={value} onChange={(e) => set(e.target.value)} className={inputCls}>
      <option value="">Choose a connection</option>
      {list.map((c) => (
        <option key={c.id} value={c.id}>
          {connectionOptionLabel(c)}
        </option>
      ))}
    </select>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <form
        role="dialog"
        aria-label={monitor ? 'Edit monitor' : 'New monitor'}
        data-testid="drift-form"
        onSubmit={(e) => void submit(e)}
        className="flex max-h-[90vh] w-full max-w-lg flex-col gap-3 overflow-auto rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
      >
        <h2 className="text-sm font-bold text-slate-100">{monitor ? 'Edit monitor' : 'New monitor'}</h2>
        <Field label="Name">
          <input data-testid="drift-form-name" aria-label="Name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
        </Field>
        <Field label="Watch this database" hint="A saved connection. If it needs a password, the password must be saved with it.">
          {connectionSelect(connectionId, setConnectionId, usable, 'drift-form-connection', 'Watch this database')}
        </Field>
        {connection?.hasPassword === false && connection.username && (
          <p data-testid="drift-form-no-password" className="text-[11px] text-amber-200">
            No password is saved with this connection, so scheduled checks will probably fail.
          </p>
        )}
        <Field label="Schema">
          <input
            data-testid="drift-form-schema"
            aria-label="Schema"
            value={schema}
            placeholder={connection?.schema || 'The connection’s own schema'}
            onChange={(e) => setSchema(e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Compare it with">
          <Segmented
            testId="drift-form-baseline"
            value={choice}
            onChange={(v) => setChoice(v as BaselineChoice)}
            options={[
              ...(monitor ? [{ value: 'keep', label: 'Current baseline' }] : []),
              { value: 'now', label: 'The schema now' },
              { value: 'snapshot', label: 'A snapshot' },
              { value: 'connection', label: 'Another database' },
            ]}
          />
          {choice === 'keep' && monitor && <p className="mt-1 text-[11px] text-slate-500">{monitor.baselineLabel}</p>}
          {choice === 'keep' && watchesSomethingElse && (
            <p data-testid="drift-form-stale-baseline" className="mt-1 text-[11px] text-amber-200">
              You changed what is watched. Its old baseline probably does not fit any more.
            </p>
          )}
          {choice === 'now' && (
            <p className="mt-1 text-[11px] text-slate-500">Fox takes a snapshot when you save, and compares with it from then on.</p>
          )}
          {choice === 'snapshot' && (
            <div className="mt-2 flex flex-col gap-2">
              <select data-testid="drift-form-snapshot-db" aria-label="Snapshots of" required value={databaseId} onChange={(e) => setDatabaseId(e.target.value)} className={inputCls}>
                <option value="">Snapshots of…</option>
                {databases
                  .filter((d) => !connection || !schemaCompareBlocker(connection.dialect, d.dialect))
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {databaseLabel(d)}
                    </option>
                  ))}
              </select>
              <select data-testid="drift-form-snapshot-version" aria-label="Version" required disabled={!databaseId} value={versionId} onChange={(e) => setVersionId(e.target.value)} className={inputCls}>
                <option value="">Version…</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.number}
                    {v.name ? ` ${v.name}` : ''} · {when(v.createdAt)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {choice === 'connection' && (
            <div className="mt-2 flex flex-col gap-2">
              {connectionSelect(otherId, setOtherId, comparable, 'drift-form-other', 'Compare with this database')}
              <input
                data-testid="drift-form-other-schema"
                aria-label="Schema to compare with"
                value={otherSchema}
                placeholder={connections.find((c) => c.id === otherId)?.schema || 'The connection’s own schema'}
                onChange={(e) => setOtherSchema(e.target.value)}
                className={inputCls}
              />
            </div>
          )}
        </Field>
        <Field label="Check" hint={driftFrequencyHasTime(every) ? `Times are in ${monitor?.schedule.timezone ?? localZone()}.` : undefined}>
          <div className="flex gap-2">
            <select data-testid="drift-form-every" aria-label="How often" value={every} onChange={(e) => setEvery(e.target.value as DriftFrequency)} className={inputCls}>
              {DRIFT_FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_LABEL[f]}
                </option>
              ))}
            </select>
            {every === 'weekly' && (
              <select data-testid="drift-form-weekday" aria-label="Day" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} className={inputCls}>
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            {driftFrequencyHasTime(every) && (
              <input data-testid="drift-form-time" aria-label="Time" type="time" required value={time} onChange={(e) => setTime(e.target.value)} className={inputCls} />
            )}
          </div>
        </Field>
        <Field label="Email" hint="Separate addresses with commas. Leave empty to see alerts in Fox only.">
          <input data-testid="drift-form-recipients" aria-label="Email" value={recipients} onChange={(e) => setRecipients(e.target.value)} className={inputCls} />
        </Field>
        {!mailConfigured && recipients.trim() && (
          <p data-testid="drift-form-no-mail" className="text-[11px] text-amber-200">
            This Fox has no mail server yet, so no email will go out. An admin sets one under App users & roles, Sign-in.
          </p>
        )}
        {error && (
          <p role="alert" data-testid="drift-form-error" className="text-[12px] text-rose-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" data-testid="drift-form-cancel" onClick={onClose} disabled={saving} className="rounded-md px-3 py-1.5 text-[12px] text-slate-400 hover:text-slate-200">
            Cancel
          </button>
          <button type="submit" data-testid="drift-form-save" disabled={saving} className="rounded-md bg-amber-400 px-3 py-1.5 text-[12px] font-bold on-accent-fg disabled:opacity-50">
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
