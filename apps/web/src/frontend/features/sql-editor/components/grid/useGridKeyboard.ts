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
 * - `Tab` / `Shift+Tab`: move right/left wrapping across rows; returns `none` at
 *   the very first/last cell so keyboard focus can exit the grid without trapping.
 * - `Home` / `End`: first/last column in current row; with `Ctrl`/`Cmd`: first/last
 *   cell in the grid; with `Shift`: extend selection.
 * - `Enter` / ` ` (Space): inspect the active cell.
 * - `Escape`: clear active selection/inspection.
 */
export function nextGridCellFromKey(input: GridKeyInput): GridKeyResult {
  const { key, shiftKey, metaKey, ctrlKey, rowCount, colCount, active } = input;

  if (key === 'Escape') {
    return { action: 'clear' };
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
      key === 'Tab' ||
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
    case 'Tab': {
      if (!shiftKey) {
        if (col + 1 < colCount) return { action: 'move', next: { row, col: col + 1 } };
        if (row + 1 < rowCount) return { action: 'move', next: { row: row + 1, col: 0 } };
        return { action: 'none' };
      }
      if (col - 1 >= 0) return { action: 'move', next: { row, col: col - 1 } };
      if (row - 1 >= 0) return { action: 'move', next: { row: row - 1, col: colCount - 1 } };
      return { action: 'none' };
    }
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

/**
 * React hook wrapping `nextGridCellFromKey` for a DataGrid container's
 * `onKeyDown` handler. Skips events originating inside editable form controls.
 */
export function useGridKeyboard(
  options: UseGridKeyboardOptions
): (event: ReactKeyboardEvent<HTMLElement>) => void {
  const { rowCount, colCount, active, enabled = true, onMove, onExtend, onInspect, onClear } =
    options;

  return useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!enabled) return;
      if (isEditableTarget(event.target)) return;

      const result = nextGridCellFromKey({
        key: event.key,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        rowCount,
        colCount,
        active,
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
    [enabled, rowCount, colCount, active, onMove, onExtend, onInspect, onClear]
  );
}
