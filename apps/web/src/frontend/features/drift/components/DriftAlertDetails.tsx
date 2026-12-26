/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One alert: what changed, and the diff as it was when Fox looked.
 *
 * The same renderers Compare uses. Here the source is the live schema and the
 * target is the baseline.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import type { DriftAlertDetail } from '@foxschema/shared';
import { GithubScriptDiff } from '@/features/lokee-weave/ui';
import {
  DdlDiffLines,
  DetailTabs,
  SchemaBlueprint,
  SchemaDiffTree,
  buildTableDdlDiffLines,
  orderTablesForDisplay,
  type DetailTab,
} from '@/features/schema-diff/ui';
import { SectionLabel } from '@/shared/components/surfaces';
import { fetchAlert } from '../api/driftApi';
import { alertTitle, deliveryText, errorText, when } from '../lib/driftText';

const MARK = { ADDED: '+', MODIFIED: '~', REMOVED: '−' } as const;
const MARK_CLS = { ADDED: 'text-emerald-300', MODIFIED: 'text-amber-200', REMOVED: 'text-rose-300' } as const;

export function DriftAlertDetails({ alertId, onBack }: { alertId: string; onBack: () => void }): React.ReactElement {
  const [alert, setAlert] = useState<DriftAlertDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>('DIFF');

  useEffect(() => {
    let live = true;
    setAlert(null);
    setError(null);
    fetchAlert(alertId)
      .then((a) => live && setAlert(a))
      .catch((e: unknown) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [alertId]);

  const diff = useMemo(() => {
    const tables = alert?.tables ?? [];
    return tables.find((t) => t.tableName === selected) ?? orderTablesForDisplay(tables)[0] ?? null;
  }, [alert, selected]);
  const lines = useMemo(
    () =>
      alert && diff?.objectType === 'TABLE'
        ? buildTableDdlDiffLines(diff, alert.liveDialect, alert.baselineDialect, (ddl) => ddl)
        : [],
    [alert, diff]
  );
  const delivery = alert && deliveryText(alert);

  return (
    <div data-testid="drift-alert" className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3 p-4">
      <button
        type="button"
        data-testid="drift-alert-back"
        onClick={onBack}
        className="flex w-fit items-center gap-1.5 text-[12px] text-slate-400 hover:text-slate-200"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> All monitors
      </button>
      {error && (
        <p role="alert" data-testid="drift-alert-error" className="text-[12px] text-rose-300">
          {error}
        </p>
      )}
      {!alert && !error && <Loader2 className="h-5 w-5 animate-spin text-slate-500" />}
      {alert && (
        <>
          <header>
            <h2 className="text-sm font-bold text-slate-100">
              {alert.monitorName}: {alertTitle(alert)}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {when(alert.createdAt)}
              {alert.kind === 'drift' && <> · compared with {alert.baselineLabel}</>}
              {delivery && <span className={delivery.problem ? 'text-amber-200' : ''}> · {delivery.text}</span>}
            </p>
          </header>
          {alert.kind === 'failed' ? (
            <p data-testid="drift-alert-failure" className="whitespace-pre-wrap text-[12px] text-rose-300">
              {alert.error}
            </p>
          ) : (
            <>
              <ul data-testid="drift-alert-changes" className="max-h-40 shrink-0 space-y-0.5 overflow-auto text-[12px]">
                {alert.changes.map((c) => (
                  <li key={`${c.objectType}:${c.name}`} className="text-slate-300">
                    <span className={`mr-2 font-mono ${MARK_CLS[c.status]}`}>{MARK[c.status]}</span>
                    <span className="font-semibold">{c.name}</span>{' '}
                    <span className="text-slate-500">
                      {c.objectType.toLowerCase()} {c.status.toLowerCase()}
                      {c.details.length > 0 && `: ${c.details.join('; ')}`}
                      {!c.isNew && ' (reported before)'}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="flex min-h-0 flex-1 gap-3">
                <div className="w-64 shrink-0 overflow-auto rounded border border-slate-800 p-1">
                  <SchemaDiffTree
                    tables={alert.tables}
                    selectedName={diff?.tableName ?? null}
                    onSelect={(t) => setSelected(t.tableName)}
                  />
                </div>
                <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded border border-slate-800">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 p-1">
                    <DetailTabs active={tab} onSelect={setTab} tabs={['DIFF', 'DDL_DIFF']} testIdPrefix="drift" size="compact" />
                    <SectionLabel className="pr-2">Original: when checked · Target: baseline</SectionLabel>
                  </div>
                  <div data-testid="drift-alert-diff" className="min-h-0 flex-1 overflow-auto p-2">
                    {diff && tab === 'DIFF' && <SchemaBlueprint diff={diff} density="compact" />}
                    {diff && tab === 'DDL_DIFF' &&
                      (lines.length > 0 ? (
                        <DdlDiffLines lines={lines} />
                      ) : (
                        <GithubScriptDiff
                          original={diff.targetTable?.definition ?? ''}
                          modified={diff.sourceTable?.definition ?? ''}
                        />
                      ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
