/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { DbPrincipal, DbPrivilege } from '@foxschema/ui-shared';
import { useAssistant } from '@/features/assistant';
import { PermissionInspector } from './PermissionInspector';

const fetchDbAccess = vi.fn();
vi.mock('@/shared/api/schemaApi', () => ({
  fetchDbAccess: (...args: unknown[]) => fetchDbAccess(...args),
}));

vi.mock('@/features/compare/state/useSyncStore', () => {
  const state = { connections: [{ id: 'c1', name: 'Demo', dialect: 'postgres', schema: 'public' }] };
  return { useSyncStore: (sel: (s: typeof state) => unknown) => sel(state) };
});

vi.mock('@/features/sql-editor/state/useSqlEditorStore', () => {
  const state = { sessionPasswords: {} as Record<string, string> };
  return { useSqlEditorStore: (sel: (s: typeof state) => unknown) => sel(state) };
});

const principals: DbPrincipal[] = [
  { name: 'alice', kind: 'user', canLogin: true, memberOf: ['readonly'], members: [] },
  { name: 'readonly', kind: 'role', canLogin: false, memberOf: [], members: ['alice'] },
];

const privileges: DbPrivilege[] = [
  {
    grantee: 'readonly',
    privilege: 'SELECT',
    objectType: 'TABLE',
    objectSchema: 'public',
    objectName: 'orders',
    grantable: false,
    grantor: null,
    state: 'grant',
  },
];

describe('PermissionInspector catalog reuse', () => {
  it('resolves effective access from the parent catalog without fetching', () => {
    render(
      <PermissionInspector
        embedded={{
          connectionId: 'c1',
          principalName: 'alice',
          schema: 'public',
          principals,
          privileges,
        }}
      />
    );
    expect(fetchDbAccess).not.toHaveBeenCalled();
    expect(screen.queryByTestId('inspector-load')).toBeNull();
    expect(screen.getByTestId('inspector-summary-read')).toBeTruthy();
    expect(screen.getByTestId('inspector-chain').textContent).toMatch(/readonly/);
  });

  it('hands the AI the resolved access, and only once asked', () => {
    const { enabled, ...rest } = useAssistant.getState().status;
    const panel = <PermissionInspector embedded={{ connectionId: 'c1', principalName: 'alice', principals, privileges }} />;
    const { rerender } = render(panel);
    expect(enabled).toBe(false);
    expect(screen.queryByTestId('inspector-explain-ai')).toBeNull();
    act(() => useAssistant.setState({ status: { ...rest, enabled: true, connectionIds: ['c1'] } }));
    rerender(panel);
    expect(useAssistant.getState().asked).toBeNull();
    fireEvent.click(screen.getByTestId('inspector-explain-ai'));
    expect(useAssistant.getState().asked).toMatchObject({
      connectionId: 'c1',
      report: expect.stringContaining('public.orders: SELECT through role readonly'),
    });
  });
});
