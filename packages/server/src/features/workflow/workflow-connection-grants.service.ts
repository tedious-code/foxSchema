/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which saved connections workflows may use, and on whose behalf.
 *
 * A saved connection belongs to one user and is decrypted only for that user.
 * Workflows run on a schedule with nobody signed in, so the owner grants a
 * connection explicitly. The engine can then resolve that connection — as its
 * owner, per run — and no other. Revoking the grant stops the next run.
 */
import {
  CATEGORY_PERMISSION,
  linkedConnectionId,
  permissionSatisfied,
  type Permission,
  type ResolvedWorkflowConnection,
  type WorkflowConnectionSummary,
} from '@foxschema/shared';
import { sqlStatementCategories, type SqlStatementCategory } from '@foxschema/sql';
import { getStore } from '../../database/store';
import { ConnectionStore } from '../../platform/connections/connection-store.service';
import { ServiceError } from '../../platform/contracts/actor';
import type { WorkspaceScope } from '../../platform/http/scope';
import type { SqlUse } from './engine-routes';
import { RbacModule, toAppRole } from '../../platform/authorization/rbac.service';
import { AuthModule, type AuthUser } from '../../platform/identity/auth.service';

/** A saved connection as the engine receives it, with what its lender may run through it. */
export type LentWorkflowConnection = ResolvedWorkflowConnection & {
  /** The statement kinds the lender may run in the SQL editor of the connection's workspace. */
  sqlCategories: SqlStatementCategory[];
};

const WRITE_CATEGORIES = ['dml', 'ddl', 'grant'] as const;
const SQL_CATEGORY_ORDER: readonly SqlStatementCategory[] = ['read', ...WRITE_CATEGORIES];
/** Where an insert sink creates its table before inserting (`ensureAutoTable` in the engine). */
const AUTO_TABLE_DIALECTS = new Set(['sqlite', 'postgres']);

/**
 * The statement kinds a holder of `permissions` may run in the SQL editor:
 * none without `editor.run`, then reads, plus each write kind whose
 * permission is held — the same CATEGORY_PERMISSION map the editor's
 * execute gate asks for.
 */
export function sqlCategoriesOf(permissions: Iterable<Permission>): SqlStatementCategory[] {
  const held = new Set(permissions);
  if (!permissionSatisfied(held, 'editor.run')) return [];
  return ['read', ...WRITE_CATEGORIES.filter((category) => permissionSatisfied(held, CATEGORY_PERMISSION[category]!))];
}

/**
 * What `userId` may run in the SQL editor of `workspaceId`, as statement
 * kinds: the permissions a request of theirs in that workspace would carry
 * (AuthModule.inWorkspace). Nothing for an unknown or deactivated account, or
 * one that is no longer a member.
 */
export async function sqlCategoriesIn(userId: string, workspaceId: string): Promise<SqlStatementCategory[]> {
  const store = await getStore();
  const row = await store.get<{ id: string; email: string; app_role: string | null; active: number | null }>(
    'SELECT id, email, app_role, active FROM users WHERE id = ?',
    [userId],
  );
  if (!row || (row.active !== null && row.active !== undefined && Number(row.active) === 0)) return [];
  const role = toAppRole(row.app_role);
  const user: AuthUser = {
    id: row.id,
    email: row.email,
    onboardingCompleted: true,
    role,
    permissions: await new RbacModule().permissionsForRole(role),
  };
  try {
    const { permissions } = await new AuthModule().inWorkspace(user, workspaceId);
    return sqlCategoriesOf(permissions);
  } catch (error) {
    if (error instanceof ServiceError) return [];
    throw error;
  }
}

export class WorkflowConnectionGrants {
  constructor(
    private readonly connections: Pick<ConnectionStore, 'list' | 'resolve'> = new ConnectionStore(),
  ) {}

  /** The workspace's saved connections, each marked with whether the caller lets workflows use it. */
  async list(scope: WorkspaceScope): Promise<WorkflowConnectionSummary[]> {
    const store = await getStore();
    const [saved, rows] = await Promise.all([
      this.connections.list(scope),
      store.all<{ connection_id: string }>(
        'SELECT connection_id FROM workflow_connection_grants WHERE user_id = ?',
        [scope.userId],
      ),
    ]);
    const granted = new Set(rows.map((row) => row.connection_id));
    return saved.map((connection) => ({
      id: connection.id,
      name: connection.name,
      dialect: connection.dialect,
      ...(connection.schema ? { schema: connection.schema } : {}),
      ...(connection.host ? { host: connection.host } : {}),
      ...(connection.database ? { database: connection.database } : {}),
      ...(connection.username ? { username: connection.username } : {}),
      ...(connection.authMethod ? { authMethod: connection.authMethod } : {}),
      hasPassword: connection.hasPassword,
      granted: granted.has(connection.id),
    }));
  }

  /**
   * Grant the connection and resolve with its name — undefined when it is not
   * the caller's, so there is nothing of theirs to grant.
   */
  async grant(scope: WorkspaceScope, connectionId: string): Promise<string | undefined> {
    const userId = scope.userId;
    const connection = await this.connections.resolve(scope, connectionId);
    if (!connection) return undefined;
    const store = await getStore();
    await store.upsert(
      'workflow_connection_grants',
      ['connection_id'],
      { connection_id: connectionId, user_id: userId, created_at: new Date().toISOString() },
      ['user_id', 'created_at'],
    );
    return connection.name;
  }

  async revoke(userId: string, connectionId: string): Promise<boolean> {
    const store = await getStore();
    const result = await store.run(
      'DELETE FROM workflow_connection_grants WHERE connection_id = ? AND user_id = ?',
      [connectionId, userId],
    );
    return result.changes > 0;
  }

  /**
   * Of `connectionIds`, the saved connections `userId` may not put in a
   * workflow: ones in a workspace they are not a member of.
   *
   * The engine has no owner or workspace of its own — every designer on the
   * install sees every workflow — so FoxSchema checks this where a workflow
   * that uses a connection is saved or run. Without it, linking a connection
   * lent it to every designer on the install, any workspace. An id no
   * connection has is not refused here: there is nothing behind it to reach.
   */
  async notUsableBy(userId: string, connectionIds: readonly string[]): Promise<string[]> {
    if (connectionIds.length === 0) return [];
    const store = await getStore();
    const rows = await store.all<{ id: string }>(
      `SELECT c.id FROM connections c
       WHERE c.id IN (${connectionIds.map(() => '?').join(', ')})
         AND NOT EXISTS (
           SELECT 1 FROM workspace_members m WHERE m.workspace_id = c.workspace_id AND m.user_id = ?
         )`,
      [...connectionIds, userId],
    );
    return rows.map((row) => row.id);
  }

  /**
   * Of the SQL a workflow runs through saved connections (`sqlUseIn`), what
   * `userId` may not run themselves, per connection: the statement kinds
   * their role in the connection's workspace lacks, read with the
   * connection's dialect by the SQL editor's classifier.
   *
   * Checked where a workflow is saved or started. The engine enforces the
   * lender's own kinds on every statement at run time; this stops a member
   * whose role cannot write from making a workflow write through a
   * connection someone else lent. An id no connection has is skipped, as in
   * {@link notUsableBy}.
   */
  async sqlNotAllowedFor(
    userId: string,
    uses: ReadonlyMap<string, SqlUse>,
  ): Promise<Array<{ connectionId: string; missing: SqlStatementCategory[] }>> {
    const refused: Array<{ connectionId: string; missing: SqlStatementCategory[] }> = [];
    if (uses.size === 0) return refused;
    const store = await getStore();
    for (const [connectionId, use] of uses) {
      const connection = await store.get<{ workspace_id: string; dialect: string }>(
        'SELECT workspace_id, dialect FROM connections WHERE id = ?',
        [connectionId],
      );
      if (!connection) continue;
      const needed = new Set<SqlStatementCategory>(use.kinds);
      for (const sql of use.statements) {
        for (const category of sqlStatementCategories(sql, connection.dialect)) needed.add(category);
      }
      if (use.autoTable && AUTO_TABLE_DIALECTS.has(connection.dialect.trim().toLowerCase())) needed.add('ddl');
      if (needed.size === 0) continue;
      const allowed = await sqlCategoriesIn(userId, connection.workspace_id);
      const missing = SQL_CATEGORY_ORDER.filter((category) => needed.has(category) && !allowed.includes(category));
      if (missing.length > 0) refused.push({ connectionId, missing });
    }
    return refused;
  }

  /**
   * The decrypted connection together with its workspace scope, when granted
   * and its owner is still a member of that workspace.
   */
  async resolveForEngineWithScope(
    connectionId: string,
  ): Promise<(LentWorkflowConnection & { scope: WorkspaceScope }) | undefined> {
    const rawId = linkedConnectionId(connectionId) ?? connectionId;
    const store = await getStore();
    // The granter must still be a member of the connection's workspace: one
    // who left (or was removed) no longer lends it to workflows.
    const grant = await store.get<{ user_id: string; workspace_id: string }>(
      `SELECT g.user_id, c.workspace_id
       FROM workflow_connection_grants g
       JOIN connections c ON c.id = g.connection_id
       JOIN workspace_members m ON m.workspace_id = c.workspace_id AND m.user_id = g.user_id
       WHERE g.connection_id = ?`,
      [rawId],
    );
    if (!grant) return undefined;
    const scope: WorkspaceScope = { userId: grant.user_id, workspaceId: grant.workspace_id };
    const resolved = await this.connections.resolve(scope, rawId);
    if (!resolved) return undefined;
    return {
      scope,
      dialect: resolved.dialect,
      ...(resolved.schema ? { schema: resolved.schema } : {}),
      option: { ...resolved.option } as Record<string, unknown>,
      // Per run, so a lender demoted or deactivated since the grant lends less.
      sqlCategories: await sqlCategoriesIn(scope.userId, scope.workspaceId),
    };
  }

  /**
   * The decrypted connection, when it is granted and its owner still has it.
   * Only the engine's token-guarded route calls this.
   */
  async resolveForEngine(connectionId: string): Promise<LentWorkflowConnection | undefined> {
    const resolved = await this.resolveForEngineWithScope(connectionId);
    if (!resolved) return undefined;
    return {
      dialect: resolved.dialect,
      ...(resolved.schema ? { schema: resolved.schema } : {}),
      option: resolved.option,
      sqlCategories: resolved.sqlCategories,
    };
  }
}
