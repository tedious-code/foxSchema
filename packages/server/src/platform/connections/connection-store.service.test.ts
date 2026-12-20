import { describe, it, expect, beforeAll } from 'vitest';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY = '0'.repeat(64);

import { AuthModule, type AuthUser } from '../identity/auth.service';
import type { WorkspaceScope } from '../http/scope';
import { ConnectionStore } from './connection-store.service';
import { getStore } from '../../database/store';
import { buildConnectionString } from '@foxschema/db';

const auth = new AuthModule();

/** The account's own workspace, which its rows now belong to. */
const scopeFor = async (user: AuthUser): Promise<WorkspaceScope> => ({
  userId: user.id,
  workspaceId: (await auth.inWorkspace(user, undefined)).workspace.id,
});
const store = new ConnectionStore();

let alice: WorkspaceScope;
let bob: WorkspaceScope;

beforeAll(async () => {
  alice = await scopeFor(await auth.createUser('alice@example.com', 'correct-horse-9', 'viewer'));
  bob = await scopeFor(await auth.createUser('bob@example.com', 'correct-horse-9', 'viewer'));
});

const sample = {
  name: 'prod',
  dialect: 'db2',
  schema: 'CARTER',
  option: { host: 'db.example.com', database: 'PRODDB', username: 'admin', password: 'super-secret' },
};

describe('ConnectionStore', () => {
  it('creates and lists a connection without exposing the password', async () => {
    await store.create(alice, sample);
    const list = await store.list(alice);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'prod', dialect: 'db2', host: 'db.example.com', database: 'PRODDB' });
    // summary must NOT carry credentials
    expect(JSON.stringify(list[0])).not.toContain('super-secret');
  });

  it('resolve() returns the decrypted option for server-side use', async () => {
    const id = (await store.create(alice, sample)).id;
    const resolved = await store.resolve(alice, id);
    expect(resolved?.option.password).toBe('super-secret');
    expect(resolved?.dialect).toBe('db2');
  });

  it('isolates connections per user', async () => {
    const id = (await store.create(alice, sample)).id;
    expect(await store.resolve(bob, id)).toBeNull(); // can't read another user's
    expect(await store.remove(bob, id)).toBe(false); // can't delete another user's
    expect(await store.resolve(alice, id)).not.toBeNull(); // owner still can
  });

  it('removes a connection', async () => {
    const id = (await store.create(alice, sample)).id;
    expect(await store.remove(alice, id)).toBe(true);
    expect(await store.resolve(alice, id)).toBeNull();
  });

  it('stores the config encrypted at rest (not plaintext)', async () => {
    await store.create(bob, sample);
    // peek at the raw column — the password must not appear in cleartext
    const db = await getStore();
    const rows = await db.all<{ encrypted_config: string }>('SELECT encrypted_config FROM connections');
    for (const r of rows) expect(r.encrypted_config).not.toContain('super-secret');
  });

  it('does not persist the password when savePassword is false', async () => {
    const created = await store.create(alice, { ...sample, savePassword: false });
    expect(created.hasPassword).toBe(false);
    const resolved = await store.resolve(alice, created.id);
    expect(resolved?.option.password).toBeUndefined();
    // other fields still saved
    expect(resolved?.option.host).toBe('db.example.com');
  });

  it('Redis: No password sends none, and an explicit Password is kept so a run asks for it', async () => {
    const redis = { name: 'cache', dialect: 'redis', schema: '0', option: { host: 'cache.local', port: 6379 } };
    // No password: a stale password in the edit is not kept, so none is sent.
    const open = await store.create(alice, { ...redis, option: { ...redis.option, authMethod: 'none', password: 'left-over' } });
    expect(open).toMatchObject({ authMethod: 'none', hasPassword: false });
    expect((await store.resolve(alice, open.id))?.option.password).toBeUndefined();
    // Password with no username (requirepass), saved without it: stored as Password,
    // so the summary tells the editor to ask for it.
    const guarded = await store.create(alice, { ...redis, savePassword: false, option: { ...redis.option, authMethod: 'password', password: 'pw' } });
    expect(guarded).toMatchObject({ authMethod: 'password', hasPassword: false });
    // Saved before the choice existed (nothing stored, no username): No password.
    const legacy = await store.create(alice, redis);
    expect(legacy.authMethod).toBe('none');
  });

  it('reports hasPassword true when the password is stored', async () => {
    const created = await store.create(alice, { ...sample, savePassword: true });
    expect(created.hasPassword).toBe(true);
  });

  it('update() preserves the existing password when the edit omits it', async () => {
    const id = (await store.create(alice, sample)).id;
    await store.update(alice, id, { ...sample, option: { ...sample.option, password: undefined } });
    expect((await store.resolve(alice, id))?.option.password).toBe('super-secret');
  });

  it('update() preserves the existing password when the edit sends an empty password string', async () => {
    // ConnectionModal leaves the password field blank when a secret is already stored
    // ("•••••••• (saved)"). That must not wipe the encrypted password on save.
    const id = (await store.create(alice, { ...sample, savePassword: true })).id;
    await store.update(alice, id, {
      ...sample,
      option: { ...sample.option, password: '' },
      savePassword: true,
    });
    expect((await store.resolve(alice, id))?.option.password).toBe('super-secret');
    expect((await store.list(alice)).find((c) => c.id === id)?.hasPassword).toBe(true);
  });

  it('update() clears the stored password when savePassword is false', async () => {
    const id = (await store.create(alice, sample)).id;
    const updated = await store.update(alice, id, { ...sample, option: { ...sample.option, password: undefined }, savePassword: false });
    expect(updated?.hasPassword).toBe(false);
    expect((await store.resolve(alice, id))?.option.password).toBeUndefined();
  });

  // Regression: the real frontend (ConnectionModal.tsx) always pre-builds
  // connectionString from the typed form values BEFORE the save request is sent, and
  // for URL-style dialects that embeds the password directly (postgresql://user:pass@...).
  // create() must strip it from BOTH option.password AND option.connectionString when
  // the user opts out, or the secret survives in the encrypted blob regardless.
  it('does not leak the password via a pre-built connectionString when savePassword is false', async () => {
    const pgOption = { host: 'db.example.com', port: 5432, database: 'proddb', username: 'admin', password: 'super-secret' };
    const optionWithEmbeddedPassword = { ...pgOption, connectionString: buildConnectionString('postgres', pgOption) };
    expect(optionWithEmbeddedPassword.connectionString).toContain('super-secret');

    const created = await store.create(alice, {
      name: 'pg', dialect: 'postgres', schema: 'public', option: optionWithEmbeddedPassword, savePassword: false,
    });
    expect(created.hasPassword).toBe(false);

    const resolved = await store.resolve(alice, created.id);
    expect(resolved?.option.password).toBeUndefined();
    expect(resolved?.option.connectionString).not.toContain('super-secret');

    // the raw encrypted column must not contain the secret in any form either
    const db = await getStore();
    const rows = await db.all<{ encrypted_config: string }>('SELECT encrypted_config FROM connections WHERE id = ?', [created.id]);
    for (const r of rows) expect(r.encrypted_config).not.toContain('super-secret');
  });

  it('update() also strips a leaked password from a pre-built connectionString when opting out', async () => {
    const pgOption = { host: 'db.example.com', port: 5432, database: 'proddb', username: 'admin', password: 'super-secret' };
    const id = (await store.create(alice, { name: 'pg', dialect: 'postgres', schema: 'public', option: pgOption, savePassword: true })).id;

    const newOption = { ...pgOption, password: 'new-secret' };
    const optionWithEmbeddedPassword = { ...newOption, connectionString: buildConnectionString('postgres', newOption) };
    expect(optionWithEmbeddedPassword.connectionString).toContain('new-secret');

    const updated = await store.update(alice, id, {
      name: 'pg', dialect: 'postgres', schema: 'public', option: optionWithEmbeddedPassword, savePassword: false,
    });
    expect(updated?.hasPassword).toBe(false);

    const resolved = await store.resolve(alice, id);
    expect(resolved?.option.password).toBeUndefined();
    expect(resolved?.option.connectionString).not.toContain('new-secret');
    expect(resolved?.option.connectionString).not.toContain('super-secret');
  });

  it('round-trips Windows authMethod and domain without putting the password in the summary', async () => {
    const created = await store.create(alice, {
      name: 'ss',
      dialect: 'sqlserver',
      schema: 'dbo',
      option: {
        host: 'sql.example',
        database: 'app',
        username: 'alice',
        password: 'super-secret',
        authMethod: 'windows',
        domain: 'CONTOSO',
      },
    });
    expect(created.authMethod).toBe('windows');
    expect(created.domain).toBe('CONTOSO');
    expect(created.hasPassword).toBe(true);
    expect(JSON.stringify(created)).not.toContain('super-secret');

    const listed = (await store.list(alice)).find((c) => c.id === created.id);
    expect(listed?.authMethod).toBe('windows');
    expect(listed?.domain).toBe('CONTOSO');
    expect(JSON.stringify(listed)).not.toContain('super-secret');

    const resolved = await store.resolve(alice, created.id);
    expect(resolved?.option.authMethod).toBe('windows');
    expect(resolved?.option.domain).toBe('CONTOSO');
    expect(resolved?.option.password).toBe('super-secret');
  });

  it('stores Db2 ldap as a directory method still carrying UID/PWD', async () => {
    const created = await store.create(alice, {
      name: 'ldap',
      dialect: 'db2',
      schema: 'APP',
      option: {
        host: 'db2.example',
        database: 'FOXDB',
        username: 'alice',
        password: 'dir-secret',
        authMethod: 'ldap',
      },
    });
    expect(created.authMethod).toBe('ldap');
    expect(created.domain).toBeUndefined();
    const resolved = await store.resolve(alice, created.id);
    expect(resolved?.option.authMethod).toBe('ldap');
    expect(resolved?.option.password).toBe('dir-secret');
  });

  it('rejects Windows login without a domain when saving', async () => {
    await expect(
      store.create(alice, {
        name: 'ss',
        dialect: 'sqlserver',
        schema: 'dbo',
        option: {
          host: 'sql.example',
          database: 'app',
          username: 'alice',
          password: 'super-secret',
          authMethod: 'windows',
        },
      })
    ).rejects.toThrow(/domain/i);
  });

  it('still produces a correct, usable connectionString when the password IS kept', async () => {
    // Sanity check that discarding + rebuilding connectionString doesn't break the
    // normal case — the rebuilt string must still round-trip the kept password.
    const pgOption = { host: 'db.example.com', port: 5432, database: 'proddb', username: 'admin', password: 'super-secret' };
    const created = await store.create(alice, {
      name: 'pg', dialect: 'postgres', schema: 'public',
      option: { ...pgOption, connectionString: 'this-stale-value-should-be-discarded' },
      savePassword: true,
    });
    expect(created.hasPassword).toBe(true);

    const resolved = await store.resolve(alice, created.id);
    expect(resolved?.option.password).toBe('super-secret');
    expect(resolved?.option.connectionString).toBe(buildConnectionString('postgres', pgOption));
  });

  it('refuses update() that changes host, port, dialect, or username without re-entering the password', async () => {
    const pgOption = { host: 'db.example.com', port: 5432, database: 'proddb', username: 'admin', password: 'super-secret' };
    const id = (await store.create(alice, { name: 'pg', dialect: 'postgres', schema: 'public', option: pgOption, savePassword: true })).id;

    await expect(
      store.update(alice, id, {
        name: 'pg',
        dialect: 'postgres',
        schema: 'public',
        option: { ...pgOption, host: 'attacker.example.com', password: '' },
        savePassword: true,
      })
    ).rejects.toMatchObject({ code: 'invalid_input' });
    // Existing saved connection stays intact and never silently drops its password.
    expect((await store.resolve(alice, id))?.option.host).toBe('db.example.com');
    expect((await store.resolve(alice, id))?.option.password).toBe('super-secret');

    // Supplying a new password for the new host succeeds.
    const moved = await store.update(alice, id, {
      name: 'pg',
      dialect: 'postgres',
      schema: 'public',
      option: { ...pgOption, host: 'new-db.example.com', password: 'new-host-password' },
      savePassword: true,
    });
    expect(moved?.hasPassword).toBe(true);
    expect((await store.resolve(alice, id))?.option.password).toBe('new-host-password');
  });

  it('refuses update() that weakens TLS or swaps its trust root without re-entering the password', async () => {
    const ssl = { enabled: true, rejectUnauthorized: true, ca: '-----BEGIN CERTIFICATE-----\nPINNED\n-----END CERTIFICATE-----' };
    const pgOption = { host: 'db.example.com', port: 5432, database: 'proddb', username: 'admin', password: 'tls-secret', ssl };
    const id = (await store.create(alice, { name: 'pg-tls', dialect: 'postgres', schema: 'public', option: pgOption, savePassword: true })).id;
    const edit = (sslEdit: Record<string, unknown>, password = '') =>
      store.update(alice, id, {
        name: 'pg-tls',
        dialect: 'postgres',
        schema: 'public',
        option: { ...pgOption, password, ssl: sslEdit as typeof ssl },
        savePassword: true,
      });

    // Each of these would hand the stored password to whoever sits on the path.
    for (const weaker of [
      { enabled: false },
      { ...ssl, rejectUnauthorized: false },
      { enabled: true, ca: ssl.ca },
      { ...ssl, ca: '-----BEGIN CERTIFICATE-----\nATTACKER\n-----END CERTIFICATE-----' },
      { ...ssl, ca: '' },
    ]) {
      await expect(edit(weaker), JSON.stringify(weaker)).rejects.toMatchObject({ code: 'invalid_input' });
    }
    const kept = (await store.resolve(alice, id))!.option;
    expect(kept.ssl).toEqual(ssl);
    expect(kept.password).toBe('tls-secret');

    // The edit form sends the stored TLS settings back: an unrelated edit keeps the password.
    expect((await store.list(alice)).find((c) => c.id === id)?.ssl).toEqual(ssl);
    await edit({ ...ssl });
    expect((await store.resolve(alice, id))!.option.password).toBe('tls-secret');

    // With the password typed again, the change is the owner's to make.
    await edit({ enabled: false }, 'retyped-secret');
    expect((await store.resolve(alice, id))!.option).toMatchObject({ ssl: { enabled: false }, password: 'retyped-secret' });

    // Turning verification on needs no password: it only narrows who can listen.
    await edit({ ...ssl });
    expect((await store.resolve(alice, id))!.option.password).toBe('retyped-secret');
  });

  it('keeps the TLS client certificate and key across an edit that does not replace them', async () => {
    const pinned = { enabled: true, rejectUnauthorized: true, ca: 'CA-PEM' };
    const ssl = { ...pinned, cert: 'CLIENT-CERT', key: 'CLIENT-PRIVATE-KEY' };
    const option = { host: 'db.example.com', port: 5432, database: 'proddb', username: 'admin', password: 'mtls-secret', ssl };
    const id = (await store.create(alice, { name: 'pg-mtls', dialect: 'postgres', schema: 'public', option })).id;
    const edit = (opt: Record<string, unknown>) =>
      store.update(alice, id, { name: 'pg-mtls-renamed', dialect: 'postgres', schema: 'public', option: { ...option, ...opt } as typeof option });

    // What the edit form sends back: the listed TLS settings, no cert or key, no password.
    await edit({ password: '', ssl: pinned });
    const kept = (await store.resolve(alice, id))!.option;
    expect(kept.ssl).toEqual(ssl);
    expect(kept.password).toBe('mtls-secret');
    expect(JSON.stringify(await store.list(alice))).not.toContain('CLIENT-PRIVATE-KEY');

    // A new certificate and key replace the stored ones.
    await edit({ password: '', ssl: { ...pinned, cert: 'NEW-CERT', key: 'NEW-KEY' } });
    expect((await store.resolve(alice, id))!.option.ssl).toMatchObject({ cert: 'NEW-CERT', key: 'NEW-KEY' });

    // An explicit empty value removes them.
    await edit({ password: '', ssl: { ...pinned, cert: '', key: '' } });
    const removed = (await store.resolve(alice, id))!.option.ssl!;
    expect(removed.cert).toBeUndefined();
    expect(removed.key).toBeUndefined();

    // Moved to another server, the old client identity does not follow it.
    await edit({ password: '', ssl: { ...pinned, cert: 'NEW-CERT', key: 'NEW-KEY' } });
    await edit({ host: 'other-db.example.com', password: 'other-secret', ssl: pinned });
    const moved = (await store.resolve(alice, id))!.option.ssl!;
    expect(moved.cert).toBeUndefined();
    expect(moved.key).toBeUndefined();
  });

  it('MongoDB: keeps the auth source and lists it, so the edit form shows it again', async () => {
    const created = await store.create(alice, {
      name: 'orders',
      dialect: 'mongodb',
      option: { host: 'mongo.local', port: 27017, database: 'orders', username: 'app', password: 'pw', authSource: 'users' },
    });
    expect(created.authSource).toBe('users');
    expect((await store.list(alice)).find((c) => c.id === created.id)?.authSource).toBe('users');
    expect((await store.resolve(alice, created.id))?.option.authSource).toBe('users');
  });

  it('lists the TLS settings the edit form needs, but never the client key', async () => {
    const ssl = { enabled: true, rejectUnauthorized: false, ca: 'CA-PEM', cert: 'CLIENT-CERT', key: 'CLIENT-PRIVATE-KEY' };
    const made = await store.create(bob, {
      name: 'mysql-tls',
      dialect: 'mysql',
      option: { host: 'db.example.com', port: 3306, username: 'app', password: 'x', ssl },
    });
    expect(made.ssl).toEqual({ enabled: true, rejectUnauthorized: false, ca: 'CA-PEM' });
    expect(JSON.stringify(await store.list(bob))).not.toContain('CLIENT-PRIVATE-KEY');
  });

  it('rejects saving a SQLite or DuckDB connection targeting foxschema.db, workflow-engine.sqlite, .app_encryption_key, symlinks, or hard links', async () => {
    await expect(
      store.create(alice, { name: 'meta', dialect: 'sqlite', option: { database: '/tmp/foxschema.db' } })
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      store.create(alice, { name: 'meta-uri', dialect: 'sqlite', option: { connectionString: 'file:///tmp/foxschema.db?mode=ro' } })
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      store.create(alice, { name: 'meta-wal', dialect: 'sqlite', option: { database: '/tmp/foxschema.db-wal' } })
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      store.create(alice, { name: 'wf', dialect: 'duckdb', option: { database: '/tmp/workflow-engine.sqlite' } })
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      store.create(alice, { name: 'key', dialect: 'sqlite', option: { database: '/tmp/.app_encryption_key' } })
    ).rejects.toMatchObject({ code: 'forbidden' });

    const { linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'fox-conn-guard-'));
    const prevAppDb = process.env.APP_DB_PATH;
    try {
      const customMeta = join(dir, 'internal-app.sqlite');
      const symlinkAlias = join(dir, 'symlink-alias.db');
      const hardlinkAlias = join(dir, 'hardlink-alias.db');
      writeFileSync(customMeta, 'meta');
      symlinkSync(customMeta, symlinkAlias);
      linkSync(customMeta, hardlinkAlias);
      process.env.APP_DB_PATH = customMeta;

      await expect(
        store.create(alice, { name: 'sym', dialect: 'sqlite', option: { database: symlinkAlias } })
      ).rejects.toMatchObject({ code: 'forbidden' });
      await expect(
        store.create(alice, { name: 'hard', dialect: 'duckdb', option: { database: hardlinkAlias } })
      ).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      if (prevAppDb === undefined) delete process.env.APP_DB_PATH;
      else process.env.APP_DB_PATH = prevAppDb;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
