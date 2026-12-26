/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Staged inline cell editing state hook and pure helpers for DataGrid.
 * Delegates SQL generation to `buildPeekUpdate` in `rowDml.ts` so all writes
 * remain parameterized, key-checked, and dialect-aware.
 */

import { useCallback, useMemo, useState } from 'react';
import { buildPeekFields, validatePeekField } from '@/features/sql-editor/lib/peekRowValidation';
import {
  buildPeekUpdate,
  columnTypeIsBinary,
  draftToArray,
  type PeekEditability,
  type PeekWritePlan,
} from '@/features/sql-editor/lib/rowDml';
import type { TableSchema } from '@/shared/lib/types';

export interface PendingCellEdit {
  rowIdx: number;
  colIdx: number;
  colName: string;
  originalValue: unknown;
  nextValue: unknown;
}

export interface StagedRowUpdate {
  rowIdx: number;
  plan: PeekWritePlan;
  changedCols: string[];
}

export interface UseInlineCellEditResult {
  edits: ReadonlyMap<string, PendingCellEdit>;
  editList: PendingCellEdit[];
  pendingCount: number;
  dirtyRowCount: number;
  stageCell: (edit: PendingCellEdit) => void;
  revertCell: (rowIdx: number, colIdx: number) => void;
  discardAll: () => void;
  getCellEdit: (rowIdx: number, colIdx: number) => PendingCellEdit | undefined;
  isDirty: (rowIdx: number, colIdx: number) => boolean;
}

const EMPTY_EDITS: ReadonlyMap<string, PendingCellEdit> = new Map();

/** A typed cell as the row editor would write it: blank is NULL, digits in a number column a number. */
export function draftToCellValue(draft: string, originalValue: unknown): unknown {
  return draftToArray(['cell'], { cell: draft }, [originalValue])[0];
}

/** Canonical map key for a staged cell edit at `(rowIdx, colIdx)`. */
export function cellEditKey(rowIdx: number, colIdx: number): string {
  return `${rowIdx}:${colIdx}`;
}

function numericStringEqualsNumber(text: string, num: number): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return false;
  const parsed = Number(trimmed);
  if (Number.isNaN(parsed)) return false;
  // Integers beyond Number.MAX_SAFE_INTEGER round in IEEE-754; compare text
  // directly so editing a large integer doesn't silently match a rounded value.
  if (/^[+-]?\d+$/.test(trimmed) && !Number.isSafeInteger(parsed)) {
    return trimmed === String(num);
  }
  return parsed === num;
}

/**
 * Compare two cell values without producing phantom dirty state:
 * - treats `null` and `undefined` as equal (and distinct from `""` / `0` / `false`)
 * - handles exact equality (including `NaN` via `Object.is` and `-0` vs `0`)
 * - compares objects via JSON serialization
 * - normalizes string/number equivalence (e.g. `42` and `"42"` or `"42.0"`)
 */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'number' && typeof b === 'string') {
    return numericStringEqualsNumber(b, a);
  }
  if (typeof a === 'string' && typeof b === 'number') {
    return numericStringEqualsNumber(a, b);
  }
  if (typeof a === 'object' || typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return String(a) === String(b);
}

/**
 * True iff a column can be edited inline:
 * - table/result is editable (`editability.editable`)
 * - `colName` appears in `editability.editableColumns` (case-insensitive)
 * - `colName` is NOT a key column (`editability.keyColumns`)
 * - `colName` is NOT an identity column (the engine assigns it)
 * - `colName` is NOT a binary column (`columnTypeIsBinary`)
 */
export function isCellInlineEditable(args: {
  colName: string;
  editability: PeekEditability;
  table: TableSchema | undefined;
}): boolean {
  const { colName, editability, table } = args;
  if (!editability.editable) return false;
  const needle = colName.toLowerCase();
  if (!needle) return false;

  const isEditableCol = editability.editableColumns.some(
    (c) => c.toLowerCase() === needle
  );
  if (!isEditableCol) return false;

  const isKeyCol = editability.keyColumns.some(
    (k) => k.name.toLowerCase() === needle
  );
  if (isKeyCol) return false;

  if ([...editability.identityColumns].some((c) => c.toLowerCase() === needle)) return false;

  const colSchema = table?.columns.find((c) => c.name.toLowerCase() === needle);
  if (colSchema && columnTypeIsBinary(colSchema.type)) return false;

  return true;
}

/**
 * Group staged cell edits by `rowIdx` (ascending) and build parameterized
 * `UPDATE` plans via `buildPeekUpdate`.
 */
export function buildStagedUpdatePlans(args: {
  edits: readonly PendingCellEdit[];
  dialect: string;
  tableName: string;
  schema?: string;
  table: TableSchema | undefined;
  columns: string[];
  rows: unknown[][];
  editability: PeekEditability;
}): { updates: StagedRowUpdate[]; errors: string[] } {
  const { edits, dialect, tableName, schema, table, columns, rows, editability } = args;
  if (edits.length === 0) {
    return { updates: [], errors: [] };
  }
  if (!editability.editable) {
    return {
      updates: [],
      errors: [editability.reason ?? 'Table is not editable.'],
    };
  }

  const byRow = new Map<number, PendingCellEdit[]>();
  for (const edit of edits) {
    const list = byRow.get(edit.rowIdx);
    if (list) {
      list.push(edit);
    } else {
      byRow.set(edit.rowIdx, [edit]);
    }
  }

  const colIndexByLower = new Map<string, number>();
  columns.forEach((c, idx) => colIndexByLower.set(c.toLowerCase(), idx));

  // The row editor's own rules, so a value it refuses is refused here too.
  const fields = table
    ? buildPeekFields({
        mode: 'edit',
        columns,
        table,
        keyNames: editability.keyColumns.map((k) => k.name),
        identityColumns: editability.identityColumns,
        dialect,
      })
    : [];

  const sortedRowIndices = [...byRow.keys()].sort((a, b) => a - b);
  const updates: StagedRowUpdate[] = [];
  const errors: string[] = [];

  for (const rowIdx of sortedRowIndices) {
    const originalRow = rows[rowIdx];
    if (!originalRow) {
      errors.push(`Row ${rowIdx + 1} is no longer present in the result set.`);
      continue;
    }

    const rowEdits = byRow.get(rowIdx)!;
    const draftRow = [...originalRow];
    const changedCols: string[] = [];
    const seenChanged = new Set<string>();

    for (const edit of rowEdits) {
      let resolvedColIdx = -1;
      if (
        edit.colIdx >= 0 &&
        edit.colIdx < columns.length &&
        columns[edit.colIdx]!.toLowerCase() === edit.colName.toLowerCase()
      ) {
        resolvedColIdx = edit.colIdx;
      } else {
        resolvedColIdx = colIndexByLower.get(edit.colName.toLowerCase()) ?? -1;
      }

      if (resolvedColIdx < 0) {
        errors.push(`Row ${rowIdx + 1}: column "${edit.colName}" is not in the result set.`);
        continue;
      }

      const canonicalColName = columns[resolvedColIdx]!;
      if (!isCellInlineEditable({ colName: canonicalColName, editability, table })) {
        errors.push(`Row ${rowIdx + 1}: column "${canonicalColName}" cannot be edited inline.`);
        continue;
      }

      if (valuesEqual(originalRow[resolvedColIdx], edit.nextValue)) {
        continue;
      }

      const field = fields[resolvedColIdx];
      const invalid = field
        ? validatePeekField(field, edit.nextValue == null ? '' : String(edit.nextValue))
        : null;
      if (invalid) {
        errors.push(`Row ${rowIdx + 1}, ${canonicalColName}: ${invalid}`);
        continue;
      }

      draftRow[resolvedColIdx] = edit.nextValue;
      const lower = canonicalColName.toLowerCase();
      if (!seenChanged.has(lower)) {
        seenChanged.add(lower);
        changedCols.push(canonicalColName);
      }
    }

    if (changedCols.length === 0) continue;

    const plan = buildPeekUpdate({
      tableName,
      dialect,
      schema,
      columns,
      originalRow,
      draftRow,
      keyColumns: editability.keyColumns,
      onlyColumns: changedCols,
      columnTypes: table?.columns,
    });

    if ('error' in plan) {
      errors.push(`Row ${rowIdx + 1}: ${plan.error}`);
    } else {
      updates.push({ rowIdx, plan, changedCols });
    }
  }

  return { updates, errors };
}

/**
 * Manage staged inline cell edits for a single grid result session.
 * Automatically clears all staged edits whenever `sessionKey` changes.
 */
export function useInlineCellEdit(sessionKey: unknown): UseInlineCellEditResult {
  const [state, setState] = useState<{
    sessionKey: unknown;
    edits: ReadonlyMap<string, PendingCellEdit>;
  }>(() => ({ sessionKey, edits: EMPTY_EDITS }));

  if (!Object.is(state.sessionKey, sessionKey)) {
    setState({ sessionKey, edits: EMPTY_EDITS });
  }

  const edits = Object.is(state.sessionKey, sessionKey) ? state.edits : EMPTY_EDITS;

  const stageCell = useCallback(
    (edit: PendingCellEdit) => {
      setState((prev) => {
        const base = Object.is(prev.sessionKey, sessionKey) ? prev.edits : EMPTY_EDITS;
        const key = cellEditKey(edit.rowIdx, edit.colIdx);
        const existing = base.get(key);
        const baseline = existing ? existing.originalValue : edit.originalValue;

        if (valuesEqual(baseline, edit.nextValue)) {
          if (!existing) {
            return Object.is(prev.sessionKey, sessionKey)
              ? prev
              : { sessionKey, edits: EMPTY_EDITS };
          }
          const next = new Map(base);
          next.delete(key);
          return { sessionKey, edits: next };
        }

        const next = new Map(base);
        next.set(key, {
          ...edit,
          originalValue: baseline,
        });
        return { sessionKey, edits: next };
      });
    },
    [sessionKey]
  );

  const revertCell = useCallback(
    (rowIdx: number, colIdx: number) => {
      setState((prev) => {
        const base = Object.is(prev.sessionKey, sessionKey) ? prev.edits : EMPTY_EDITS;
        const key = cellEditKey(rowIdx, colIdx);
        if (!base.has(key)) {
          return Object.is(prev.sessionKey, sessionKey)
            ? prev
            : { sessionKey, edits: EMPTY_EDITS };
        }
        const next = new Map(base);
        next.delete(key);
        return { sessionKey, edits: next };
      });
    },
    [sessionKey]
  );

  const discardAll = useCallback(() => {
    setState((prev) => {
      if (Object.is(prev.sessionKey, sessionKey) && prev.edits.size === 0) {
        return prev;
      }
      return { sessionKey, edits: EMPTY_EDITS };
    });
  }, [sessionKey]);

  const getCellEdit = useCallback(
    (rowIdx: number, colIdx: number) => edits.get(cellEditKey(rowIdx, colIdx)),
    [edits]
  );

  const isDirty = useCallback(
    (rowIdx: number, colIdx: number) => edits.has(cellEditKey(rowIdx, colIdx)),
    [edits]
  );

  const editList = useMemo(
    () =>
      [...edits.values()].sort(
        (a, b) => a.rowIdx - b.rowIdx || a.colIdx - b.colIdx
      ),
    [edits]
  );

  const dirtyRowCount = useMemo(() => {
    const rows = new Set<number>();
    for (const edit of edits.values()) {
      rows.add(edit.rowIdx);
    }
    return rows.size;
  }, [edits]);

  return {
    edits,
    editList,
    pendingCount: edits.size,
    dirtyRowCount,
    stageCell,
    revertCell,
    discardAll,
    getCellEdit,
    isDirty,
  };
}
