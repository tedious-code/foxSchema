/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The table blueprint's pending foreign keys and the form that builds one.
 */
import { useEffect, useMemo, useState } from 'react';
import type { TableSchema } from '@/shared/lib/types';
import {
  dialectFkConstraintSupport,
  moveFkColumnsLockstep,
  moveOrderedName,
  pkColumnsFromTable,
  suggestFkName,
  type BlueprintFkDraft,
} from '../../lib/tableBlueprintSql';
import {
  emptyFkDraft,
  findTableByName,
  resolveFkDraft,
  syncFkRefColumns,
  toggleOrderedName,
} from '../../lib/tableBlueprintDrafts';
import type { BlueprintMode } from './useColumnDrafts';

interface Options {
  mode: BlueprintMode;
  liveTable: TableSchema | null;
  dialect: string;
  tableName: string;
  cachedTables: TableSchema[] | undefined;
  setError: (error: string | null) => void;
}

export function useForeignKeyDrafts({
  mode,
  liveTable,
  dialect,
  tableName,
  cachedTables,
  setError,
}: Options) {
  const [pending, setPending] = useState<BlueprintFkDraft[]>([]);
  const [droppedNames, setDroppedNames] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<BlueprintFkDraft>(() => emptyFkDraft());

  useEffect(() => {
    if (mode === 'create' || !liveTable) return;
    setPending([]);
    setDroppedNames(new Set());
    setAdding(false);
    setForm(emptyFkDraft());
  }, [mode, liveTable, dialect]);

  // The table being edited stays in the list: self-referencing FKs
  // (employees.manager_id → employees.id) are ordinary, and excluding it left
  // both the picker and the ref-column list unable to offer them at all.
  const refTableOptions = useMemo(() => {
    const list = (cachedTables ?? []).filter(
      (t) => t.objectType === 'TABLE' || t.objectType === 'MQT'
    );
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [cachedTables]);

  const refTable = findTableByName(refTableOptions, form.referencedTable);
  const refColumns = refTable?.columns ?? [];
  const refPk = refTable ? pkColumnsFromTable(refTable) : [];

  const refTableAutocompleteOptions = useMemo(
    () =>
      refTableOptions.map((t) => ({
        value: t.name,
        hint: `${t.columns.length} col${t.columns.length === 1 ? '' : 's'}`,
      })),
    [refTableOptions]
  );

  const support = dialectFkConstraintSupport(dialect);
  const multi = support.composite;

  const open = (firstColumn: string | undefined) => {
    setAdding(true);
    const cols = firstColumn ? [firstColumn] : [];
    setForm({
      ...emptyFkDraft(),
      columns: cols,
      name: suggestFkName(tableName || 'table', cols),
    });
  };

  const close = () => setAdding(false);

  const toggleLocalColumn = (name: string) => {
    setForm((prev) => {
      const columns = toggleOrderedName(prev.columns, name, multi);
      const table = findTableByName(refTableOptions, prev.referencedTable);
      const matched = syncFkRefColumns(columns, table);
      return {
        ...prev,
        columns,
        referencedColumns: matched.length > 0 ? matched : prev.referencedColumns,
        name: prev.name || suggestFkName(tableName || 'table', columns),
      };
    });
  };

  const moveLocal = (name: string, dir: -1 | 1) => {
    setForm((prev) => {
      const next = moveFkColumnsLockstep(
        prev.columns,
        prev.referencedColumns,
        name,
        dir,
        (cols) => syncFkRefColumns(cols, refTable)
      );
      return { ...prev, ...next };
    });
  };

  const toggleRefColumn = (name: string) => {
    setForm((prev) => ({
      ...prev,
      referencedColumns: toggleOrderedName(prev.referencedColumns, name, multi),
    }));
  };

  const moveRef = (name: string, dir: -1 | 1) => {
    setForm((prev) => ({
      ...prev,
      referencedColumns: moveOrderedName(prev.referencedColumns, name, dir),
    }));
  };

  /** What the autocomplete reports: a picked or typed table name. */
  const chooseRefTable = (name: string) => {
    const t = findTableByName(refTableOptions, name);
    const referencedColumns = syncFkRefColumns(form.columns, t);
    setForm({
      ...form,
      // Keep a typed qualifier ("ref.countries") intact:
      // qualifyTableName leaves dotted names alone, so
      // stripping it here re-qualified the FK into the
      // connection's own schema instead.
      referencedTable: t?.name ?? name.trim(),
      referencedColumns,
    });
  };

  const save = () => {
    const result = resolveFkDraft(form, tableName, refTable);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setPending((list) => [...list, result.draft]);
    setForm(emptyFkDraft());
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

  return {
    pending,
    droppedNames,
    adding,
    form,
    setForm,
    support,
    multi,
    refColumns,
    refPk,
    refTableAutocompleteOptions,
    open,
    close,
    toggleLocalColumn,
    moveLocal,
    toggleRefColumn,
    moveRef,
    chooseRefTable,
    save,
    removePending,
    drop,
    undoDrop,
  };
}

export type ForeignKeyDrafts = ReturnType<typeof useForeignKeyDrafts>;
