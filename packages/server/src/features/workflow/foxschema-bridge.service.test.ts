/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { TableSchema } from '@foxschema/sql';
import { createFoxSchemaBridge } from './foxschema-bridge.service';
import { linkedConnectionsIn } from './engine-routes';
import {
  WorkflowSandboxClient,
  foxschemaCompareParamsSchema,
  foxschemaSnapshotParamsSchema,
} from './runtime/sandbox-client';
import { deserializeError, serializeError } from './runtime/sandbox-protocol';

const tableUsers: TableSchema = {
  name: 'users',
  objectType: 'TABLE',
  columns: [
    { name: 'id', type: 'INTEGER', nullable: false, primaryKey: true },
    { name: 'email', type: 'TEXT', nullable: false, primaryKey: false },
  ],
  indices: [],
  foreignKeys: [],
};

const tableOrders: TableSchema = {
  name: 'orders',
  objectType: 'TABLE',
  columns: [{ name: 'id', type: 'INTEGER', nullable: false, primaryKey: true }],
  indices: [],
  foreignKeys: [],
};

describe('createFoxSchemaBridge', () => {
  it('asks the AI as whoever lent the connection, and not for one who may no longer read', async () => {
    const askForWorkflow = vi.fn(async () => ({ answer: 'Fine.', model: 'M', recordsSent: 1, recordsTotal: 1 }));
    const scope = { userId: 'u1', workspaceId: 'ws-1' };
    const lent = { scope, sqlCategories: ['read' as const], dialect: 'sqlite', option: { database: ':memory:' } };
    const resolveForEngineWithScope = vi.fn(async (): Promise<(Omit<typeof lent, 'sqlCategories'> & { sqlCategories: 'read'[] }) | undefined> => lent);
    const bridge = createFoxSchemaBridge({
      grants: { resolveForEngineWithScope },
      resolver: { loadScopedTables: vi.fn() },
      captureLiveSchema: vi.fn(),
      lokee: { updateVersionMeta: vi.fn() },
      assistant: { askForWorkflow },
    });
    const question = { instruction: 'Sum up', records: [{ a: 1 }], total: 1, model: 'claude-sonnet-5-6' };
    expect((await bridge.askAi({ connectionId: 'foxschema-conn-a', ...question })).answer).toBe('Fine.');
    expect(askForWorkflow).toHaveBeenCalledWith(scope, { connectionId: 'conn-a', ...question });
    for (const gone of [undefined, { ...lent, sqlCategories: [] }]) {
      resolveForEngineWithScope.mockResolvedValueOnce(gone);
      await expect(bridge.askAi({ connectionId: 'conn-a', ...question })).rejects.toThrow(/not granted/);
    }
    expect(askForWorkflow).toHaveBeenCalledTimes(1);
  });

  it('refuses cross-workspace schema comparisons', async () => {
    const bridge = createFoxSchemaBridge({
      grants: {
        resolveForEngineWithScope: vi.fn(async (id: string) =>
          id === 'conn-a'
            ? {
                scope: { userId: 'u1', workspaceId: 'ws-1' },
                sqlCategories: ['read' as const],
                dialect: 'sqlite',
                option: { database: ':memory:' },
              }
            : {
                scope: { userId: 'u2', workspaceId: 'ws-2' },
                sqlCategories: ['read' as const],
                dialect: 'sqlite',
                option: { database: ':memory:' },
              },
        ),
      },
      resolver: { loadScopedTables: vi.fn() },
      captureLiveSchema: vi.fn(),
      lokee: { updateVersionMeta: vi.fn() },
      assistant: { askForWorkflow: vi.fn() },
    });

    await expect(
      bridge.compareSchemas({
        sourceConnectionId: 'conn-a',
        targetConnectionId: 'conn-b',
      }),
    ).rejects.toThrow(/different workspaces/i);
  });

  it('compares two granted connections in the same workspace and optionally generates SQL statements', async () => {
    const loadScopedTables = vi
      .fn()
      .mockResolvedValueOnce({ tables: [tableUsers, tableOrders], warnings: [] })
      .mockResolvedValueOnce({ tables: [tableUsers], warnings: [] });

    const bridge = createFoxSchemaBridge({
      grants: {
        resolveForEngineWithScope: vi.fn(async (id: string) => ({
          scope: { userId: 'u1', workspaceId: 'ws-1' },
          sqlCategories: ['read' as const],
          dialect: 'sqlite',
          schema: '',
          option: { database: `/tmp/${id}.db` },
        })),
      },
      resolver: { loadScopedTables },
      captureLiveSchema: vi.fn(),
      lokee: { updateVersionMeta: vi.fn() },
      assistant: { askForWorkflow: vi.fn() },
    });

    const result = await bridge.compareSchemas({
      sourceConnectionId: 'conn-src',
      targetConnectionId: 'conn-tgt',
      includeStatements: true,
    });

    expect(result.hasDrift).toBe(true);
    expect(result.addedCount).toBe(1);
    expect(result.modifiedCount).toBe(0);
    expect(result.removedCount).toBe(0);
    expect(result.destructiveCount).toBe(0);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({
      kind: 'added',
      objectType: 'TABLE',
      objectName: 'orders',
      destructive: false,
    });
    expect(result.statements?.length).toBeGreaterThan(0);
  });

  it('tells the workflow which routines it could not read, instead of only "no drift"', async () => {
    const unread = { name: 'fn_a', objectType: 'FUNCTION', columns: [], indices: [], foreignKeys: [] };
    const bridge = createFoxSchemaBridge({
      grants: {
        resolveForEngineWithScope: vi.fn(async () => ({
          scope: { userId: 'u1', workspaceId: 'ws-1' },
          sqlCategories: ['read' as const],
          dialect: 'mariadb',
          schema: 'demo',
          option: {},
        })),
      },
      resolver: { loadScopedTables: vi.fn(async () => ({ tables: [unread], warnings: [] })) },
      captureLiveSchema: vi.fn(),
      lokee: { updateVersionMeta: vi.fn() },
      assistant: { askForWorkflow: vi.fn() },
    } as never);

    const result = await bridge.compareSchemas({ sourceConnectionId: 'a', targetConnectionId: 'b' });
    expect(result.hasDrift).toBe(false);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings![0]).toMatch(/Routines could not be read for mariadb.*fn_a/);
  });

  it('passes both dialects to the generator: a PostgreSQL table lands on Oracle unquoted, with translated types', async () => {
    const loadScopedTables = vi
      .fn()
      .mockResolvedValueOnce({ tables: [tableUsers, tableOrders], warnings: [] })
      .mockResolvedValueOnce({ tables: [], warnings: [] });
    const bridge = createFoxSchemaBridge({
      grants: {
        resolveForEngineWithScope: vi.fn(async (id: string) => ({
          scope: { userId: 'u1', workspaceId: 'ws-1' },
          sqlCategories: ['read' as const],
          dialect: id === 'conn-src' ? 'postgres' : 'oracle',
          schema: id === 'conn-src' ? 'public' : 'APP',
          option: { host: 'db.local', database: 'app' },
        })),
      },
      resolver: { loadScopedTables },
      captureLiveSchema: vi.fn(),
      lokee: { updateVersionMeta: vi.fn() },
      assistant: { askForWorkflow: vi.fn() },
    });

    const result = await bridge.compareSchemas({ sourceConnectionId: 'conn-src', targetConnectionId: 'conn-tgt', includeStatements: true });

    const create = result.statements?.find((s) => s.startsWith('CREATE TABLE APP.orders'));
    expect(create, result.statements?.join('\n')).toBeDefined();
    expect(result.statements?.some((s) => s.includes('"orders"'))).toBe(false);
    // INTEGER → Oracle NUMBER(10): only translated when the source dialect is known.
    expect(create).toContain('NUMBER(10)');
  });

  it('captures a workspace-scoped Lokee snapshot and applies label and note', async () => {
    const captureLiveSchema = vi.fn(async () => ({
      databaseId: 'db-1',
      versionId: 'ver-42',
      versionNumber: 3,
      rootHash: 'abc123',
      changed: true,
      changeCount: 1,
      objectCount: 5,
    }));
    const updateVersionMeta = vi.fn(async () => null);

    const bridge = createFoxSchemaBridge({
      grants: {
        resolveForEngineWithScope: vi.fn(async () => ({
          scope: { userId: 'u1', workspaceId: 'ws-1' },
          sqlCategories: ['read' as const],
          dialect: 'postgres',
          schema: 'public',
          option: { host: 'db.local', database: 'app' },
        })),
      },
      resolver: { loadScopedTables: vi.fn() },
      captureLiveSchema,
      lokee: { updateVersionMeta },
      assistant: { askForWorkflow: vi.fn() },
    });

    const snap = await bridge.captureSnapshot({
      connectionId: 'conn-1',
      label: 'nightly-2026',
      note: 'Captured on drift',
    });

    expect(captureLiveSchema).toHaveBeenCalledWith(
      { userId: 'u1', workspaceId: 'ws-1' },
      expect.objectContaining({ dialect: 'postgres', schema: 'public' }),
      'scan',
    );
    expect(updateVersionMeta).toHaveBeenCalledWith(
      { userId: 'u1', workspaceId: 'ws-1' },
      'db-1',
      'ver-42',
      { name: 'nightly-2026', description: 'Captured on drift' },
    );
    expect(snap).toMatchObject({
      snapshotId: 'ver-42',
      databaseId: 'db-1',
      versionNumber: 3,
      label: 'nightly-2026',
      connectionId: 'conn-1',
    });
  });

  it('collects connectionId, sourceConnectionId, and targetConnectionId in linkedConnectionsIn', () => {
    const ids = linkedConnectionsIn({
      pipelines: [
        {
          pipes: [
            {
              type: 'source.foxschema.compare',
              config: {
                sourceConnectionId: 'conn-src',
                targetConnectionId: 'foxschema-conn-tgt',
              },
            },
            {
              type: 'sink.foxschema.snapshot',
              config: { connectionId: 'conn-snap' },
            },
          ],
        },
      ],
    });
    expect(ids.sort()).toEqual(['conn-snap', 'conn-src', 'conn-tgt']);
  });

  it('redacts database credentials from bridge errors and preserves AbortError', async () => {
    const bridge = createFoxSchemaBridge({
      grants: {
        resolveForEngineWithScope: vi.fn(async () => ({
          scope: { userId: 'u1', workspaceId: 'ws-1' },
          sqlCategories: ['read' as const],
          dialect: 'postgres',
          option: { host: 'db.internal', database: 'app' },
        })),
      },
      resolver: {
        loadScopedTables: vi.fn(async () => {
          throw new Error(
            'connection failed for postgres://admin:supersecret@db.internal/app (password=hunter2)',
          );
        }),
      },
      captureLiveSchema: vi.fn(),
      lokee: { updateVersionMeta: vi.fn() },
      assistant: { askForWorkflow: vi.fn() },
    });

    await expect(
      bridge.compareSchemas({
        sourceConnectionId: 'conn-src',
        targetConnectionId: 'conn-tgt',
      }),
    ).rejects.toThrow('connection failed for postgres://admin:***@db.internal/app (password=***)');

    const ac = new AbortController();
    ac.abort();
    await expect(
      bridge.captureSnapshot({ connectionId: 'conn-1', signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // Round-trip AbortError over sandbox protocol preserves name === 'AbortError'.
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    const roundTripped = deserializeError(serializeError(abortErr));
    expect(roundTripped.name).toBe('AbortError');
  });

  it('validates reverse-RPC FoxSchema params and rejects unauthorized connections on WorkflowSandboxClient', async () => {
    expect(() =>
      foxschemaSnapshotParamsSchema.parse({
        connectionId: 'conn-1',
        label: 'x'.repeat(121),
      }),
    ).toThrow();
    expect(() =>
      foxschemaCompareParamsSchema.parse({
        sourceConnectionId: 'a',
        targetConnectionId: 'b',
        unexpectedField: true,
      }),
    ).toThrow();

    const compareSchemas = vi.fn();
    const captureSnapshot = vi.fn();
    const askAi = vi.fn();
    const client = new WorkflowSandboxClient({
      encryptionKey: '0'.repeat(64),
      resolveFoxSchemaConnection: async () => undefined,
      foxschema: { compareSchemas, captureSnapshot, askAi },
      loadRuntimeConfig: async () => ({ state: 'enabled', maxParallel: 2, sinks: [] }),
    });

    const sent: unknown[] = [];
    // Intercept outgoing IPC responses without spawning a child process.
    (client as unknown as { sendToChild: (msg: unknown) => void }).sendToChild = (msg) =>
      sent.push(msg);

    const handleReverseRpc = (
      client as unknown as {
        handleReverseRpc: (id: string, method: string, params: unknown) => Promise<void>;
      }
    ).handleReverseRpc.bind(client);

    // Forged connectionId not registered by any active workflow must be rejected before calling bridge.
    await handleReverseRpc('rev-0', 'foxschemaAskAi', { connectionId: 'forged-conn-id', instruction: 'x', records: [{ a: 1 }], total: 1, mode: 'save' });
    expect(askAi).not.toHaveBeenCalled();
    expect(sent.pop()).toMatchObject({ ok: false, error: { message: expect.stringMatching(/not authorized/i) } });
    await handleReverseRpc('rev-1', 'foxschemaSnapshot', { connectionId: 'forged-conn-id' });
    expect(captureSnapshot).not.toHaveBeenCalled();
    expect(sent[0]).toMatchObject({
      type: 'rev.res',
      id: 'rev-1',
      ok: false,
      error: { message: expect.stringMatching(/not authorized/i) },
    });

    // Malformed payload rejected before reaching bridge.
    await handleReverseRpc('rev-2', 'foxschemaCompare', { sourceConnectionId: '' });
    expect(compareSchemas).not.toHaveBeenCalled();
    expect(sent[1]).toMatchObject({
      type: 'rev.res',
      id: 'rev-2',
      ok: false,
    });
  });
});
