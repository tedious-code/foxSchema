/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The metadata store on MySQL 8 without TLS (2026-12-25): mysql2 3.27 refuses
 * the first sign-in after a server start unless `allowPublicKeyRetrieval` is
 * set, so Fox could not start against a MySQL on the same machine.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createPool, query } = vi.hoisted(() => {
  const query = vi.fn();
  return { query, createPool: vi.fn((_config: unknown) => ({ query, end: async () => undefined })) };
});

// The store loads its driver with createRequire, which vi.mock('mysql2/promise') does not reach.
vi.mock('node:module', async (original) => {
  const real = await original<typeof import('node:module')>();
  const createRequire = (from: string | URL) => {
    const load = real.createRequire(from);
    return Object.assign((id: string) => (id === 'mysql2/promise' ? { createPool } : load(id)), load);
  };
  return { ...real, createRequire, default: { ...real, createRequire } };
});

import { MysqlStore } from './mysql.store';

describe('MysqlStore sign-in', () => {
  beforeEach(() => {
    createPool.mockClear();
    query.mockReset().mockResolvedValue([[], []]);
  });

  it('may fetch the server key from this machine', async () => {
    const uri = 'mysql://fox:pw@127.0.0.1:3306/foxmeta';
    await new MysqlStore(uri).init();
    expect(createPool).toHaveBeenCalledWith({ uri, allowPublicKeyRetrieval: true });
  });

  it('may not fetch it from another host', async () => {
    const uri = 'mysql://fox:pw@db.example.com:3306/foxmeta';
    await new MysqlStore(uri).init();
    expect(createPool).toHaveBeenCalledWith({ uri });
  });

  it('says how to turn on TLS when the driver refuses', async () => {
    query.mockRejectedValue(Object.assign(new Error('driver text'), { code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' }));
    await expect(new MysqlStore('mysql://fox:pw@db.example.com/foxmeta').init()).rejects.toThrow(/APP_DB_URL/);
  });
});
