/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The message after an insert or apply hides itself. Its timer outlived the
 * modal and failed a CI run with "window is not defined" after the test ended.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useBlueprintApply } from './useBlueprintApply';

vi.mock('@/shared/api/sqlApi', () => ({ executeSql: vi.fn() }));
vi.mock('../../lib/sqlEditorBridge', () => ({ insertAtCursor: vi.fn() }));

const open = () =>
  renderHook(() =>
    useBlueprintApply({
      connectionId: 'c1',
      sessionPasswords: {},
      safeMode: false,
      ensureSchema: async () => undefined,
      statements: ['SELECT 1;'],
      dropStatements: [],
      hasOps: true,
      closeAfterApply: false,
      onClose: () => undefined,
      setError: () => undefined,
    })
  );

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('hides the message after a while', () => {
  const { result } = open();
  act(() => result.current.insertSql());
  expect(result.current.toast).toBe('SQL inserted at cursor');
  act(() => vi.advanceTimersByTime(2000));
  expect(result.current.toast).toBeNull();
});

it('leaves no timer behind when the modal closes', () => {
  const { result, unmount } = open();
  act(() => result.current.insertSql());
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('shows a second message for its full time', () => {
  const { result } = open();
  act(() => result.current.insertSql());
  act(() => vi.advanceTimersByTime(1500));
  act(() => result.current.insertDefragSql(['VACUUM;']));
  act(() => vi.advanceTimersByTime(1500));
  expect(result.current.toast).toBe('Defragment SQL inserted into editor');
});
