/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A SQL schedule on MySQL 8 without TLS (2026-12-25): see
 * packages/db/src/providers/mysql/mysql.key-retrieval.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CredentialStore } from '@foxschema/workflow-engine';

const { createConnection } = vi.hoisted(() => ({ createConnection: vi.fn() }));
vi.mock('mysql2/promise', () => ({ createConnection, default: { createConnection } }));

import { createSqlProbe } from './sql-probe';

const probe = (host: string) =>
  createSqlProbe({ revealSecret: async () => ({ host, user: 'fox', password: 'pw' }) } as unknown as CredentialStore)({
    credentialId: 'c1',
    engine: 'mysql',
    sql: 'SELECT 1',
    timeoutMs: 1000,
    maxRows: 1,
  });

describe('SQL schedule sign-in to MySQL', () => {
  beforeEach(() => {
    createConnection.mockReset().mockResolvedValue({ query: async () => [[{ a: 1 }]], end: async () => undefined });
  });

  it('may fetch the server key from this machine', async () => {
    await expect(probe('127.0.0.1')).resolves.toEqual([{ a: 1 }]);
    expect(createConnection.mock.calls[0]![0]).toMatchObject({ host: '127.0.0.1', allowPublicKeyRetrieval: true });
  });

  it('may not fetch it from another host', async () => {
    await probe('db.example.com');
    expect(createConnection.mock.calls[0]![0]).not.toHaveProperty('allowPublicKeyRetrieval');
  });

  it('says to turn on TLS when the driver refuses', async () => {
    createConnection.mockRejectedValue(Object.assign(new Error('driver text'), { code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' }));
    await expect(probe('db.example.com')).rejects.toThrow(/Turn on TLS/);
  });
});
