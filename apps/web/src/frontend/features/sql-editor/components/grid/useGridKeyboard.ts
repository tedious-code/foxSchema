/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure keyboard navigation state machine and React hook for DataGrid cell
 * focus, shift-range extension, value inspection, and selection clearing.
 */
import { useCallback, type KeyboardEvent as ReactKeyboardEvent } from 'react';

export interface GridCellCoord {
  row: number;
  col: number;
}

export type GridKeyAction = 'move' | 'extend' | 'inspect' | 'clear' | 'none';

export interface GridKeyInput {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  rowCount: number;
  colCount: number;
  active: GridCellCoord | null;
  /** True when there is a selection, active cell or open inspector to clear. */
  canClear: boolean;
}

export interface GridKeyResult {
  action: GridKeyAction;
  next?: GridCellCoord;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Pure keyboard transition for a 2D result grid.
 *
 * - `Arrow*`: move one cell (clamped to bounds); with `Shift`: extend selection.
 * - `Tab` / `Shift+Tab`: never handled, so focus always leaves the grid. Stepping
 *   through cells would trap keyboard users behind every cell of the page.
 * - `Home` / `End`: first/last column in current row; with `Ctrl`/`Cmd`: first/last
 *   cell in the grid; with `Shift`: extend selection.
 * - `Enter` / ` ` (Space): inspect the active cell.
 * - `Escape`: clear active selection/inspection; `none` when there is nothing to
 *   clear, so the panel around the grid (Data Peek) can close on it.
 */
export function nextGridCellFromKey(input: GridKeyInput): GridKeyResult {
  const { key, shiftKey, metaKey, ctrlKey, rowCount, colCount, active, canClear } = input;

  if (key === 'Escape') {
    return { action: canClear ? 'clear' : 'none' };
  }

  if (rowCount <= 0 || colCount <= 0) {
    return { action: 'none' };
  }

  if (key === 'Enter' || key === ' ') {
    if (!active) return { action: 'none' };
    return { action: 'inspect' };
  }

  const mod = ctrlKey || metaKey;

  if (!active) {
    if (
      key === 'ArrowUp' ||
      key === 'ArrowDown' ||
      key === 'ArrowLeft' ||
      key === 'ArrowRight' ||
      key === 'Home'
    ) {
      return { action: 'move', next: { row: 0, col: 0 } };
    }
    if (key === 'End') {
      return {
        action: 'move',
        next: { row: mod ? rowCount - 1 : 0, col: colCount - 1 },
      };
    }
    return { action: 'none' };
  }

  const row = clamp(active.row, 0, rowCount - 1);
  const col = clamp(active.col, 0, colCount - 1);
  const navAction: GridKeyAction = shiftKey ? 'extend' : 'move';

  switch (key) {
    case 'ArrowUp':
      return { action: navAction, next: { row: Math.max(0, row - 1), col } };
    case 'ArrowDown':
      return { action: navAction, next: { row: Math.min(rowCount - 1, row + 1), col } };
    case 'ArrowLeft':
      return { action: navAction, next: { row, col: Math.max(0, col - 1) } };
    case 'ArrowRight':
      return { action: navAction, next: { row, col: Math.min(colCount - 1, col + 1) } };
    case 'Home':
      return {
        action: navAction,
        next: mod ? { row: 0, col: 0 } : { row, col: 0 },
      };
    case 'End':
      return {
        action: navAction,
        next: mod ? { row: rowCount - 1, col: colCount - 1 } : { row, col: colCount - 1 },
      };
    default:
      return { action: 'none' };
  }
}

export interface UseGridKeyboardOptions {
  rowCount: number;
  colCount: number;
  active: GridCellCoord | null;
  canClear: boolean;
  enabled?: boolean;
  onMove: (next: GridCellCoord) => void;
  onExtend: (next: GridCellCoord) => void;
  onInspect?: () => void;
  onClear?: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

/** Enter and Space belong to a focused button or link, not to the active cell. */
function isActivatableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('button, a[href], [role="button"]') !== null;
}

/**
 * React hook wrapping `nextGridCellFromKey` for a DataGrid container's
 * `onKeyDown` handler. Skips events originating inside editable form controls.
 */
export function useGridKeyboard(
  options: UseGridKeyboardOptions
): (event: ReactKeyboardEvent<HTMLElement>) => void {
  const {
    rowCount,
    colCount,
    active,
    canClear,
    enabled = true,
    onMove,
    onExtend,
    onInspect,
    onClear,
  } = options;

  return useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!enabled) return;
      if (isEditableTarget(event.target)) return;
      if ((event.key === 'Enter' || event.key === ' ') && isActivatableTarget(event.target)) return;

      const result = nextGridCellFromKey({
        key: event.key,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        rowCount,
        colCount,
        active,
        canClear,
      });

      if (result.action === 'none') return;
      event.preventDefault();

      if (result.action === 'move' && result.next) {
        onMove(result.next);
      } else if (result.action === 'extend' && result.next) {
        onExtend(result.next);
      } else if (result.action === 'inspect') {
        onInspect?.();
      } else if (result.action === 'clear') {
        onClear?.();
      }
    },
    [enabled, rowCount, colCount, active, canClear, onMove, onExtend, onInspect, onClear]
  );
}
