import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as engine from '../engine';
import { createMcpServer, validateEnvPrefix } from '../mcpServer';
import { runMcp } from '../../commands/mcp';

let dir: string;
let handle: ReturnType<typeof createMcpServer>;
const file = (name: string) => join(dir, `${name}.db`);
const connections = () =>
  ['dev', 'prod'].map((name) => ({ name, ref: { dialect: 'sqlite', schema: 'main', option: { database: file(name) } } }));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'fox-mcp-'));
  const make = (name: string, sql: string) => {
    const db = new DatabaseSync(file(name));
    db.exec(sql);
    db.close();
  };
  make('dev', `CREATE TABLE Users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, plan TEXT);
    CREATE VIEW paying AS SELECT id FROM Users WHERE plan = 'pro';
    INSERT INTO Users VALUES (1, 'a@example.com', 'pro'), (2, 'b@example.com', NULL), (3, '${'x'.repeat(5000)}', NULL);`);
  make('prod', 'CREATE TABLE Users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);');
  handle = createMcpServer(connections(), { version: '1.2.3' });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function call(name: string, args: object = {}, server = handle) {
  const answer = (await server({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  const { content, isError } = answer.result;
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text);
}
const toolNames = async (server = handle) =>
  ((await server({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);

describe('MCP server', () => {
  it('speaks the protocol', async () => {
    expect(await handle({ jsonrpc: '2.0', id: 'a', method: 'initialize', params: { protocolVersion: '2025-03-26' } })).toMatchObject({
      id: 'a',
      result: { protocolVersion: '2025-03-26', serverInfo: { name: 'foxschema', version: '1.2.3' } },
    });
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await handle({ jsonrpc: '2.0', id: 2, method: 'nope' })).toMatchObject({ error: { code: -32601 } });
    expect(await handle('nonsense')).toMatchObject({ error: { code: -32600 } });
  });

  it('gives every tool a title and says that it only reads', async () => {
    const answer = (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as { result: { tools: { title: string; annotations: object }[] } };
    expect(answer.result.tools).toHaveLength(6);
    for (const tool of answer.result.tools) {
      expect(tool.title).toBeTruthy();
      expect(tool.annotations).toEqual({ title: tool.title, readOnlyHint: true, destructiveHint: false });
    }
  });

  it('shares only the connections it was given, and no credentials', async () => {
    expect((await call('list_connections')).map((c: { name: string }) => c.name)).toEqual(['dev', 'prod']);
    expect((await call('run_query', { connection: 'other', sql: 'SELECT 1' })).error).toMatch(/No connection "other"/);
    const secret = createMcpServer(
      [{ name: 'pg', ref: { dialect: 'postgres', schema: 'public', option: { host: 'h', username: 'u', password: 'hunter2', connectionString: 'postgres://u:hunter2@h/d' } } }],
      { version: '1' },
    );
    expect(JSON.stringify(await call('list_connections', {}, secret))).not.toContain('hunter2');
  });

  it('finds and describes objects', async () => {
    expect(await call('search_schema', { connection: 'dev', query: 'EMAIL' })).toEqual({
      objects: [{ name: 'Users', type: 'TABLE', matching_columns: ['email'] }],
      total: 1,
    });
    const [users] = await call('describe_object', { connection: 'dev', name: 'users' });
    expect(users).toMatchObject({ name: 'Users', primary_key: ['id'] });
    expect(users.columns[1]).toMatchObject({ name: 'email', nullable: false });
    expect((await call('describe_object', { connection: 'dev', name: 'nope' })).error).toMatch(/search_schema/);
  });

  it('reads rows, says when there are more, and cuts long values', async () => {
    expect(await call('run_query', { connection: 'dev', sql: 'SELECT id, email FROM Users ORDER BY id', max_rows: 2 })).toEqual({
      columns: ['id', 'email'],
      rows: [[1, 'a@example.com'], [2, 'b@example.com']],
      more_rows: true,
    });
    const long = await call('run_query', { connection: 'dev', sql: 'SELECT email FROM Users WHERE id = 3' });
    expect(long.more_rows).toBe(false);
    expect(long.rows[0][0]).toMatch(/^x{2000}… \(3000 more characters\)$/);
  });

  it.each([
    'DELETE FROM Users',
    'SELECT 1; DELETE FROM Users',
    'WITH a AS (SELECT 1) DELETE FROM Users',
    'EXPLAIN ANALYZE DELETE FROM Users',
    "ATTACH DATABASE '/tmp/x.db' AS x",
    'PRAGMA user_version = 5',
    'BEGIN',
    'COMMIT',
    '-- @node\nDROP TABLE Users\n-- @end',
    '',
  ])('refuses %j', async (sql) => {
    expect((await call('run_query', { connection: 'dev', sql })).error).toBeTruthy();
    expect((await call('run_query', { connection: 'dev', sql: 'SELECT count(*) AS n FROM Users' })).rows).toEqual([[3]]);
  });

  it('writes the migration between two databases without running it', async () => {
    const diff = await call('compare_schemas', { source: 'dev', target: 'prod' });
    expect(diff.changed).toContainEqual({ name: 'Users', type: 'TABLE', status: 'MODIFIED' });
    expect(diff.migration_sql).toMatch(/ADD COLUMN .*plan/i);
    expect((await call('describe_object', { connection: 'prod', name: 'Users' }))[0].columns).toHaveLength(2);
  });

  it('passes on what the comparison could not read', async () => {
    const spy = vi.spyOn(engine.compareModule, 'compare').mockResolvedValueOnce({
      summary: { added: 0, removed: 0, modified: 0, unchanged: 1 },
      tables: [],
      warnings: ['Source — Routines could not be read for mariadb: fn_a.'],
    });
    const diff = await call('compare_schemas', { source: 'dev', target: 'prod' });
    expect(diff.warnings).toEqual(['Source — Routines could not be read for mariadb: fn_a.']);
    spy.mockRestore();
  });

  it('checks a migration for a dialect or a connection', async () => {
    expect((await call('check_migration', { dialect: 'postgres', sql: 'DROP TABLE a' })).findings[0].rule).toBe('drop-table');
    expect((await call('check_migration', { connection: 'dev', sql: 'SELECT 1' })).findings).toEqual([]);
    expect((await call('check_migration', { dialect: 'nope', sql: 'SELECT 1' })).error).toMatch(/not an SQL dialect/);
  });

  it('gives no way to read rows when only definitions are shared', async () => {
    const closed = createMcpServer(connections(), { version: '1', schemaOnly: true });
    expect(await toolNames()).toContain('run_query');
    expect(await toolNames(closed)).not.toContain('run_query');
    expect((await call('run_query', { connection: 'dev', sql: 'SELECT 1' }, closed)).error).toMatch(/Unknown tool/);
  });

  it('refuses compare_schemas cleanly for MongoDB and Redis without loading schemas', async () => {
    const spy = vi.spyOn(engine, 'loadScopedTables');
    const mixed = createMcpServer(
      [
        { name: 'dev', ref: { dialect: 'sqlite', schema: 'main', option: { database: file('dev') } } },
        { name: 'mongo', ref: { dialect: 'mongodb', schema: 'app', option: { host: '127.0.0.1', database: 'app' } } },
        { name: 'cache', ref: { dialect: 'redis', schema: '', option: { host: '127.0.0.1' } } },
      ],
      { version: '1' },
    );
    try {
      const mongoErr = await call('compare_schemas', { source: 'mongo', target: 'dev' }, mixed);
      expect(mongoErr.error).toMatch(/MongoDB/i);
      const redisErr = await call('compare_schemas', { source: 'dev', target: 'cache' }, mixed);
      expect(redisErr.error).toMatch(/Redis/i);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('redacts connection strings and passwords from caught driver errors', async () => {
    const spy = vi
      .spyOn(engine, 'loadScopedTables')
      .mockRejectedValueOnce(new Error('connect failed for postgres://admin:SuperSecret99@db.internal:5432/prod (Password=TopSecret1;)'));
    const server = createMcpServer(
      [{ name: 'pg', ref: { dialect: 'postgres', schema: 'public', option: { host: 'db.internal', database: 'prod' } } }],
      { version: '1' },
    );
    try {
      const res = await call('search_schema', { connection: 'pg' }, server);
      expect(res.error).toBeTruthy();
      expect(res.error).not.toContain('SuperSecret99');
      expect(res.error).not.toContain('TopSecret1');
      expect(res.error).toContain('***');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not expose open_connection or list_saved_connections by default', async () => {
    const names = await toolNames();
    expect(names).not.toContain('open_connection');
    expect(names).not.toContain('list_saved_connections');
    expect((await call('open_connection', { connection: 'dev' })).error).toMatch(/Unknown tool/);
    expect((await call('list_saved_connections')).error).toMatch(/Unknown tool/);
  });

  describe('--allow-open mode', () => {
    it('lists saved connections without leaking passwords or secrets', async () => {
      const server = createMcpServer([], {
        version: '1.2.3',
        allowOpen: true,
        listSavedConnections: async () => [
          {
            name: 'prod-pg',
            dialect: 'postgres',
            database: 'appdb',
            schema: 'public',
            // Simulate extra fields that must never be leaked even if present.
            ...({ password: 'SuperSecretPassword', connectionString: 'postgres://u:SuperSecretPassword@h/appdb' } as object),
          },
          { name: 'local-sqlite', dialect: 'sqlite', database: file('dev'), schema: 'main' },
        ],
      });

      const names = await toolNames(server);
      expect(names).toContain('list_saved_connections');
      expect(names).toContain('open_connection');

      const res = await call('list_saved_connections', {}, server);
      expect(res).toEqual({
        connections: [
          { name: 'prod-pg', dialect: 'postgres', database: 'appdb', schema: 'public' },
          { name: 'local-sqlite', dialect: 'sqlite', database: file('dev'), schema: 'main' },
        ],
      });
      expect(JSON.stringify(res)).not.toContain('SuperSecretPassword');
    });

    it('opens a saved connection by name and allows immediate schema search and queries', async () => {
      const server = createMcpServer([], {
        version: '1.2.3',
        allowOpen: true,
        resolveSavedConnection: async (name) => {
          if (name === 'dev-saved') {
            return {
              dialect: 'sqlite',
              schema: 'main',
              option: { database: file('dev'), password: 'never-leak-this-password' },
            };
          }
          throw new Error(`Saved connection "${name}" not found.`);
        },
      });

      expect(await call('list_connections', {}, server)).toEqual([]);

      const opened = await call('open_connection', { connection: 'dev-saved', alias: 'dev-live' }, server);
      expect(opened).toEqual({
        name: 'dev-live',
        dialect: 'sqlite',
        database: file('dev'),
        schema: 'main',
        writes_refused_by: 'Fox',
      });
      expect(JSON.stringify(opened)).not.toContain('never-leak-this-password');

      expect((await call('list_connections', {}, server)).map((c: { name: string }) => c.name)).toEqual(['dev-live']);
      expect(await call('search_schema', { connection: 'dev-live', query: 'email' }, server)).toEqual({
        objects: [{ name: 'Users', type: 'TABLE', matching_columns: ['email'] }],
        total: 1,
      });
      expect(await call('run_query', { connection: 'dev-live', sql: 'SELECT count(*) AS n FROM Users' }, server)).toEqual({
        columns: ['n'],
        rows: [[3]],
        more_rows: false,
      });
    });

    it('refuses to overwrite a pre-shared connection name', async () => {
      const server = createMcpServer(connections(), {
        version: '1.2.3',
        allowOpen: true,
        resolveSavedConnection: async () => ({ dialect: 'sqlite', schema: 'main', option: { database: file('prod') } }),
      });

      const res = await call('open_connection', { connection: 'dev' }, server);
      expect(res.error).toMatch(/pre-shared/i);

      const aliased = await call('open_connection', { connection: 'dev', alias: 'dev-copy' }, server);
      expect(aliased.name).toBe('dev-copy');
    });

    it('opens a connection from an allowed env_var without leaking URI or password', async () => {
      const env = {
        FOX_MCP_DB_TEST: file('dev'),
        FOX_MCP_DB_PG: 'postgres://alice:TopSecretPass99@db.internal:5432/analytics?sslmode=require',
      };
      const server = createMcpServer([], { version: '1.2.3', allowOpen: true, env });

      const sqliteRes = await call(
        'open_connection',
        { env_var: 'FOX_MCP_DB_TEST', dialect: 'sqlite', schema: 'main', alias: 'env-dev' },
        server,
      );
      expect(sqliteRes).toEqual({
        name: 'env-dev',
        dialect: 'sqlite',
        database: file('dev'),
        schema: 'main',
        writes_refused_by: 'Fox',
      });
      expect(await call('search_schema', { connection: 'env-dev', query: 'plan' }, server)).toEqual({
        objects: [{ name: 'Users', type: 'TABLE', matching_columns: ['plan'] }],
        total: 1,
      });

      const pgRes = await call(
        'open_connection',
        { env_var: 'FOX_MCP_DB_PG', dialect: 'postgres', schema: 'public', alias: 'env-pg' },
        server,
      );
      expect(pgRes).toEqual({
        name: 'env-pg',
        dialect: 'postgres',
        database: 'analytics',
        schema: 'public',
        writes_refused_by: 'the database and Fox',
      });
      expect(JSON.stringify(pgRes)).not.toContain('TopSecretPass99');
      expect(JSON.stringify(pgRes)).not.toContain('postgres://');

      const listed = await call('list_connections', {}, server);
      expect(JSON.stringify(listed)).not.toContain('TopSecretPass99');
      expect(JSON.stringify(listed)).not.toContain('postgres://');
    });

    it.each([
      ['ANTHROPIC_API_KEY', /blocked/i],
      ['APP_ENCRYPTION_KEY', /blocked/i],
      ['FOXFLOW_ENCRYPTION_KEY', /blocked/i],
      ['SESSION_SECRET', /blocked/i],
      ['OPENAI_API_KEY', /blocked/i],
      ['AWS_SECRET_ACCESS_KEY', /blocked/i],
      ['FOX_MCP_DB_API_KEY', /blocked/i],
      ['OTHER_PREFIX_DB', /Must start with "FOX_MCP_DB_"/],
      ['fox_mcp_db_lower', /Invalid env_var/],
      ['FOX-MCP-DB', /Invalid env_var/],
    ])('rejects disallowed env_var %s', async (envVar, expectedErr) => {
      const server = createMcpServer([], {
        version: '1.2.3',
        allowOpen: true,
        env: { [envVar]: file('dev') },
      });
      const res = await call('open_connection', { env_var: envVar, dialect: 'sqlite' }, server);
      expect(res.error).toMatch(expectedErr);
    });

    it('enforces custom envPrefix when configured', async () => {
      const server = createMcpServer([], {
        version: '1.2.3',
        allowOpen: true,
        envPrefix: 'TEAM_DB_',
        env: { TEAM_DB_LOCAL: file('dev'), FOX_MCP_DB_TEST: file('dev') },
      });

      const rejected = await call('open_connection', { env_var: 'FOX_MCP_DB_TEST', dialect: 'sqlite' }, server);
      expect(rejected.error).toMatch(/Must start with "TEAM_DB_"/);

      const allowed = await call('open_connection', { env_var: 'TEAM_DB_LOCAL', dialect: 'sqlite', alias: 'team' }, server);
      expect(allowed.name).toBe('team');
    });

    it('rejects raw passwords, connection strings, invalid dialects, and missing/ambiguous args', async () => {
      const server = createMcpServer([], {
        version: '1.2.3',
        allowOpen: true,
        env: { FOX_MCP_DB_TEST: file('dev') },
      });

      expect((await call('open_connection', { connection: 'dev', password: 'secret' }, server)).error).toMatch(/Raw passwords/i);
      expect((await call('open_connection', { connection: 'dev', connectionString: 'postgres://a:b@h/d' }, server)).error).toMatch(/Raw passwords/i);
      expect((await call('open_connection', { url: 'postgres://a:b@h/d', dialect: 'postgres' }, server)).error).toMatch(/Raw passwords/i);
      expect((await call('open_connection', {}, server)).error).toMatch(/Provide either/);
      expect((await call('open_connection', { connection: 'dev', env_var: 'FOX_MCP_DB_TEST', dialect: 'sqlite' }, server)).error).toMatch(/not both/i);
      expect((await call('open_connection', { env_var: 'FOX_MCP_DB_TEST', dialect: 'not-a-dialect' }, server)).error).toMatch(/not a dialect/i);
      expect((await call('open_connection', { env_var: 'FOX_MCP_DB_MISSING', dialect: 'sqlite' }, server)).error).toMatch(/not set/i);
    });

    it.each([
      ['sqlite', '/tmp/foxschema.db'],
      ['sqlite', 'file:///tmp/foxschema.db'],
      ['sqlite', '/tmp/workflow-engine.sqlite'],
      ['sqlite', '/tmp/.app_encryption_key'],
      ['duckdb', '/tmp/foxschema.db'],
    ])('blocks protected embedded database paths (%s: %s)', async (dialect, targetPath) => {
      const server = createMcpServer([], {
        version: '1.2.3',
        allowOpen: true,
        env: { FOX_MCP_DB_INTERNAL: targetPath },
      });
      const res = await call('open_connection', { env_var: 'FOX_MCP_DB_INTERNAL', dialect }, server);
      expect(res.error).toMatch(/internal metadata database/i);
    });

    it('validates envPrefix and CLI flag combinations', async () => {
      expect(() => validateEnvPrefix('')).toThrow(/Invalid --allow-env/);
      expect(() => validateEnvPrefix('a')).toThrow(/Invalid --allow-env/);
      expect(() => validateEnvPrefix('APP_ENCRYPTION_KEY')).toThrow(/sensitive/i);
      expect(() => validateEnvPrefix('AWS_')).toThrow(/sensitive/i);
      await expect(runMcp({})).rejects.toThrow(/--connection/);
      await expect(runMcp({ allowEnv: 'CUSTOM_' })).rejects.toThrow(/--allow-env requires --allow-open/);
    });
  });
});
