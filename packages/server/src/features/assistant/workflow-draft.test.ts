/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The check a drafted data move ends with, as the AI is told to write it, run
 * by the real engine on two databases.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connectionCredentialId } from '@foxschema/shared';
import { Engine, parseWorkflow } from '@foxschema/workflow-engine';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildWorkflow } from './workflow-draft';

const dir = mkdtempSync(join(tmpdir(), 'fox-draft-'));
const connections = ['shop', 'mart'].map((name) => ({ id: name, name, dialect: 'sqlite', engine: 'SQLite' }));
let engine: Engine;

function sql(name: string, script: string): void {
  const db = new DatabaseSync(join(dir, `${name}.db`));
  db.exec(script);
  db.close();
}

beforeAll(async () => {
  engine = new Engine({ databasePath: ':memory:', encryptionKey: randomBytes(32), instanceId: 'draft-test' });
  for (const { id } of connections) {
    await engine.stores.credentials.create({
      id: connectionCredentialId(id),
      name: id,
      kind: 'database',
      data: { dialect: 'sqlite', schema: 'main', option: { database: join(dir, `${id}.db`) } },
    });
  }
  sql('shop', "CREATE TABLE customers (id INTEGER, name TEXT); INSERT INTO customers VALUES (1, 'Ada'), (2, 'Ben'), (3, 'Cleo')");
  sql('mart', 'CREATE TABLE people (person_id INTEGER, full_name TEXT)');
});
afterAll(() => {
  engine?.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => sql('mart', "DELETE FROM people; INSERT INTO people VALUES (1, 'Ada'), (2, 'Ben')"));

const byKey = ['SELECT id FROM customers', 'SELECT person_id FROM people WHERE person_id = {{record.id}}'] as const;
const byCount = ['SELECT COUNT(*) AS n FROM customers', 'SELECT COUNT(*) AS n FROM people HAVING COUNT(*) >= {{record.n}}'] as const;

async function run([read, look]: readonly [string, string]) {
  const { document, steps } = await buildWorkflow(
    {
      name: 'Check',
      pipelines: [
        {
          id: 'check',
          steps: [
            { id: 'read', type: 'source.db.sql', what: 'Read the origin', connection: 'shop', config: { sql: read } },
            { id: 'look', type: 'transform.db.lookup', what: 'Find it in people', connection: 'mart', config: { sql: look } },
            {
              id: 'verify',
              type: 'transform.verify',
              what: 'Stop if one is missing',
              config: { rules: [{ field: 'match', op: 'exists', message: 'A customer is missing from people' }], onInvalid: 'fail' },
            },
          ],
          links: [{ from: 'read', to: 'look' }, { from: 'look', to: 'verify' }],
        },
      ],
    },
    connections
  );
  const workflow = parseWorkflow(document);
  await engine.stores.workflows.put(workflow);
  const { run: started } = await engine.scheduler.enqueue(workflow, undefined);
  await engine.idle();
  const [pipeline] = await engine.stores.runs.listPipelines(started!.id);
  return { steps, status: (await engine.stores.runs.get(started!.id))?.status, error: pipeline?.error };
}

describe('the check at the end of a drafted data move', () => {
  it.each([['each key', byKey], ['the counts', byCount]])('looks up %s: fails the run when a row is missing, and passes when none is', async (_what, check) => {
    const missing = await run(check);
    expect(missing.status).toBe('failed');
    expect(missing.error).toContain('A customer is missing from people');
    expect(missing.steps.map((s) => [s.connection, s.changes])).toEqual([['shop', false], ['mart', false], [undefined, false]]);

    sql('mart', "INSERT INTO people VALUES (3, 'Cleo')");
    expect((await run(check)).status).toBe('succeeded');
  });

  it('is not fooled by a looked-up column that has the name of one in the record', async () => {
    expect((await run(['SELECT person_id FROM (SELECT id AS person_id FROM customers)', 'SELECT person_id FROM people WHERE person_id = {{record.person_id}}'])).status).toBe('failed');
  });
});
