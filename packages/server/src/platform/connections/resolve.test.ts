import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY = '0'.repeat(64);

import type { ConnectionModule, ConnectionOptions } from '@foxschema/db';
import { AuthModule, type AuthUser } from '../identity/auth.service';
import type { WorkspaceScope } from '../http/scope';
import { ConnectionStore } from './connection-store.service';
import { assertSafeUserDatabasePath, makeConnectionResolver } from './resolve';
import { SqliteStore } from '../../database/stores/sqlite.store';
import { runMigrations } from '../../database/schema';

const auth = new AuthModule();
const store = new ConnectionStore();
const { resolveRef } = makeConnectionResolver({} as ConnectionModule, store);

const scopeFor = async (user: AuthUser): Promise<WorkspaceScope> => ({
  userId: user.id,
  workspaceId: (await auth.inWorkspace(user, undefined)).workspace.id,
  inlineConnections: true,
});

let alice: WorkspaceScope;
let bob: WorkspaceScope;
let savedId: string;

const saved: ConnectionOptions = {
  host: 'db.example.com',
  port: 5432,
  database: 'prod',
  username: 'admin',
  password: 'stored-secret',
  ssl: { enabled: true, rejectUnauthorized: true },
};

beforeAll(async () => {
  alice = await scopeFor(await auth.createUser('alice-resolve@example.com', 'correct-horse-9', 'viewer'));
  bob = await scopeFor(await auth.createUser('bob-resolve@example.com', 'correct-horse-9', 'viewer'));
  savedId = (await store.create(alice, { name: 'prod', dialect: 'postgres', option: saved })).id;
});

/** What the Edit Credential form sends: the edited fields, never the stored password. */
const edited = (over: Partial<ConnectionOptions> = {}): ConnectionOptions => {
  const { password: _omit, ...rest } = saved;
  return { ...rest, password: '', connectionString: 'postgresql://admin@db.example.com:5432/prod', ...over };
};

describe('resolveRef with baseConnectionId (testing an edit of a saved connection)', () => {
  it('uses the stored password when the edit leaves it blank and still points at the same server', async () => {
    const r = await resolveRef(alice, { dialect: 'postgres', option: edited({ database: 'other' }), baseConnectionId: savedId });
    expect(r.option.password).toBe('stored-secret');
    expect(r.option.database).toBe('other');
    expect(r.option.connectionString).toContain('stored-secret');
    expect(r.option.connectionString).toContain('/other');
  });

  it('keeps a password the edit typed instead of the stored one', async () => {
    const r = await resolveRef(alice, { dialect: 'postgres', option: edited({ password: 'typed' }), baseConnectionId: savedId });
    expect(r.option.password).toBe('typed');
  });

  it('never carries the stored password to a changed host, port, user, dialect or weaker TLS', async () => {
    const retargets: Array<[string, Partial<ConnectionOptions>]> = [
      ['host', { host: 'attacker.example.com' }],
      ['port', { port: 6543 }],
      ['username', { username: 'someone' }],
      ['tls off', { ssl: { enabled: false } }],
      ['tls unverified', { ssl: { enabled: true, rejectUnauthorized: false } }],
    ];
    for (const [label, over] of retargets) {
      const r = await resolveRef(alice, { dialect: 'postgres', option: edited(over), baseConnectionId: savedId });
      expect(r.option.password || undefined, label).toBeUndefined();
      expect(String(r.option.connectionString ?? ''), label).not.toContain('stored-secret');
    }
    const asCockroach = await resolveRef(alice, { dialect: 'cockroachdb', option: edited(), baseConnectionId: savedId });
    expect(asCockroach.option.password || undefined).toBeUndefined();
  });

  it('ignores a saved connection from another workspace', async () => {
    const r = await resolveRef(bob, { dialect: 'postgres', option: edited(), baseConnectionId: savedId });
    expect(r.option.password || undefined).toBeUndefined();
  });

  it('still refuses inline details to a caller who may not send them', async () => {
    await expect(
      resolveRef({ ...alice, inlineConnections: false }, { dialect: 'postgres', option: edited(), baseConnectionId: savedId })
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('assertSafeUserDatabasePath recognises a Fox metadata database by its content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fox-guard-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** A real metadata database, as another install would leave it, under a harmless name. */
  async function copiedMetadataDb(name: string): Promise<string> {
    const path = join(dir, name);
    const store = new SqliteStore(path);
    await store.init();
    await runMigrations(store);
    await store.close();
    return path;
  }

  const refused = (dialect: string, option: ConnectionOptions) => () => assertSafeUserDatabasePath(dialect, option);

  it('refuses a copied or renamed metadata database of another install, however it is named or addressed', async () => {
    const path = await copiedMetadataDb('reports-2026.sqlite');
    for (const [dialect, option] of [
      ['sqlite', { database: path }],
      ['sqlite', { database: `file:${path}?mode=ro` }],
      ['duckdb', { database: path }],
      ['sqlite', { connectionString: path }],
    ] as Array<[string, ConnectionOptions]>) {
      expect(refused(dialect, option), JSON.stringify(option)).toThrow(/internal metadata database/);
    }
  });

  it('refuses a workflow-engine database by its tables', () => {
    const path = join(dir, 'runs.db');
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE credentials (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, secret TEXT NOT NULL,
               created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
             CREATE TABLE workflow_runs (id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL);`);
    db.close();
    expect(refused('sqlite', { database: path })).toThrow(/internal metadata database/);
  });

  it('checks a WAL-mode file without creating -wal / -shm files next to it', () => {
    const path = join(dir, 'wal-mode.db');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);');
    db.close(); // the last close checkpoints and removes the companions
    expect(existsSync(`${path}-wal`) || existsSync(`${path}-shm`)).toBe(false);
    expect(refused('sqlite', { database: path })).not.toThrow();
    expect(existsSync(`${path}-wal`), '-wal created').toBe(false);
    expect(existsSync(`${path}-shm`), '-shm created').toBe(false);
  });

  it('refuses a file with the SQLite header whose schema cannot be read (fails closed)', () => {
    const path = join(dir, 'damaged.db');
    writeFileSync(path, Buffer.concat([Buffer.from('SQLite format 3\0', 'latin1'), Buffer.alloc(4096, 0xff)]));
    expect(refused('sqlite', { database: path })).toThrow(/could not be checked/);
  });

  it('keeps ordinary user SQLite / DuckDB files working, including ones with look-alike table names', () => {
    const own = join(dir, 'crm.db');
    const db = new DatabaseSync(own);
    db.exec(`CREATE TABLE connections (id INTEGER PRIMARY KEY, host TEXT, created_at TEXT);
             CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
             CREATE TABLE credentials (id INTEGER PRIMARY KEY, secret TEXT);`);
    db.close();
    const notSqlite = join(dir, 'analytics.duckdb');
    writeFileSync(notSqlite, Buffer.alloc(8192, 1));
    for (const [dialect, option] of [
      ['sqlite', { database: own }],
      ['duckdb', { database: notSqlite }],
      ['sqlite', { database: join(dir, 'not-created-yet.db') }],
      ['sqlite', { database: ':memory:' }],
      ['postgres', { database: own }],
    ] as Array<[string, ConnectionOptions]>) {
      expect(refused(dialect, option), JSON.stringify(option)).not.toThrow();
    }
  });
});
