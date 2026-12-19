/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Engine credentials belong to a workspace. The cases that matter are the
 * refusals: another workspace's credential, and one stored before credentials
 * had a workspace.
 */
import { beforeAll, describe, expect, it } from 'vitest';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY = '0'.repeat(64);

import { AuthModule, type AuthUser } from '../../platform/identity/auth.service';
import type { WorkspaceScope } from '../../platform/http/scope';
import { WorkflowCredentialOwners } from './workflow-credential-owners.service';

const auth = new AuthModule();
const owners = new WorkflowCredentialOwners();

const scopeFor = async (user: AuthUser): Promise<WorkspaceScope> => ({
  userId: user.id,
  workspaceId: (await auth.inWorkspace(user, undefined)).workspace.id,
});

let alice: WorkspaceScope;
let bob: WorkspaceScope;

beforeAll(async () => {
  alice = await scopeFor(await auth.createUser('cred-alice@example.com', 'correct-horse-9', 'editor'));
  bob = await scopeFor(await auth.createUser('cred-bob@example.com', 'correct-horse-9', 'editor'));
});

const member = (scope: WorkspaceScope) => ({ userId: scope.userId, admin: false });
const exists = (...ids: string[]) => new Set(ids);

describe('who may list, use or delete an engine credential', () => {
  it('a member of the workspace it was stored in, and nobody else', async () => {
    await owners.record('alices-api-key', alice);
    expect(await owners.notUsableBy(member(bob), ['alices-api-key'], exists('alices-api-key'))).toEqual(['alices-api-key']);
    expect(await owners.notUsableBy(member(alice), ['alices-api-key'], exists('alices-api-key'))).toEqual([]);
  });

  it('keeps a credential in its workspace when it is stored again', async () => {
    await owners.record('kept-key', alice);
    await owners.record('kept-key', bob);
    expect(await owners.notUsableBy(member(bob), ['kept-key'], exists('kept-key'))).toEqual(['kept-key']);
  });

  it('leaves one stored before credentials had a workspace to install admins', async () => {
    expect(await owners.notUsableBy(member(alice), ['legacy'], exists('legacy'))).toEqual(['legacy']);
    expect(await owners.notUsableBy({ userId: alice.userId, admin: true }, ['legacy'], exists('legacy'))).toEqual([]);
  });

  it('does not refuse an id no credential has, nor a linked saved connection', async () => {
    expect(await owners.notUsableBy(member(bob), ['no-such-credential'], exists())).toEqual([]);
    // A linked connection follows the connection's own workspace rule.
    expect(await owners.notUsableBy(member(bob), ['foxschema-conn-1'], exists('foxschema-conn-1'))).toEqual([]);
  });

  it('forgets a deleted credential', async () => {
    await owners.record('gone', alice);
    await owners.forget('gone');
    expect(await owners.notUsableBy(member(alice), ['gone'], exists())).toEqual([]);
  });
});
