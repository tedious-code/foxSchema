/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `actorOf(req).can()` matches `rbac.guard.ts`: an admin scoped down to a
 * viewer/editor workspace role checks `req.permissions` instead of bypassing.
 */
import { describe, expect, it } from 'vitest';
import type { Permission } from '@foxschema/shared';
import type { AuthedRequest } from './types';
import { actorOf } from './actor-of';

function reqOf(overrides: Partial<AuthedRequest>): AuthedRequest {
  return {
    userId: 'u1',
    appRole: 'admin',
    permissions: new Set<Permission>(),
    ...overrides,
  } as AuthedRequest;
}

describe('actorOf admin workspace-role scoping', () => {
  it('denies editor.ddl and schema.migrate when admin has workspaceRole viewer while allowing install permissions', () => {
    const actor = actorOf(
      reqOf({
        appRole: 'admin',
        workspaceRole: 'viewer',
        permissions: new Set<Permission>(['schema.browse', 'editor.run', 'admin.users', 'admin.drivers']),
      })
    );
    expect(actor.can('editor.ddl')).toBe(false);
    expect(actor.can('schema.migrate')).toBe(false);
    expect(actor.can('schema.browse')).toBe(true);
    expect(actor.can('admin.users')).toBe(true);
    expect(actor.can('admin.drivers')).toBe(true);
  });

  it('keeps full access for admin when workspaceRole is owner or omitted', () => {
    for (const workspaceRole of ['owner', undefined] as const) {
      const actor = actorOf(
        reqOf({
          appRole: 'admin',
          workspaceRole,
          permissions: new Set<Permission>(),
        })
      );
      expect(actor.can('editor.ddl'), String(workspaceRole)).toBe(true);
      expect(actor.can('schema.migrate'), String(workspaceRole)).toBe(true);
      expect(actor.can('admin.users'), String(workspaceRole)).toBe(true);
    }
  });
});
