/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Route permission guards respect workspace-role scoping for admins too: an
 * admin acting in a workspace as a viewer or editor is held to its resolved
 * `req.permissions` instead of bypassing checks unconditionally.
 */
import { describe, expect, it } from 'vitest';
import type { Permission } from '@foxschema/shared';
import type { AuthedRequest } from '../http/types';
import { fakeReply } from '../http/route-doubles';
import { denyUnless, denyUnlessAny } from './rbac.guard';

function reqOf(overrides: Partial<AuthedRequest>): AuthedRequest {
  return {
    userId: 'u1',
    appRole: 'admin',
    permissions: new Set<Permission>(),
    ...overrides,
  } as AuthedRequest;
}

describe('rbac.guard admin workspace-role scoping', () => {
  it('denies workspace write permissions when an admin has workspaceRole viewer', () => {
    const req = reqOf({
      appRole: 'admin',
      workspaceRole: 'viewer',
      permissions: new Set<Permission>(['schema.browse', 'editor.run', 'admin.users', 'admin.drivers']),
    });

    for (const perm of ['editor.ddl', 'schema.migrate'] as const) {
      const { reply, sent } = fakeReply();
      expect(denyUnless(req, reply, perm), perm).toBe(true);
      expect(sent.status, perm).toBe(403);
      expect(sent.body.missing, perm).toEqual([perm]);
    }

    const anyReply = fakeReply();
    expect(denyUnlessAny(req, anyReply.reply, 'editor.ddl', 'schema.migrate')).toBe(true);
    expect(anyReply.sent.status).toBe(403);
  });

  it('still allows install-level admin permissions via req.permissions when workspaceRole is viewer', () => {
    const req = reqOf({
      appRole: 'admin',
      workspaceRole: 'viewer',
      permissions: new Set<Permission>(['schema.browse', 'admin.users', 'admin.drivers']),
    });

    for (const perm of ['admin.users', 'admin.drivers'] as const) {
      const { reply } = fakeReply();
      expect(denyUnless(req, reply, perm), perm).toBe(false);
    }

    const anyReply = fakeReply();
    expect(denyUnlessAny(req, anyReply.reply, 'editor.ddl', 'admin.drivers')).toBe(false);
  });

  it('keeps full admin bypass when workspaceRole is owner or omitted', () => {
    for (const workspaceRole of ['owner', undefined] as const) {
      const req = reqOf({
        appRole: 'admin',
        workspaceRole,
        permissions: new Set<Permission>(),
      });
      const { reply } = fakeReply();
      expect(denyUnless(req, reply, 'editor.ddl', 'schema.migrate'), String(workspaceRole)).toBe(false);
      const anyReply = fakeReply();
      expect(denyUnlessAny(req, anyReply.reply, 'editor.ddl', 'schema.migrate'), String(workspaceRole)).toBe(false);
    }
  });
});
