/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which workspace each workflow engine credential belongs to.
 *
 * Workflows are install-global — every designer sees every workflow — but a
 * credential is a secret someone in one workspace stored. Without an owner,
 * any designer on the install could list another workspace's API key and send
 * it anywhere through an HTTP step. The credential lives in the engine's own
 * database; FoxSchema records its workspace here and checks it where a
 * credential is listed or deleted and where a workflow using it is saved or
 * started — the same places the saved-connection grants are checked.
 *
 * A credential with no row predates this table. Its author is unknown, so only
 * an install admin may list, use or delete it; an admin who stores it again
 * under the same id moves it into their current workspace.
 */
import { linkedConnectionId } from '@foxschema/shared';
import { getStore } from '../../database/store';
import type { WorkspaceScope } from '../../platform/http/scope';

/** Who is asking. An install admin may use every engine credential. */
export interface CredentialCaller {
  userId: string;
  admin: boolean;
}

export class WorkflowCredentialOwners {
  /**
   * Record that `scope`'s workspace owns `credentialId`. Storing an owned
   * credential again keeps it where it is: an update does not move it.
   */
  async record(credentialId: string, scope: WorkspaceScope): Promise<void> {
    if (linkedConnectionId(credentialId)) return;
    const store = await getStore();
    const existing = await store.get<{ credential_id: string }>(
      'SELECT credential_id FROM workflow_credential_owners WHERE credential_id = ?',
      [credentialId],
    );
    if (existing) return;
    await store.run(
      'INSERT INTO workflow_credential_owners (credential_id, workspace_id, created_by, created_at) VALUES (?, ?, ?, ?)',
      [credentialId, scope.workspaceId, scope.userId, new Date().toISOString()],
    );
  }

  async forget(credentialId: string): Promise<void> {
    const store = await getStore();
    await store.run('DELETE FROM workflow_credential_owners WHERE credential_id = ?', [credentialId]);
  }

  /**
   * Of `credentialIds`, the ones `caller` may not list, use or delete: owned
   * by a workspace they are not a member of, or — unless they are an install
   * admin — stored before credentials had a workspace. `existing` is what the
   * engine holds: an id no credential has is not refused, there is nothing
   * behind it. Linked saved connections are left to the connection grants.
   */
  async notUsableBy(
    caller: CredentialCaller,
    credentialIds: readonly string[],
    existing: ReadonlySet<string>,
  ): Promise<string[]> {
    const ids = [...new Set(credentialIds)].filter((id) => !linkedConnectionId(id));
    if (caller.admin || ids.length === 0) return [];
    const store = await getStore();
    const rows = await store.all<{ credential_id: string; member: number }>(
      `SELECT o.credential_id,
              CASE WHEN EXISTS (
                SELECT 1 FROM workspace_members m WHERE m.workspace_id = o.workspace_id AND m.user_id = ?
              ) THEN 1 ELSE 0 END AS member
         FROM workflow_credential_owners o
        WHERE o.credential_id IN (${ids.map(() => '?').join(', ')})`,
      [caller.userId, ...ids],
    );
    const owned = new Map(rows.map((row) => [row.credential_id, Number(row.member) === 1]));
    return ids.filter((id) => (owned.has(id) ? !owned.get(id) : existing.has(id)));
  }
}
