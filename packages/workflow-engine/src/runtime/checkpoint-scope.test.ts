/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A checkpoint is a position inside one run, so a retried run carries on. A
 * new run starts over: a source that kept the last run's position read
 * nothing, and the run still said `succeeded`. Only a source that asks for it
 * (the watermark poll, see db-poll.test.ts) continues from the run before.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseWorkflow } from '../common/index.js';
import { Engine } from '../engine.js';
import { PostgresSourcePipe } from '../pipes/db/postgres-source.js';
import { HttpSourcePipe } from '../pipes/http/http.js';
import { MultiHttpSourcePipe } from '../pipes/http/multi-http.js';
import { CsvSourcePipe } from '../pipes/utility/csv.js';
import { JsonSourcePipe } from '../pipes/utility/json.js';
import { PipeRegistry, type SinkPipe, type SourcePipe } from '../registry/index.js';

const ROWS = [{ id: 1 }, { id: 2 }, { id: 3 }];
const respond = async () =>
  new Response(JSON.stringify(ROWS), { status: 200, headers: { 'content-type': 'application/json' } });

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'fox-checkpoint-'));
  vi.stubEnv('FOXFLOW_FILES_DIR', dir);
  writeFileSync(join(dir, 'rows.json'), JSON.stringify(ROWS));
  writeFileSync(join(dir, 'rows.csv'), 'id\n1\n2\n3\n');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** The ids each of two runs of the same saved workflow delivers. */
async function idsOfTwoRuns(source: SourcePipe, config: Record<string, unknown>): Promise<number[][]> {
  let ids: number[] = [];
  const capture: SinkPipe = {
    type: 'sink.test.capture',
    role: 'sink',
    async write(batch) {
      ids.push(...batch.records.map((r) => Number(r.id)));
    },
  };
  const engine = new Engine({
    databasePath: ':memory:',
    encryptionKey: randomBytes(32),
    registry: new PipeRegistry([source, capture]),
  });
  try {
    const workflow = parseWorkflow({
      id: 'wf-twice',
      name: 'Twice',
      version: 1,
      triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
      pipelines: [
        {
          id: 'p1',
          name: 'p1',
          pipes: [
            { id: 'src', role: 'source', type: source.type, config },
            { id: 'out', role: 'sink', type: capture.type, config: {} },
          ],
          edges: [{ from: 'src', to: 'out' }],
        },
      ],
      dependencies: [],
    });
    await engine.stores.workflows.put(workflow);
    const runs: number[][] = [];
    for (let i = 0; i < 2; i += 1) {
      ids = [];
      const { run } = await engine.scheduler.enqueue(workflow, undefined);
      await engine.idle();
      const pipelines = await engine.stores.runs.listPipelines(run!.id);
      expect(pipelines.map((p) => [p.status, p.error])).toEqual([['succeeded', undefined]]);
      runs.push(ids);
    }
    return runs;
  } finally {
    engine.close();
  }
}

/** A table behind the keyset query: `WHERE id > $1` when a key is given. */
const postgres = () =>
  new PostgresSourcePipe(async () => ({
    connect: async () => undefined,
    end: async () => undefined,
    query: async (_sql: string, values: unknown[] = []) => ({
      rows: ROWS.filter((r) => values.length === 0 || r.id > Number(values[0])),
    }),
  }) as never);

describe('a second run of a workflow', () => {
  it.each<[string, () => SourcePipe, Record<string, unknown>]>([
    ['HTTP', () => new HttpSourcePipe(respond), { url: 'https://api.example.test/rows' }],
    [
      'HTTP Multi, one stream',
      () => new MultiHttpSourcePipe(respond),
      { endpoints: [{ id: 'a', url: 'https://api.example.test/rows' }] },
    ],
    ['JSON file', () => new JsonSourcePipe(), { path: 'rows.json' }],
    ['CSV file', () => new CsvSourcePipe(), { path: 'rows.csv' }],
    ['PostgreSQL table', postgres, { table: 'rows', keyColumn: 'id' }],
  ])('reads everything again from: %s', async (_name, source, config) => {
    expect(await idsOfTwoRuns(source(), config)).toEqual([
      [1, 2, 3],
      [1, 2, 3],
    ]);
  });
});
