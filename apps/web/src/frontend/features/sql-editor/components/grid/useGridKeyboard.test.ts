import { describe, expect, it } from 'vitest';
import {
  nextGridCellFromKey,
  type GridKeyInput,
} from '@/features/sql-editor/components/grid/useGridKeyboard';

function keyInput(overrides: Partial<GridKeyInput>): GridKeyInput {
  return {
    key: 'ArrowDown',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    rowCount: 4,
    colCount: 3,
    active: { row: 1, col: 1 },
    canClear: true,
    ...overrides,
  };
}

describe('nextGridCellFromKey', () => {
  it('moves one cell with Arrow keys and clamps at grid boundaries', () => {
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowUp' }))).toEqual({
      action: 'move',
      next: { row: 0, col: 1 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowDown' }))).toEqual({
      action: 'move',
      next: { row: 2, col: 1 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowLeft' }))).toEqual({
      action: 'move',
      next: { row: 1, col: 0 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowRight' }))).toEqual({
      action: 'move',
      next: { row: 1, col: 2 },
    });

    // Clamping at edges
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowUp', active: { row: 0, col: 0 } }))).toEqual({
      action: 'move',
      next: { row: 0, col: 0 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowDown', active: { row: 3, col: 2 } }))).toEqual({
      action: 'move',
      next: { row: 3, col: 2 },
    });
  });

  it('extends selection with Shift+Arrow*', () => {
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowRight', shiftKey: true }))).toEqual({
      action: 'extend',
      next: { row: 1, col: 2 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowDown', shiftKey: true }))).toEqual({
      action: 'extend',
      next: { row: 2, col: 1 },
    });
  });

  it('never handles Tab, so focus always leaves the grid', () => {
    for (const active of [null, { row: 0, col: 0 }, { row: 1, col: 1 }]) {
      for (const shiftKey of [false, true]) {
        expect(nextGridCellFromKey(keyInput({ key: 'Tab', shiftKey, active }))).toEqual({ action: 'none' });
      }
    }
  });

  it('handles Home/End for row edges and Ctrl/Cmd+Home/End for grid edges', () => {
    expect(nextGridCellFromKey(keyInput({ key: 'Home' }))).toEqual({
      action: 'move',
      next: { row: 1, col: 0 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'End' }))).toEqual({
      action: 'move',
      next: { row: 1, col: 2 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'Home', ctrlKey: true }))).toEqual({
      action: 'move',
      next: { row: 0, col: 0 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'End', metaKey: true }))).toEqual({
      action: 'move',
      next: { row: 3, col: 2 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'End', shiftKey: true }))).toEqual({
      action: 'extend',
      next: { row: 1, col: 2 },
    });
  });

  it('triggers inspect on Enter or Space when a cell is active, and clear on Escape', () => {
    expect(nextGridCellFromKey(keyInput({ key: 'Enter' }))).toEqual({ action: 'inspect' });
    expect(nextGridCellFromKey(keyInput({ key: ' ' }))).toEqual({ action: 'inspect' });
    expect(nextGridCellFromKey(keyInput({ key: 'Escape' }))).toEqual({ action: 'clear' });
    // Nothing to clear: the surrounding panel gets this Escape.
    expect(nextGridCellFromKey(keyInput({ key: 'Escape', active: null, canClear: false }))).toEqual({
      action: 'none',
    });

    // Without active cell, Enter/Space do nothing
    expect(nextGridCellFromKey(keyInput({ key: 'Enter', active: null }))).toEqual({
      action: 'none',
    });
    expect(nextGridCellFromKey(keyInput({ key: ' ', active: null }))).toEqual({
      action: 'none',
    });
  });

  it('initializes focus to (0,0) or end cell when active is null and navigation key is pressed', () => {
    expect(nextGridCellFromKey(keyInput({ key: 'ArrowDown', active: null }))).toEqual({
      action: 'move',
      next: { row: 0, col: 0 },
    });
    expect(nextGridCellFromKey(keyInput({ key: 'End', active: null, ctrlKey: true }))).toEqual({
      action: 'move',
      next: { row: 3, col: 2 },
    });
  });

  it('handles empty grid and unrecognized keys safely', () => {
    expect(nextGridCellFromKey(keyInput({ rowCount: 0, key: 'ArrowDown' }))).toEqual({
      action: 'none',
    });
    expect(nextGridCellFromKey(keyInput({ colCount: 0, key: 'Tab' }))).toEqual({
      action: 'none',
    });
    expect(nextGridCellFromKey(keyInput({ rowCount: 0, key: 'Escape' }))).toEqual({
      action: 'clear',
    });
    expect(nextGridCellFromKey(keyInput({ key: 'a' }))).toEqual({
      action: 'none',
    });
  });
});
