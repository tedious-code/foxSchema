/**
 * Connection resolution, shared by every feature that touches a database.
 *
 * `resolveRef` turns a connection reference — either a saved connection id or
 * an inline dialect plus options — into concrete credentials. `loadScopedTables`
 * reads a schema through the provider for that dialect.
 *
 * Both are plain functions so a service can take them as a dependency.
 */
import { fileURLToPath } from 'node:url';
import {
  buildConnectionString,
  isProtectedEmbeddedDatabasePath,
  normalizeTableSchemas,
  type ConnectionModule,
  type ConnectionOptions,
  type DbObjectType,
  type TableSchema,
} from '@foxschema/db';
import type { ConnectionStore } from './connection-store.service';
import { ServiceError } from '../contracts/actor';
import { INLINE_CONNECTION_REFUSED } from '../authorization/connection-access';
import type { WorkspaceScope } from '../http/scope';
import { getMetadataDbConfig } from '../../database/config';

const DEFAULT_METADATA_DB_PATH = fileURLToPath(new URL('../../database/foxschema.db', import.meta.url));

/**
 * Returns `true` when `rawPath` refers to Fox Schema's own metadata database,
 * workflow-engine database, or local encryption key file — directly, via
 * `file:` URI, companion `-wal`/`-shm`/`-journal` path, symlink, or hard link.
 */
export function isProtectedInternalDatabasePath(rawPath: string): boolean {
  const cfg = getMetadataDbConfig();
  return isProtectedEmbeddedDatabasePath(rawPath, [
    DEFAULT_METADATA_DB_PATH,
    cfg.path,
    process.env.FOXFLOW_DB_PATH,
  ]);
}

function embeddedTargetsFromOption(option: ConnectionOptions): string[] {
  const rec = option as Record<string, unknown>;
  const candidates = [rec.database, rec.connectionString, rec.filename, rec.file];
  return candidates.filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

/** Reject SQLite / DuckDB connections that target Fox Schema's own metadata or workflow-engine databases. */
export function assertSafeUserDatabasePath(dialect: string, option: ConnectionOptions): void {
  const d = dialect.trim().toLowerCase();
  if (d !== 'sqlite' && d !== 'duckdb') return;
  for (const raw of embeddedTargetsFromOption(option)) {
    if (isProtectedInternalDatabasePath(raw)) {
      throw new ServiceError('forbidden', 'Cannot open Fox Schema internal metadata database as a user connection.');
    }
  }
}

/**
 * A connection reference: either a saved connection (resolved server-side so the
 * password never leaves the server) or an inline ad-hoc option.
 */
export interface ConnectionRef {
  connectionId?: string;
  dialect?: string;
  option?: ConnectionOptions;
  schema?: string;
  /**
   * Session password for a saved connection that was stored WITHOUT its password
   * ("save password" unticked). Supplied per-use, merged into the resolved option,
   * never persisted.
   */
  password?: string;
}

export interface ResolvedConnection {
  dialect: string;
  option: ConnectionOptions;
  schema: string;
}

export interface ScopedTables {
  tables: TableSchema[];
  warnings: string[];
}

export interface ConnectionResolver {
  resolveRef(scope: WorkspaceScope | undefined, ref: ConnectionRef): Promise<ResolvedConnection>;
  loadScopedTables(
    dialect: string,
    option: ConnectionOptions,
    schema: string,
    scope: DbObjectType[]
  ): Promise<ScopedTables>;
}

export function makeConnectionResolver(
  connectionModule: ConnectionModule,
  connectionStore: ConnectionStore
): ConnectionResolver {
  /** Resolve a ConnectionRef to concrete credentials (decrypting a saved one). */
  async function resolveRef(
    scope: WorkspaceScope | undefined,
    ref: ConnectionRef
  ): Promise<ResolvedConnection> {
    if (ref.connectionId) {
      if (!scope) {
        throw new ServiceError('unauthenticated', 'Sign in to use a saved connection');
      }
      const resolved = await connectionStore.resolve(scope, ref.connectionId);
      if (!resolved) throw new ServiceError('not_found', 'Saved connection not found');
      // Merge a per-session password for connections saved without one, and rebuild the
      // connection string so the driver picks it up. connectionString must be cleared
      // before rebuilding — several dialects' buildConnectionString() honors an existing
      // connectionString verbatim instead of reconstructing it from the fields, which
      // would silently keep the stored (passwordless) string and ignore the merge.
      let option = resolved.option;
      if (ref.password && !option.password) {
        option = { ...option, password: ref.password, connectionString: undefined };
        option.connectionString = buildConnectionString(resolved.dialect, option);
      }
      assertSafeUserDatabasePath(resolved.dialect, option);
      return { dialect: resolved.dialect, option, schema: ref.schema ?? resolved.schema ?? '' };
    }
    if (!ref.dialect || !ref.option) {
      throw new ServiceError(
        'invalid_input',
        'A connectionId or (dialect + option) is required'
      );
    }
    // Inline details point the server at any host and port. Only a caller who
    // may save a connection may do that; the rest use the saved ones they have.
    if (scope?.inlineConnections !== true) {
      throw new ServiceError('forbidden', INLINE_CONNECTION_REFUSED);
    }
    assertSafeUserDatabasePath(ref.dialect, ref.option);
    return { dialect: ref.dialect, option: ref.option, schema: ref.schema ?? '' };
  }

  async function loadScopedTables(
    dialect: string,
    option: ConnectionOptions,
    schema: string,
    scope: DbObjectType[]
  ): Promise<ScopedTables> {
    const provider = connectionModule.getProvider(dialect);
    if (!provider.getTables) {
      throw new ServiceError(
        'invalid_input',
        `Provider for dialect "${dialect}" does not support table listing`
      );
    }
    let tables = await provider.getTables(option, schema);
    const warnings: string[] = [];

    // Roles are server-global and need their own (privilege-gated) read. Only
    // fetch them when the user selected the Roles scope, and never let a
    // permission error abort the whole comparison — getRoles degrades to a warning.
    const wantRoles = !scope?.length || scope.includes('ROLE');
    if (wantRoles && provider.getRoles) {
      const { roles, warning } = await provider.getRoles(option, schema);
      tables = tables.concat(roles);
      if (warning) warnings.push(warning);
    }

    const scoped = scope?.length ? tables.filter((t) => scope.includes(t.objectType)) : tables;
    // Upgrade path: older providers / cached shapes may omit FK referencedColumns.
    return { tables: normalizeTableSchemas(scoped), warnings };
  }

  return { resolveRef, loadScopedTables };
}
