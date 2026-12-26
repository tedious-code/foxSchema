/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The table blueprint's pending indexes, the live ones marked for dropping,
 * and the one form that adds, edits or replaces an index.
 */
import { useEffect, useRef, useState } from 'react';
import type { IndexInfo, TableSchema } from '@/shared/lib/types';
import {
  dialectIndexSupport,
  normalizeIndexOrders,
  suggestIndexName,
  type BlueprintIndexDraft,
  type IndexColumnOrder,
} from '../../lib/tableBlueprintSql';
import {
  emptyIndexDraft,
  indexInfoToDraft,
  moveIndexDraftColumn,
  resolveIndexDraft,
  setIndexDraftColumnOrder,
  toggleIndexDraftColumn,
  type BlueprintColumn,
} from '../../lib/tableBlueprintDrafts';
import type { BlueprintMode } from './useColumnDrafts';

interface Options {
  mode: BlueprintMode;
  liveTable: TableSchema | null;
  dialect: string;
  tableName: string;
  activeColumns: BlueprintColumn[];
  /** The form is about to open on an existing or pending index. */
  onEdit: () => void;
  setError: (error: string | null) => void;
}

export function useIndexDrafts({
  mode,
  liveTable,
  dialect,
  tableName,
  activeColumns,
  onEdit,
  setError,
}: Options) {
  const [pending, setPending] = useState<BlueprintIndexDraft[]>([]);
  const [droppedNames, setDroppedNames] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [editingPending, setEditingPending] = useState<number | null>(null);
  const [replacingExisting, setReplacingExisting] = useState<string | null>(null);
  /** True when editing a live index whose WHERE filter was not loaded from catalog. */
  const [filterUnknown, setFilterUnknown] = useState(false);
  const [confirmNoFilter, setConfirmNoFilter] = useState(false);
  const [form, setForm] = useState<BlueprintIndexDraft>(() => emptyIndexDraft());
  /** Expand full column lists on indexes with many columns. */
  const [expandedCols, setExpandedCols] = useState<Record<string, boolean>>({});
  const formRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (mode === 'create' || !liveTable) return;
    setPending([]);
    setDroppedNames(new Set());
    setAdding(false);
    setEditingPending(null);
    setReplacingExisting(null);
    setFilterUnknown(false);
    setConfirmNoFilter(false);
    setForm(emptyIndexDraft());
    setExpandedCols({});
  }, [mode, liveTable, dialect]);

  const support = dialectIndexSupport(dialect);
  const formOpen = adding || editingPending !== null || !!replacingExisting;

  useEffect(() => {
    if (!formOpen) return;
    const id = window.requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(id);
  }, [formOpen, editingPending, replacingExisting, adding]);

  const close = () => {
    setAdding(false);
    setEditingPending(null);
    setReplacingExisting(null);
    setFilterUnknown(false);
    setConfirmNoFilter(false);
    setForm(emptyIndexDraft());
  };

  const openAdd = () => {
    setEditingPending(null);
    setReplacingExisting(null);
    setFilterUnknown(false);
    setConfirmNoFilter(false);
    setAdding(true);
    const cols = activeColumns[0] ? [activeColumns[0].name] : [];
    const unique = false;
    setForm({
      ...emptyIndexDraft(),
      columns: cols,
      orders: cols.map(() => 'ASC' as IndexColumnOrder),
      unique,
      name: suggestIndexName(tableName || 'table', cols, unique),
    });
  };

  const openEditExisting = (idx: IndexInfo) => {
    onEdit();
    setAdding(false);
    setEditingPending(null);
    setReplacingExisting(idx.name);
    // Catalog loaders rarely populate IndexInfo.filter yet — treat missing as unknown
    // so we don't silently recreate a partial index without its WHERE clause.
    const unknown = support.filter && idx.filter == null;
    setFilterUnknown(!!unknown);
    setConfirmNoFilter(false);
    setForm(indexInfoToDraft(idx));
  };

  const openEditPending = (i: number) => {
    const draftIdx = pending[i];
    if (!draftIdx) return;
    onEdit();
    setAdding(false);
    setReplacingExisting(draftIdx.replaces ?? null);
    // Pending drafts already carry an explicit filter (or none).
    setFilterUnknown(false);
    setConfirmNoFilter(false);
    setEditingPending(i);
    setForm({
      ...draftIdx,
      columns: [...draftIdx.columns],
      orders: normalizeIndexOrders(draftIdx.columns, draftIdx.orders),
      filter: draftIdx.filter ?? '',
    });
  };

  const toggleColumn = (colName: string) =>
    setForm((prev) => toggleIndexDraftColumn(prev, colName, tableName));

  const moveColumn = (colName: string, dir: -1 | 1) =>
    setForm((prev) => moveIndexDraftColumn(prev, colName, dir));

  const setColumnOrder = (colName: string, order: IndexColumnOrder) =>
    setForm((prev) => setIndexDraftColumnOrder(prev, colName, order));

  const setUnique = (unique: boolean) =>
    setForm((prev) => ({
      ...prev,
      unique,
      constraint: unique ? prev.constraint : undefined,
      name: prev.name.trim() || suggestIndexName(tableName || 'table', prev.columns, unique),
    }));

  const setFilter = (filter: string) => {
    setForm({ ...form, filter });
    if (filter.trim()) setConfirmNoFilter(false);
  };

  const save = () => {
    const result = resolveIndexDraft(form, {
      tableName,
      support,
      filterUnconfirmed: filterUnknown && !confirmNoFilter,
      replaces:
        editingPending !== null
          ? pending[editingPending]?.replaces
          : replacingExisting ?? undefined,
    });
    if ('error' in result) {
      setError(result.error);
      return;
    }
    const next = result.draft;
    if (editingPending !== null) {
      setPending((list) => list.map((item, j) => (j === editingPending ? next : item)));
    } else {
      if (replacingExisting) {
        setDroppedNames((s) => new Set(s).add(replacingExisting));
      }
      setPending((list) => [...list, next]);
    }
    close();
    setError(null);
  };

  const restore = (name: string) =>
    setDroppedNames((s) => {
      const next = new Set(s);
      next.delete(name);
      return next;
    });

  const drop = (name: string) => setDroppedNames((s) => new Set(s).add(name));

  const undoDrop = (name: string) => {
    restore(name);
    // Undo a replace-edit: also remove the pending CREATE that
    // would collide with the restored live index.
    setPending((list) => list.filter((p) => p.replaces !== name));
  };

  const removePending = (i: number) => {
    const removed = pending[i];
    setPending((list) => list.filter((_, j) => j !== i));
    if (removed?.replaces) restore(removed.replaces);
  };

  const toggleExpanded = (key: string) => setExpandedCols((s) => ({ ...s, [key]: !s[key] }));

  return {
    pending,
    droppedNames,
    adding,
    editingPending,
    replacingExisting,
    filterUnknown,
    confirmNoFilter,
    setConfirmNoFilter,
    form,
    setForm,
    formRef,
    formOpen,
    support,
    expandedCols,
    toggleExpanded,
    openAdd,
    openEditExisting,
    openEditPending,
    close,
    toggleColumn,
    moveColumn,
    setColumnOrder,
    setUnique,
    setFilter,
    save,
    drop,
    undoDrop,
    removePending,
  };
}

export type IndexDrafts = ReturnType<typeof useIndexDrafts>;
