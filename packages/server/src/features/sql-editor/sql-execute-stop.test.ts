/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stop in the SQL editor. The browser closes the request; the server must then
 * ask the database to cancel, run nothing after the stopped statement, and
 * roll One transaction back. Closing the connection alone is not enough: the
 * database finishes the statement and commits it.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { bindRoutes } from '../../platform/http/fastify-bind';
import type { AuthedRequest } from '../../platform/http/types';

const fake = vi.hoisted(() => ({
  ran: [] as string[],
  opened: 0,
  closed: 0,
  destroyed: 0,
  /** Fails the statement now running, as the database does when it is cancelled. */
  cancelRunning: undefined as (() => void) | undefined,
}));

vi.mock('@foxschema/db', async (importOriginal) => {
  const real = await importOriginal<typeof import('@foxschema/db')>();
  const execute = async (_d: string, _c: unknown, sql: string) => {
    fake.ran.push(sql);
    if (sql === 'SHOW session_id') return [{ session_id: 'a1b2' }];
    if (/^(SELECT pg_cancel_backend|KILL QUERY|CANCEL QUERIES)/.test(sql)) {
      fake.cancelRunning?.();
      return [];
    }
    if (!sql.includes('slow')) return [];
    return new Promise<never>((_resolve, reject) => {
      fake.cancelRunning = () => reject(Object.assign(new Error('canceled'), { code: '57014' }));
    });
  };
  return {
    ...real,
    ConnectionFactory: {
      create: async () => ({
        processID: 70 + ++fake.opened,
        threadId: 70 + fake.opened,
        release: () => void fake.destroyed++,
        destroy: () => void fake.destroyed++,
      }),
      close: async () => void fake.closed++,
      executeOnConnection: execute,
      executePositional: () => null,
      transactionState: () => 'idle',
    },
    getAdapter: () => ({
      setCurrentSchema: async () => undefined,
      beginTransaction: async () => void fake.ran.push('BEGIN'),
      commitTransaction: async () => void fake.ran.push('COMMIT'),
      rollbackTransaction: async () => void fake.ran.push('ROLLBACK'),
    }),
  };
});

import { createEditorRoutes } from './editor.routes';

let app: FastifyInstance | undefined;
beforeEach(() => {
  Object.assign(fake, { ran: [], opened: 0, closed: 0, destroyed: 0, cancelRunning: undefined });
});
afterEach(async () => {
  fake.cancelRunning?.();
  await app?.close();
  app = undefined;
});

async function startAndStop(dialect: string, body: Record<string, unknown>) {
  const router = createEditorRoutes({
    resolveRef: vi.fn().mockResolvedValue({ dialect, option: {} }),
    MAX_STATEMENTS: 25,
    MAX_STATEMENT_LENGTH: 10_000,
    isRunnableStatement: () => true,
  });
  app = Fastify();
  app.addHook('onRequest', async (req) => {
    const authed = req as unknown as AuthedRequest;
    authed.userId = 'u';
    authed.appRole = 'admin';
  });
  bindRoutes(app, router.flatten());
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  const stop = new AbortController();
  const request = fetch(`http://127.0.0.1:${port}/sql/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ connectionId: 'c', ...body }),
    signal: stop.signal,
  }).catch(() => undefined);
  await vi.waitFor(() => expect(fake.ran.some((sql) => sql.includes('slow'))).toBe(true));
  stop.abort();
  await request;
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 150));
const statements = ['UPDATE slow SET a = 1', 'UPDATE next SET a = 1'];

describe('Stop: closing /sql/execute with cancelOnClose', () => {
  it.each([
    ['postgres', 'SELECT pg_cancel_backend(71)'],
    ['mariadb', 'KILL QUERY 71'],
    ['cockroachdb', "CANCEL QUERIES (SELECT query_id FROM [SHOW CLUSTER QUERIES] WHERE session_id = 'a1b2')"],
  ])('%s: cancels the running statement and runs nothing after it', async (dialect, cancel) => {
    await startAndStop(dialect, { statements, cancelOnClose: true });
    await vi.waitFor(() => expect(fake.ran).toContain(cancel));
    await vi.waitFor(() => expect(fake.closed + fake.destroyed).toBe(2));
    expect(fake.ran).not.toContain(statements[1]);
    // The cancelled connection is thrown away, not pooled.
    expect(fake.destroyed).toBe(1);
  });

  it('rolls One transaction back', async () => {
    await startAndStop('postgres', { statements, transaction: true, cancelOnClose: true });
    await vi.waitFor(() => expect(fake.ran).toContain('ROLLBACK'));
    expect(fake.ran).not.toContain('COMMIT');
  });

  it('runs nothing more on an engine Fox cannot cancel, once the running statement ends', async () => {
    await startAndStop('sqlserver', { statements, cancelOnClose: true });
    await settled();
    expect(fake.opened).toBe(1);
    fake.cancelRunning!();
    await vi.waitFor(() => expect(fake.closed).toBe(1));
    expect(fake.ran).not.toContain(statements[1]);
  });

  it('leaves a caller without a Stop button alone when its connection drops', async () => {
    await startAndStop('postgres', { statements });
    await settled();
    expect(fake.opened).toBe(1);
    fake.cancelRunning!();
    await vi.waitFor(() => expect(fake.ran).toContain(statements[1]));
  });
});
