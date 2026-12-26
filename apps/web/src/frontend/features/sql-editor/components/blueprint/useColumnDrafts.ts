/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The table blueprint's columns and primary key: the live ones, the drafted
 * ones, and the add / edit forms over them.
 */
import { useEffect, useMemo, useState } from 'react';
import type { TableSchema } from '@/shared/lib/types';
import {
  diffBlueprintColumns,
  isIntegerAutoIncrementType,
  pkColumnsFromTable,
  sameStringList,
  withAutoIncrement,
} from '../../lib/tableBlueprintSql';
import { cloneColumns, emptyColumn, type BlueprintColumn } from '../../lib/tableBlueprintDrafts';

export type BlueprintMode = 'edit' | 'create';

interface Options {
  mode: BlueprintMode;
  liveTable: TableSchema | null;
  dialect: string;
  setError: (error: string | null) => void;
}

export function useColumnDrafts({ mode, liveTable, dialect, setError }: Options) {
  const [original, setOriginal] = useState<BlueprintColumn[]>([]);
  const [draft, setDraft] = useState<BlueprintColumn[]>([]);
  const [dropped, setDropped] = useState<Set<string>>(() => new Set());
  const [originalPk, setOriginalPk] = useState<string[]>([]);
  const [draftPk, setDraftPk] = useState<string[]>([]);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<BlueprintColumn | null>(null);
  const [adding, setAdding] = useState(false);
  const [addForm, setAddForm] = useState<BlueprintColumn>(() => emptyColumn(dialect));

  useEffect(() => {
    if (mode !== 'create' && !liveTable) return;
    const cols = mode === 'create' ? [] : cloneColumns(liveTable?.columns ?? []);
    const pk = mode === 'create' || !liveTable ? [] : pkColumnsFromTable(liveTable);
    setOriginal(cols);
    setDraft(cols);
    setDropped(new Set());
    setOriginalPk(pk);
    setDraftPk(pk);
    setEditingName(null);
    setEditForm(null);
    setAdding(false);
  }, [mode, liveTable, dialect]);

  const activeColumns = draft.filter((c) => !dropped.has(c.name));
  const columnOps = useMemo(
    () => (mode === 'create' ? [] : diffBlueprintColumns(original, draft, dropped)),
    [mode, original, draft, dropped]
  );
  const pkDirty = mode === 'edit' && !sameStringList(originalPk, draftPk);
  /** Added in this session, so it can still be renamed or removed outright. */
  const isNewColumn = (name: string) => mode === 'create' || !original.some((c) => c.name === name);

  const syncPkFlags = (pk: string[]) => {
    setDraftPk(pk);
    setDraft((rows) =>
      rows.map((c) => ({
        ...c,
        primaryKey: pk.includes(c.name),
        // PK columns must be NOT NULL
        nullable: pk.includes(c.name) ? false : c.nullable,
      }))
    );
  };

  const toggleAutoIncrement = (name: string) => {
    setDraft((rows) =>
      rows.map((c) => {
        if (c.name !== name) return c;
        if (!isIntegerAutoIncrementType(c.type)) return c;
        return withAutoIncrement(c, !c.identity);
      })
    );
  };

  const togglePkColumn = (name: string) => {
    if (dropped.has(name)) return;
    if (draftPk.includes(name)) {
      syncPkFlags(draftPk.filter((n) => n !== name));
    } else {
      syncPkFlags([...draftPk, name]);
    }
  };

  const movePk = (name: string, dir: -1 | 1) => {
    const i = draftPk.indexOf(name);
    if (i < 0) return;
    const j = i + dir;
    if (j < 0 || j >= draftPk.length) return;
    const next = [...draftPk];
    [next[i], next[j]] = [next[j]!, next[i]!];
    syncPkFlags(next);
  };

  const startAdd = () => {
    setAdding(true);
    setEditingName(null);
    setAddForm(emptyColumn(dialect));
  };

  const cancelAdd = () => setAdding(false);

  const startEdit = (col: BlueprintColumn) => {
    if (dropped.has(col.name)) return;
    setEditingName(col.name);
    setEditForm({ ...col });
    setAdding(false);
  };

  const cancelEdit = () => {
    setEditingName(null);
    setEditForm(null);
  };

  const saveEdit = () => {
    if (!editForm || !editingName) return;
    const name = editForm.name.trim();
    if (!name) {
      setError('Column name is required');
      return;
    }
    setDraft((rows) =>
      rows.map((c) => (c.name === editingName ? { ...editForm, name } : c))
    );
    if (editingName !== name) {
      setDraftPk((pk) => pk.map((n) => (n === editingName ? name : n)));
    }
    setEditingName(null);
    setEditForm(null);
    setError(null);
  };

  const markDrop = (name: string) => {
    if (isNewColumn(name)) {
      setDraft((rows) => rows.filter((c) => c.name !== name));
      setDraftPk((pk) => pk.filter((n) => n !== name));
      return;
    }
    setDropped((prev) => new Set(prev).add(name));
    setDraftPk((pk) => pk.filter((n) => n !== name));
    if (editingName === name) cancelEdit();
  };

  const undoDrop = (name: string) => {
    setDropped((prev) => {
      const next = new Set(prev);
      next.delete(name);
      return next;
    });
  };

  const saveAdd = () => {
    const name = addForm.name.trim();
    if (!name) {
      setError('Column name is required');
      return;
    }
    if (draft.some((c) => c.name === name)) {
      setError(`Column "${name}" already exists`);
      return;
    }
    const col = {
      ...addForm,
      name,
      primaryKey: false,
      nullable: addForm.identity ? false : addForm.nullable,
    };
    setDraft((rows) => [...rows, col]);
    setAddForm(emptyColumn(dialect));
    setAdding(false);
    setError(null);
  };

  return {
    original,
    draft,
    dropped,
    originalPk,
    draftPk,
    activeColumns,
    pkDirty,
    isNewColumn,
    editingName,
    editForm,
    setEditForm,
    adding,
    addForm,
    setAddForm,
    columnOps,
    toggleAutoIncrement,
    togglePkColumn,
    movePk,
    startAdd,
    cancelAdd,
    saveAdd,
    startEdit,
    cancelEdit,
    saveEdit,
    markDrop,
    undoDrop,
  };
}

export type ColumnDrafts = ReturnType<typeof useColumnDrafts>;
