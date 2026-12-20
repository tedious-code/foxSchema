/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One transaction (`transaction: true`) is refused when the batch steers its
 * own transaction.
 *
 * Live SQL Server check (2026-12-20): `transaction: true` with the user's own
 * `BEGIN TRAN` / `ROLLBACK` in the same run ended in "Transaction has been
 * aborted." The route only looked at each string's first keyword, so a
 * BEGIN TRAN / ROLLBACK inside a multi-statement string (a T-SQL batch, or
 * `UPDATE …; ROLLBACK`) went through. The editor never sends the combination,
 * but the server must refuse it before anything runs.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEditorRoutes } from './editor.routes';
import { bindRoutes } from '../../platform/http/fastify-bind';
import type { AuthedRequest } from '../../platform/http/types';

vi.mock('./editor-session.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./editor-session.service')>()),
  executeEditorStatements: vi.fn(async (_r: unknown, input: { statements: string[] }) => ({
    results: input.statements.map(() => ({ ok: true, columns: [], rows: [], rowCount: 0, durationMs: 1 })),
  })),
}));

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(dialect: string) {
  const router = createEditorRoutes({
    resolveRef: vi.fn().mockResolvedValue({ dialect, schema: 'dbo', option: {} }),
    MAX_STATEMENTS: 25,
    MAX_STATEMENT_LENGTH: 10_000,
    isRunnableStatement: () => true,
  });
  app = Fastify();
  app.addHook('onRequest', async (req) => {
    const authed = req as unknown as AuthedRequest;
    authed.userId = 'tx-user';
    authed.appRole = 'admin';
  });
  bindRoutes(app, router.flatten());
  await app.ready();
  return app;
}

const post = (server: FastifyInstance, statements: string[], transaction = true) =>
  server.inject({ method: 'POST', url: '/sql/execute', payload: { connectionId: 'c', statements, transaction } });

describe('One transaction with the batch\'s own BEGIN / COMMIT / ROLLBACK', () => {
  it.each([
    ['sqlserver', ['BEGIN TRAN', 'UPDATE t SET a = 1', 'ROLLBACK']],
    ['sqlserver', ['BEGIN TRAN;\nUPDATE t SET a = 1;\nROLLBACK;']],
    ['sqlserver', ['UPDATE t SET a = 1; ROLLBACK TRANSACTION;']],
    ['sqlserver', ['UPDATE t SET a = 1; COMMIT']],
    ['postgres', ['UPDATE t SET a = 1; ROLLBACK']],
    ['postgres', ['UPDATE t SET a = 1; END']],
    ['sqlserver', ['IF 1 = 1 BEGIN BEGIN TRAN; UPDATE t SET a = 1; END']],
  ])('%s %j is refused before anything runs', async (dialect, statements) => {
    const res = await post(await serve(dialect), statements);
    expect(res.statusCode).toBe(400);
    // A COMMIT may meet the implicit-commit refusal first; either way it is
    // refused up front and names One transaction.
    expect(res.body).toMatch(/One transaction/);
    if (!/COMMIT ends the open transaction/.test(res.body)) expect(res.body).toMatch(/BEGIN, COMMIT or ROLLBACK/);
  });

  // T-SQL control of flow: BEGIN … END is a block, not a transaction. Split
  // on `;`, `END` stands alone and read as COMMIT, refusing ordinary batches.
  it.each([
    ['IF 1 = 1 BEGIN UPDATE t SET a = 1; END'],
    ['WHILE @i < 3 BEGIN SET @i = @i + 1; END'],
    ['BEGIN\nUPDATE t SET a = 1;\nEND'],
    ['BEGIN TRY UPDATE t SET a = 1; END TRY BEGIN CATCH SELECT 1; END CATCH'],
  ])('sqlserver %j runs in One transaction (BEGIN … END is a block)', async (sql) => {
    const res = await post(await serve('sqlserver'), [sql]);
    expect(res.statusCode).toBe(200);
  });

  it('still runs the same SQL without One transaction, and a savepoint inside one', async () => {
    let res = await post(await serve('sqlserver'), ['BEGIN TRAN; UPDATE t SET a = 1; ROLLBACK;'], false);
    expect(res.statusCode).toBe(200);
    await app?.close();
    res = await post(await serve('postgres'), ['SAVEPOINT s1; UPDATE t SET a = 1; ROLLBACK TO SAVEPOINT s1'], true);
    expect(res.statusCode).toBe(200);
  });
});
