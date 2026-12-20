import type { WorkspaceScope } from '../http/scope';
import { randomUUID } from 'node:crypto';
import { getStore } from '../../database/store';
import { encryptSecret, decryptSecret } from '../crypto/crypto';
import { ConnectionOptions, buildConnectionString, resolveAuthMethod, storedAuthMethod, assertWindowsAccount } from '@foxschema/db';
import { assertSafeUserDatabasePath } from './resolve';
import { ServiceError } from '../contracts/actor';

export interface SavedConnectionInput {
  name?: string;
  dialect: string;
  schema?: string;
  option: ConnectionOptions;
  /**
   * Whether to persist the password. Default (undefined) keeps the password that was
   * supplied. When explicitly `false`, the password is never stored (and cleared on an
   * update), so the user re-enters it each session.
   */
  savePassword?: boolean;
}

/** Safe-to-send connection metadata — never includes the password. */
export interface SavedConnectionSummary {
  id: string;
  name: string;
  dialect: string;
  schema?: string;
  host?: string;
  port?: number;
  database?: string;
  username?: string;
  /** How Fox authenticates: password (default), windows (NTLM), ldap (Db2 directory). */
  authMethod?: string;
  /** NTLM domain when authMethod is windows (not a secret). */
  domain?: string;
  /** MongoDB: the database that holds the user's credentials (not a secret). */
  authSource?: string;
  /** Whether a password is stored (so the edit form can reflect the checkbox). */
  hasPassword: boolean;
  /**
   * TLS settings, so the edit form sends them back unchanged (a change that
   * weakens them asks for the password again). Never the client key.
   */
  ssl?: PublicTls;
  createdAt: string;
}

/** The TLS settings that are not secret: on/off, verification, the trusted CA. */
export interface PublicTls {
  enabled: boolean;
  rejectUnauthorized?: boolean;
  ca?: string;
}

function publicTls(ssl: ConnectionOptions['ssl']): PublicTls | undefined {
  if (!ssl || typeof ssl !== 'object') return undefined;
  return {
    enabled: ssl.enabled === true,
    ...(typeof ssl.rejectUnauthorized === 'boolean' ? { rejectUnauthorized: ssl.rejectUnauthorized } : {}),
    ...(typeof ssl.ca === 'string' && ssl.ca.trim() ? { ca: ssl.ca } : {}),
  };
}

/**
 * The TLS settings to store for an edit. The client certificate and key are
 * never sent to the browser, so the edit form cannot send them back: one the
 * edit leaves out is kept from the stored connection, while it still points at
 * the same server. A value the edit does send replaces it (an empty one
 * removes it).
 */
function mergeClientIdentity(
  stored: ConnectionOptions['ssl'],
  edited: ConnectionOptions['ssl'],
  sameTarget: boolean
): ConnectionOptions['ssl'] {
  if (!edited || typeof edited !== 'object') return edited;
  const out: NonNullable<ConnectionOptions['ssl']> = { ...edited };
  for (const field of ['cert', 'key'] as const) {
    const given = edited[field];
    if (typeof given === 'string') {
      if (given.trim()) out[field] = given;
      else delete out[field];
    } else if (sameTarget && typeof stored?.[field] === 'string' && stored[field]) {
      out[field] = stored[field];
    } else {
      delete out[field];
    }
  }
  return out;
}

/**
 * Whether an edit makes the stored connection's TLS weaker: switches it off,
 * loosens certificate verification, or changes the CA it trusts. Any of these
 * lets whoever sits on the network path (or runs a host with a certificate the
 * new CA signed) receive the stored password, just as re-pointing the host
 * would. From plaintext, nothing is weaker.
 */
function tlsWeakened(before: ConnectionOptions['ssl'], after: ConnectionOptions['ssl']): boolean {
  if (before?.enabled !== true) return false;
  if (after?.enabled !== true) return true;
  if (before.rejectUnauthorized !== after.rejectUnauthorized && after.rejectUnauthorized !== true) return true;
  const ca = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return ca(before.ca) !== ca(after.ca);
}

/**
 * Whether `input` still points at the server and account `existing` was saved
 * for, over TLS at least as strong — the only case where the stored password
 * may be used with it. Shared by `update()` and by testing an unsaved edit
 * (`resolveRef` with `baseConnectionId`), so the two can never disagree.
 */
export function isSameConnectionTarget(
  existing: { dialect: string; option: ConnectionOptions },
  input: { dialect: string; option: ConnectionOptions }
): boolean {
  const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return (
    norm(existing.dialect) === norm(input.dialect) &&
    norm(existing.option.host) === norm(input.option.host) &&
    Number(existing.option.port || 0) === Number(input.option.port || 0) &&
    norm(existing.option.username) === norm(input.option.username) &&
    norm(existing.option.domain) === norm(input.option.domain) &&
    !tlsWeakened(existing.option.ssl, input.option.ssl)
  );
}

interface ConnectionRow {
  id: string;
  name: string | null;
  dialect: string;
  schema: string | null;
  encrypted_config: string;
  created_at: string;
}

/**
 * Per-user saved connections. The full option (with password) is AES-256-GCM
 * encrypted at rest and only ever decrypted server-side (`resolve`) — the
 * client receives metadata only, never the secret.
 */
export class ConnectionStore {
  /**
   * Decide what password (if any) to persist for a save, and always rebuild
   * `connectionString` from the result — the single place both create() and update()
   * go through, so the password rule can never drift between them.
   *
   * Rebuilding connectionString unconditionally is required, not optional: the client
   * builds `option.connectionString` from the form BEFORE the save intent is known, so
   * for URL-style dialects (Postgres/MySQL/MariaDB) or SQL Server's `Password=...;`
   * format it already embeds the plaintext password the caller may be opting out of.
   * If we only cleared `option.password` and left connectionString alone, the secret
   * would still be persisted inside it, defeating the opt-out entirely.
   *
   * The stale connectionString must also be discarded BEFORE rebuilding, not just
   * overwritten after: those same dialects' buildConnectionString() honors an existing
   * connectionString verbatim instead of reconstructing it from host/user/password, so
   * rebuilding "in place" would silently keep the old embedded password unchanged.
   */
  private resolvePasswordOnSave(
    dialect: string,
    option: ConnectionOptions,
    savePassword: boolean | undefined,
    existingPassword?: string
  ): ConnectionOptions {
    const resolved: ConnectionOptions = { ...option, connectionString: undefined };
    const incoming =
      typeof resolved.password === 'string' && resolved.password.length > 0
        ? resolved.password
        : undefined;
    if (savePassword === false) {
      resolved.password = undefined; // user opted out — never persist a secret
    } else if (incoming) {
      resolved.password = incoming;
    } else if (existingPassword) {
      // Edit omitted / blank password — keep the stored secret.
      resolved.password = existingPassword;
    } else {
      resolved.password = undefined; // treat "" like missing so hasPassword stays accurate
    }
    const authMethod = resolveAuthMethod(dialect, resolved.authMethod, resolved.username);
    resolved.authMethod = storedAuthMethod(dialect, authMethod);
    // No password means none is sent: a stored one would sign in anyway.
    if (authMethod === 'none') resolved.password = undefined;
    if (authMethod !== 'windows') resolved.domain = undefined;
    else if (typeof resolved.domain === 'string') resolved.domain = resolved.domain.trim() || undefined;
    if (authMethod === 'windows') assertWindowsAccount(resolved.username, resolved.domain);
    resolved.connectionString = buildConnectionString(dialect, resolved);
    return resolved;
  }

  private publicFields(opt: ConnectionOptions): Pick<
    SavedConnectionSummary,
    'host' | 'port' | 'database' | 'username' | 'authMethod' | 'domain' | 'authSource' | 'hasPassword' | 'ssl'
  > {
    const stored = typeof opt.authMethod === 'string' ? opt.authMethod.trim().toLowerCase() : '';
    return {
      host: opt.host,
      port: opt.port,
      database: opt.database,
      username: opt.username,
      // Password is stored only where No password is the alternative (Redis, MongoDB).
      authMethod: stored === 'windows' || stored === 'ldap' || stored === 'none' || stored === 'password' ? stored : undefined,
      domain: typeof opt.domain === 'string' && opt.domain.trim() ? opt.domain.trim() : undefined,
      ...(typeof opt.authSource === 'string' && opt.authSource.trim() ? { authSource: opt.authSource.trim() } : {}),
      hasPassword: typeof opt.password === 'string' && opt.password.length > 0,
      ...(publicTls(opt.ssl) ? { ssl: publicTls(opt.ssl) } : {}),
    };
  }

  private toSummary(row: ConnectionRow): SavedConnectionSummary {
    let fields: ReturnType<ConnectionStore['publicFields']> = {
      hasPassword: false,
    };
    try {
      const opt = JSON.parse(decryptSecret(row.encrypted_config)) as ConnectionOptions;
      fields = this.publicFields(opt);
    } catch {
      /* unreadable (key rotated?) — show metadata without connection fields */
    }
    return {
      id: row.id,
      name: row.name ?? '',
      dialect: row.dialect,
      schema: row.schema ?? undefined,
      ...fields,
      createdAt: row.created_at,
    };
  }

  async list(scope: WorkspaceScope): Promise<SavedConnectionSummary[]> {
    const store = await getStore();
    const rows = await store.all<ConnectionRow>(
      'SELECT id, name, dialect, "schema", encrypted_config, created_at FROM connections WHERE workspace_id = ? ORDER BY created_at DESC',
      [scope.workspaceId]
    );
    return rows.map((r) => this.toSummary(r));
  }

  async create(scope: WorkspaceScope, input: SavedConnectionInput): Promise<SavedConnectionSummary> {
    assertSafeUserDatabasePath(input.dialect, input.option);
    const store = await getStore();
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const option = this.resolvePasswordOnSave(input.dialect, input.option, input.savePassword);
    await store.run(
      'INSERT INTO connections (id, user_id, workspace_id, name, dialect, "schema", encrypted_config, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, scope.userId, scope.workspaceId, input.name ?? null, input.dialect, input.schema ?? null, encryptSecret(JSON.stringify(option)), createdAt]
    );
    return {
      id,
      name: input.name ?? '',
      dialect: input.dialect,
      schema: input.schema,
      ...this.publicFields(option),
      createdAt,
    };
  }

  /** Decrypted config for server-side use (connect/compare). Never sent to the client. */
  async resolve(
    scope: WorkspaceScope,
    id: string
  ): Promise<{ name: string; dialect: string; schema?: string; option: ConnectionOptions } | null> {
    const store = await getStore();
    const row = await store.get<{ name: string | null; dialect: string; schema: string | null; encrypted_config: string }>(
      'SELECT name, dialect, "schema", encrypted_config FROM connections WHERE id = ? AND workspace_id = ?',
      [id, scope.workspaceId]
    );
    if (!row) return null;
    return {
      name: row.name ?? '',
      dialect: row.dialect,
      schema: row.schema ?? undefined,
      option: JSON.parse(decryptSecret(row.encrypted_config)) as ConnectionOptions,
    };
  }

  /**
   * Update a saved connection. If the incoming option omits the password (the edit form
   * never receives it), the existing password is preserved — UNLESS the user unticked
   * "save password" (`savePassword === false`), in which case it's explicitly cleared.
   * The connection string is rebuilt so it stays valid either way.
   */
  async update(scope: WorkspaceScope, id: string, input: SavedConnectionInput): Promise<SavedConnectionSummary | null> {
    assertSafeUserDatabasePath(input.dialect, input.option);
    const store = await getStore();
    const existing = await this.resolve(scope, id);
    if (!existing) return null;

    // Never carry a stored password onto a different host, port, dialect, or account,
    // nor onto weaker TLS: otherwise a member could edit host -> attacker listener (or
    // turn TLS off / swap the trusted CA and listen on the path) and run connection/test
    // to exfiltrate the secret.
    // Fail loudly with 400 instead of silently wiping the password and saving a broken connection.
    const sameTarget = isSameConnectionTarget(existing, input);
    const incomingPassword = typeof input.option.password === 'string' ? input.option.password : '';
    const authMethod = resolveAuthMethod(input.dialect, input.option);
    if (
      !sameTarget &&
      Boolean(existing.option.password) &&
      input.savePassword !== false &&
      authMethod !== 'none' &&
      !incomingPassword
    ) {
      throw new ServiceError(
        'invalid_input',
        'Re-enter the password when changing the host, port, dialect, username, domain, or weakening the TLS settings of a saved connection.',
      );
    }
    const edited: ConnectionOptions =
      input.option.ssl === undefined
        ? input.option
        : { ...input.option, ssl: mergeClientIdentity(existing.option.ssl, input.option.ssl, sameTarget) };
    const merged = this.resolvePasswordOnSave(
      input.dialect,
      edited,
      input.savePassword,
      sameTarget ? existing.option.password : undefined
    );

    await store.run(
      'UPDATE connections SET name = ?, dialect = ?, "schema" = ?, encrypted_config = ? WHERE id = ? AND workspace_id = ?',
      [input.name ?? null, input.dialect, input.schema ?? null, encryptSecret(JSON.stringify(merged)), id, scope.workspaceId]
    );

    const row = await store.get<ConnectionRow>(
      'SELECT id, name, dialect, "schema", encrypted_config, created_at FROM connections WHERE id = ? AND workspace_id = ?',
      [id, scope.workspaceId]
    );
    return row ? this.toSummary(row) : null;
  }

  async remove(scope: WorkspaceScope, id: string): Promise<boolean> {
    const store = await getStore();
    const result = await store.run('DELETE FROM connections WHERE id = ? AND workspace_id = ?', [id, scope.workspaceId]);
    return result.changes > 0;
  }
}
