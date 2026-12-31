/**
 * Connection resolution, shared by every feature that touches a database.
 *
 * `resolveRef` turns a connection reference — either a saved connection id or
 * an inline dialect plus options — into concrete credentials. `loadScopedTables`
 * reads a schema through the provider for that dialect.
 *
 * Both are plain functions so a service can take them as a dependency.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildConnectionString,
  resolveAuthMethod,
  isProtectedEmbeddedDatabasePath,
  normalizeTableSchemas,
  type ConnectionModule,
  type ConnectionOptions,
  type DbObjectType,
  type TableSchema,
} from '@foxschema/db';
import { isSameConnectionTarget, type ConnectionStore } from './connection-store.service';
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

const SQLITE_HEADER = 'SQLite format 3\0';

/** The file a SQLite / DuckDB target names, or null for `:memory:` and the like. */
export function embeddedFilePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /^(?:file:)?:memory:/i.test(trimmed)) return null;
  if (/^file:/i.test(trimmed)) {
    try {
      return resolvePath(decodeURIComponent(new URL(trimmed).pathname));
    } catch {
      return resolvePath(trimmed.slice(5).split(/[?#]/)[0] ?? '');
    }
  }
  return resolvePath(trimmed);
}

/** Whether the file starts with the SQLite header (DuckDB and other files do not). */
function isSqliteFile(path: string): boolean {
  let fd: number | undefined;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- reading the header of the file the user asked to open, to refuse a Fox metadata database
    fd = openSync(path, 'r');
    const header = Buffer.alloc(16);
    return readSync(fd, header, 0, 16, 0) === 16 && header.toString('latin1') === SQLITE_HEADER;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** What the content check found: a Fox database, a user's, or a SQLite file it could not read. */
type ContentVerdict = 'internal' | 'user' | 'unreadable';

/**
 * The detection rule. A SQLite file is a Fox internal database when its schema has
 *  - a `connections` table with an `encrypted_config` column, or an `app_secrets`
 *    table — the metadata store (saved credentials, install secrets); or
 *  - a `credentials` table with `kind` and `secret` columns next to a
 *    `workflow_runs` table — the workflow engine's store.
 * Table names alone are not enough (a user's CRM may well have `connections`);
 * the column that holds Fox's ciphertext is. Whatever the file is called or
 * wherever it lives, so a copied or renamed database of another install is caught.
 *
 * Opened as `file:…?immutable=1` read-only: SQLite then takes no lock and
 * creates no `-wal` / `-shm` beside the file, so checking it changes nothing on
 * disk and works in a read-only folder. (Immutable reads the main file only; a
 * copy whose newest tables sit in an un-checkpointed `-wal` is read as of its
 * last checkpoint — the credential tables are created on first boot, long
 * before any copy.)
 */
function readFoxInternalSchema(path: string): ContentVerdict {
  let db: DatabaseSync | undefined;
  try {
    const uri = pathToFileURL(path);
    uri.searchParams.set('immutable', '1');
    db = new DatabaseSync(uri, { readOnly: true });
    const columns = (table: string) =>
      new Set(
        (db!.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((r) =>
          String(r.name).toLowerCase()
        )
      );
    const tables = new Set(
      (db.prepare("SELECT lower(name) AS name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (r) => r.name
      )
    );
    if (tables.has('app_secrets')) return 'internal';
    if (tables.has('connections') && columns('connections').has('encrypted_config')) return 'internal';
    if (tables.has('credentials') && tables.has('workflow_runs')) {
      const cols = columns('credentials');
      if (cols.has('kind') && cols.has('secret')) return 'internal';
    }
    return 'user';
  } catch {
    // It says it is SQLite but its schema cannot be read: it cannot be shown
    // not to be Fox's, so the caller refuses it (fail closed).
    return 'unreadable';
  } finally {
    try {
      db?.close();
    } catch {
      /* never opened */
    }
  }
}

/**
 * Verdicts per file, reused until the file's mtime or size changes: the guard
 * runs on every resolve. Accepted risk: a file rewritten within the same mtime
 * tick to the same size keeps its old verdict until either changes — this
 * needs write access to the server's disk, which already outranks the guard.
 */
const signatureCache = new Map<string, { mtimeMs: number; size: number; verdict: ContentVerdict }>();

/** What `rawPath` holds: `user` for anything that is not an existing SQLite file. */
function contentVerdict(rawPath: string): ContentVerdict {
  const path = embeddedFilePath(rawPath);
  if (!path) return 'user';
  let st: ReturnType<typeof statSync>;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- stat of the file the user asked to open
    st = statSync(path);
  } catch {
    return 'user'; // not created yet: a new, empty user database
  }
  if (!st.isFile()) return 'user';
  const cached = signatureCache.get(path);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.verdict;
  const verdict = isSqliteFile(path) ? readFoxInternalSchema(path) : 'user';
  if (signatureCache.size > 256) signatureCache.clear();
  signatureCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, verdict });
  return verdict;
}

/** Returns `true` when `rawPath` is an existing SQLite file carrying a Fox internal schema. */
export function isFoxInternalDatabaseFile(rawPath: string): boolean {
  return contentVerdict(rawPath) === 'internal';
}

function embeddedTargetsFromOption(option: ConnectionOptions): string[] {
  const rec = option as Record<string, unknown>;
  const candidates = [rec.database, rec.connectionString, rec.filename, rec.file];
  return candidates.filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

/**
 * Reject SQLite / DuckDB connections that target Fox Schema's own metadata or
 * workflow-engine databases — by name or configured path, and by content
 * (`isFoxInternalDatabaseFile`), so another install's copied database is refused too.
 */
export function assertSafeUserDatabasePath(dialect: string, option: ConnectionOptions): void {
  const d = dialect.trim().toLowerCase();
  if (d !== 'sqlite' && d !== 'duckdb') return;
  for (const raw of embeddedTargetsFromOption(option)) {
    const verdict = isProtectedInternalDatabasePath(raw) ? 'internal' : contentVerdict(raw);
    if (verdict === 'internal') {
      throw new ServiceError('forbidden', 'Cannot open Fox Schema internal metadata database as a user connection.');
    }
    if (verdict === 'unreadable') {
      throw new ServiceError(
        'forbidden',
        'This SQLite file could not be checked: its schema is unreadable, so Fox cannot tell it is not an internal metadata database.'
      );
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
  /**
   * Inline details that are an unsaved edit of this saved connection (the Edit
   * Credential form's Test Connection). When they leave the password blank and
   * still point at the same server, account and TLS (`isSameConnectionTarget`,
   * the rule `update()` applies), the stored password is used — server-side,
   * so it never reaches the browser. A re-targeted edit gets no password.
   */
  baseConnectionId?: string;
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
      return { dialect: resolved.dialect, option, schema: (ref.schema?.trim() || resolved.schema) ?? '' };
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
    const option = await withStoredPassword(scope, ref.dialect, ref.option, ref.baseConnectionId);
    return { dialect: ref.dialect, option, schema: ref.schema ?? '' };
  }

  /** Fill a blank password from the saved connection an edit is based on, when that is safe. */
  async function withStoredPassword(
    scope: WorkspaceScope | undefined,
    dialect: string,
    option: ConnectionOptions,
    baseConnectionId: string | undefined
  ): Promise<ConnectionOptions> {
    if (!scope || typeof baseConnectionId !== 'string' || !baseConnectionId) return option;
    if (typeof option.password === 'string' && option.password.length > 0) return option;
    if (resolveAuthMethod(dialect, option.authMethod, option.username) === 'none') return option;
    const base = await connectionStore.resolve(scope, baseConnectionId);
    const stored = base?.option.password;
    if (!base || typeof stored !== 'string' || !stored) return option;
    if (!isSameConnectionTarget(base, { dialect, option })) return option;
    // Clear the client-built string first: buildConnectionString keeps an existing one verbatim.
    const merged: ConnectionOptions = { ...option, password: stored, connectionString: undefined };
    merged.connectionString = buildConnectionString(dialect, merged);
    return merged;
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
