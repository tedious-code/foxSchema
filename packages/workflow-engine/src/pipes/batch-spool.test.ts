/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RecordBatch } from '../registry/index.js';
import { BatchSpool } from './batch-spool.js';
import { SqlTemporal, sqlTemporal } from './db/temporal-values.js';
import { FILES_DIR_ENV } from './utility/file-root.js';

const batchOf = (n: number, records: Record<string, unknown>[], extra: Partial<RecordBatch> = {}): RecordBatch => ({
  id: `b${n}`,
  partitionId: '0',
  records,
  ...extra,
});
const filler = Array.from({ length: 1_000 }, (_, i) => ({ i }));

async function contents(spool: BatchSpool): Promise<RecordBatch[]> {
  const all: RecordBatch[] = [];
  for await (const batch of spool.batches()) all.push(batch);
  return all;
}

describe('BatchSpool', () => {
  let root: string;
  const previous = process.env[FILES_DIR_ENV];
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'fox-spool-'));
    process.env[FILES_DIR_ENV] = root;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env[FILES_DIR_ENV];
    else process.env[FILES_DIR_ENV] = previous;
    rmSync(root, { recursive: true, force: true });
  });

  it('gives back what it was given, in order, from memory and from the file', async () => {
    const spool = new BatchSpool();
    const values = {
      text: 'é\u0000"',
      big: 9007199254740993n,
      none: null,
      missing: undefined,
      at: new Date('2026-01-02T03:04:05.678Z'),
      bytes: Buffer.from([0, 255, 7]),
      nested: { list: [1, { deep: true }] },
      precise: sqlTemporal('2026-01-02 03:04:06.123456+00', 'timestamptz'),
    };
    const added = [batchOf(0, filler), batchOf(1, [values], { cursor: { page: 2 }, port: 'out' }), batchOf(2, [{ i: 1 }])];
    for (const batch of added) await spool.add(batch);

    const back = await contents(spool);
    expect(back).toEqual(added);
    expect(back[0]).toBe(added[0]);
    expect(back[1]!.records).not.toBe(added[1]!.records);
    const precise = back[1]!.records[0]!.precise as SqlTemporal;
    expect(precise).toBeInstanceOf(SqlTemporal);
    expect([precise.text, precise.kind]).toEqual(['2026-01-02 03:04:06.123456+00', 'timestamptz']);
    expect(Buffer.isBuffer(back[1]!.records[0]!.bytes)).toBe(true);
    await spool.close();
  });

  it('leaves no file name behind, open or closed', async () => {
    const spool = new BatchSpool();
    await spool.add(batchOf(0, filler));
    await spool.add(batchOf(1, filler));
    expect(readdirSync(root)).toEqual([]);
    await spool.close();
    expect(readdirSync(root)).toEqual([]);
  });

  it('keeps a value a file cannot carry as the object it is', async () => {
    class Interval {
      constructor(readonly days: number) {}
    }
    const spool = new BatchSpool();
    const odd = batchOf(1, [{ wait: new Interval(3) }]);
    await spool.add(batchOf(0, filler));
    await spool.add(odd);
    expect((await contents(spool))[1]).toBe(odd);
    await spool.close();
  });

  it('works from memory when no file can be made', async () => {
    const notAFolder = join(root, 'plain');
    writeFileSync(notAFolder, '');
    process.env[FILES_DIR_ENV] = notAFolder;
    const spool = new BatchSpool();
    const added = [batchOf(0, filler), batchOf(1, filler), batchOf(2, filler)];
    for (const batch of added) await spool.add(batch);
    expect(await contents(spool)).toEqual(added);
    await spool.close();
  });

  it('takes nothing more once closed', async () => {
    const spool = new BatchSpool();
    await spool.close();
    await expect(spool.add(batchOf(0, []))).rejects.toThrow(/has ended/);
  });
});
