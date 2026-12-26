/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The MySQL pipes on MySQL 8 without TLS (2026-12-25): see
 * packages/db/src/providers/mysql/mysql.key-retrieval.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PipeContext, RecordBatch } from '../../registry/index.js';

const { createConnection } = vi.hoisted(() => ({ createConnection: vi.fn() }));
vi.mock('mysql2/promise', () => ({ createConnection, default: { createConnection } }));

import { MysqlSourcePipe } from './mysql-source.js';
import { MysqlSinkPipe } from './mysql.js';

function context(host: string, config: Record<string, unknown>): PipeContext {
  return {
    pipe: { id: 'p', type: 't', role: 'source', concurrency: 1, config, credentialId: 'c1' },
    workflowRunId: 'r1',
    pipelineId: 'pl1',
    credentials: { revealSecret: async () => ({ host, user: 'fox', password: 'pw' }) },
  } as unknown as PipeContext;
}

const batch = { id: 'b1', partitionId: '0', records: [], cursor: {} } as unknown as RecordBatch;

const pipes: Record<string, (host: string) => Promise<unknown>> = {
  source: async (host) => {
    for await (const page of new MysqlSourcePipe().read(context(host, { table: 't', keyColumn: 'id' }))) void page;
  },
  sink: (host) => new MysqlSinkPipe().write(batch, context(host, { table: 't', columns: { id: 'int' } })),
};

describe.each(Object.keys(pipes))('MySQL %s sign-in', (name) => {
  const run = pipes[name]!;

  beforeEach(() => {
    createConnection.mockReset().mockResolvedValue({ query: async () => [[], []], end: async () => undefined });
  });

  it('may fetch the server key from this machine', async () => {
    await run('localhost');
    expect(createConnection.mock.calls[0]![0]).toMatchObject({ host: 'localhost', allowPublicKeyRetrieval: true });
  });

  it('may not fetch it from another host', async () => {
    await run('db.example.com');
    expect(createConnection.mock.calls[0]![0]).not.toHaveProperty('allowPublicKeyRetrieval');
  });

  it('says to turn on TLS when the driver refuses', async () => {
    createConnection.mockRejectedValue(Object.assign(new Error('driver text'), { code: 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED' }));
    await expect(run('db.example.com')).rejects.toThrow(/Turn on TLS/);
  });
});
