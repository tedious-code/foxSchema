/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The table blueprint's pending triggers and the form that writes one.
 */
import { useEffect, useState } from 'react';
import type { TableSchema } from '@/shared/lib/types';
import {
  dialectTriggerForm,
  suggestTriggerName,
  type BlueprintTriggerDraft,
} from '../../lib/tableBlueprintSql';
import { emptyTriggerDraft, resolveTriggerDraft } from '../../lib/tableBlueprintDrafts';
import type { BlueprintMode } from './useColumnDrafts';

interface Options {
  mode: BlueprintMode;
  liveTable: TableSchema | null;
  dialect: string;
  tableName: string;
  setError: (error: string | null) => void;
}

export function useTriggerDrafts({ mode, liveTable, dialect, tableName, setError }: Options) {
  const [pending, setPending] = useState<BlueprintTriggerDraft[]>([]);
  const [droppedNames, setDroppedNames] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<BlueprintTriggerDraft>(() => emptyTriggerDraft(dialect));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (mode === 'create' || !liveTable) return;
    setPending([]);
    setDroppedNames(new Set());
    setAdding(false);
    setForm(emptyTriggerDraft(dialect));
  }, [mode, liveTable, dialect]);

  const meta = dialectTriggerForm(dialect);

  const open = () => {
    setAdding(true);
    const draft = emptyTriggerDraft(dialect);
    setForm({
      ...draft,
      name: suggestTriggerName(tableName || 'table', draft.timing, draft.event),
    });
  };

  const close = () => setAdding(false);

  /** Change when the trigger fires, naming it from that while it is unnamed. */
  const setMoment = (change: { timing: string } | { event: string }) => {
    const next = { ...form, ...change };
    setForm({
      ...next,
      name: form.name || suggestTriggerName(tableName || 'table', next.timing, next.event),
    });
  };

  const save = () => {
    const result = resolveTriggerDraft(form, tableName, meta.bodyPlaceholder);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setPending((list) => [...list, result.draft]);
    setForm(emptyTriggerDraft(dialect));
    setAdding(false);
    setError(null);
  };

  const removePending = (i: number) => setPending((list) => list.filter((_, j) => j !== i));

  const drop = (name: string) => setDroppedNames((s) => new Set(s).add(name));

  const undoDrop = (name: string) =>
    setDroppedNames((s) => {
      const next = new Set(s);
      next.delete(name);
      return next;
    });

  const setOpen = (name: string, value: boolean) =>
    setExpanded((m) => ({ ...m, [name]: value }));

  return {
    pending,
    droppedNames,
    adding,
    form,
    setForm,
    meta,
    expanded,
    setOpen,
    open,
    close,
    setMoment,
    save,
    removePending,
    drop,
    undoDrop,
  };
}

export type TriggerDrafts = ReturnType<typeof useTriggerDrafts>;
