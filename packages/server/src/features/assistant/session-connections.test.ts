/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceScope } from '../../platform/http/scope';
import { SessionConnectionStore, isSessionConnectionId } from './session-connections';

const userA: WorkspaceScope = { userId: 'u-a', workspaceId: 'w-1' };
const userB: WorkspaceScope = { userId: 'u-b', workspaceId: 'w-1' };
const userAOtherWs: WorkspaceScope = { userId: 'u-a', workspaceId: 'w-2' };

describe('SessionConnectionStore', () => {
  it('creates, lists, resolves, and removes an ephemeral session connection without leaking secrets', async () => {
    const testConnection = vi.fn().mockResolvedValue({ success: true, version: '16.0' });
    const store = new SessionConnectionStore({ testConnection });

    const created = await store.create(userA, {
      name: 'Temp Analytics',
      dialect: 'postgres',
      schema: 'public',
      option: {
        host: 'db.internal',
        port: 5432,
        database: 'analytics',
        username: 'readonly',
        password: 'super-secret-password',
      },
    });

    expect(isSessionConnectionId(created.id)).toBe(true);
    expect(created).toEqual({
      id: created.id,
      name: 'Temp Analytics',
      dialect: 'postgres',
      schema: 'public',
    });
    expect(JSON.stringify(created)).not.toContain('super-secret-password');
    expect(testConnection).toHaveBeenCalledTimes(1);

    const listed = store.list(userA);
    expect(listed).toEqual([created]);
    expect(JSON.stringify(listed)).not.toContain('super-secret-password');

    const resolved = store.resolve(userA, created.id);
    expect(resolved).toMatchObject({
      id: created.id,
      name: 'Temp Analytics',
      dialect: 'postgres',
      schema: 'public',
    });
    expect(resolved?.option.password).toBe('super-secret-password');

    expect(store.remove(userA, created.id)).toBe(true);
    expect(store.list(userA)).toEqual([]);
    expect(store.resolve(userA, created.id)).toBeNull();
  });

  it('isolates session connections strictly by userId and workspaceId', async () => {
    const store = new SessionConnectionStore({
      testConnection: vi.fn().mockResolvedValue({ success: true }),
    });

    const created = await store.create(userA, {
      name: 'Private DB',
      dialect: 'sqlite',
      schema: 'main',
      option: { database: '/tmp/user-a.db' },
    });

    expect(store.list(userB)).toEqual([]);
    expect(store.resolve(userB, created.id)).toBeNull();
    expect(store.remove(userB, created.id)).toBe(false);

    expect(store.list(userAOtherWs)).toEqual([]);
    expect(store.resolve(userAOtherWs, created.id)).toBeNull();
    expect(store.remove(userAOtherWs, created.id)).toBe(false);

    // Still intact for userA in workspace w-1
    expect(store.resolve(userA, created.id)?.id).toBe(created.id);
  });

  it('blocks protected Fox internal database and encryption key paths', async () => {
    const testConnection = vi.fn().mockResolvedValue({ success: true });
    const store = new SessionConnectionStore({ testConnection });

    for (const blocked of ['/var/data/foxschema.db', '/app/workflow-engine.sqlite', '/app/.app_encryption_key']) {
      await expect(
        store.create(userA, {
          dialect: 'sqlite',
          option: { database: blocked },
        })
      ).rejects.toThrow(/internal metadata database/i);
    }
    expect(testConnection).not.toHaveBeenCalled();
  });

  it('redacts credentials if the connection test fails and does not store the connection', async () => {
    const store = new SessionConnectionStore({
      testConnection: vi.fn().mockRejectedValue(new Error('auth failed for postgres://bob:topsecret99@db.local:5432/prod')),
    });

    await expect(
      store.create(userA, {
        dialect: 'postgres',
        option: { host: 'db.local', port: 5432, database: 'prod', username: 'bob', password: 'topsecret99' },
      })
    ).rejects.toThrow(/Could not connect/);

    try {
      await store.create(userA, {
        dialect: 'postgres',
        option: { host: 'db.local', port: 5432, database: 'prod', username: 'bob', password: 'topsecret99' },
      });
    } catch (err) {
      expect((err as Error).message).not.toContain('topsecret99');
    }
    expect(store.list(userA)).toEqual([]);
  });

  it('enforces max 5 active sessions per user by evicting the oldest', async () => {
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const store = new SessionConnectionStore({
        testConnection: vi.fn().mockResolvedValue({ success: true }),
      });

      const ids: string[] = [];
      for (let i = 1; i <= 6; i += 1) {
        now += 1000;
        const created = await store.create(userA, {
          name: `DB ${i}`,
          dialect: 'sqlite',
          schema: 'main',
          option: { database: `/tmp/db-${i}.sqlite` },
        });
        ids.push(created.id);
      }

      const listed = store.list(userA);
      expect(listed).toHaveLength(5);
      expect(listed.map((c) => c.id)).not.toContain(ids[0]);
      expect(listed.map((c) => c.id)).toContain(ids[5]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('expires session connections after TTL', async () => {
    let now = 5_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const store = new SessionConnectionStore({
        testConnection: vi.fn().mockResolvedValue({ success: true }),
        ttlMs: 10_000,
      });

      const created = await store.create(userA, {
        dialect: 'sqlite',
        schema: 'main',
        option: { database: '/tmp/expiring.db' },
      });
      expect(store.resolve(userA, created.id)).not.toBeNull();

      now += 10_001;
      expect(store.list(userA)).toEqual([]);
      expect(store.resolve(userA, created.id)).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('rejects non-SQL dialects', async () => {
    const store = new SessionConnectionStore({
      testConnection: vi.fn().mockResolvedValue({ success: true }),
    });

    await expect(
      store.create(userA, {
        dialect: 'redis',
        option: { host: 'localhost', port: 6379 },
      })
    ).rejects.toThrow(/SQL databases only/i);
  });
});
