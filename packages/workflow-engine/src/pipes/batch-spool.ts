/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Batches a step has read and not yet passed on, kept out of memory.
 *
 * A SQL step finishes reading, and lets go of its connection, before the next
 * step writes: a workflow often writes to the database it read, and an open
 * read there blocks the write (SQLite's file lock, a `CREATE TABLE` or
 * `ALTER TABLE` in PostgreSQL and MySQL). So the rows have to wait somewhere.
 * The first ones wait in memory, which is all a small result ever needs, and
 * the rest in a scratch file.
 */
import { deserialize, serialize } from 'node:v8';
import type { RecordBatch } from '../registry/index.js';
import { SqlTemporal, type TemporalKind } from './db/temporal-values.js';
import { openScratchFile, type ScratchFile } from './utility/workflow-files.js';

/** Records kept in memory before the scratch file is used. */
const MEMORY_RECORDS = 1_000;

type Records = RecordBatch['records'];

/** A {@link SqlTemporal} cell: serialized it would come back as a plain `Date`. */
type TemporalCell = [row: number, field: string, text: string, kind: TemporalKind, instant: number];

type Held = { batch: RecordBatch } | { batch: Omit<RecordBatch, 'records'>; at: number; length: number };

/** Whether a value comes back from `v8.deserialize` as it went in. */
function survives(value: unknown): boolean {
  if (typeof value === 'function' || typeof value === 'symbol') return false;
  if (typeof value !== 'object' || value === null) return true;
  if (Array.isArray(value)) return value.every(survives);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === Date.prototype || prototype === Buffer.prototype || prototype === Uint8Array.prototype) return true;
  return (prototype === Object.prototype || prototype === null) && Object.values(value).every(survives);
}

/** The records as bytes, or undefined when one holds something bytes cannot carry. */
function encode(records: Records): Buffer | undefined {
  const temporal: TemporalCell[] = [];
  for (const [row, record] of records.entries()) {
    for (const field of Object.keys(record)) {
      const value = record[field];
      if (value instanceof SqlTemporal) temporal.push([row, field, value.text, value.kind, value.getTime()]);
      else if (!survives(value)) return undefined;
    }
  }
  return serialize({ records, temporal });
}

function decode(data: Buffer): Records {
  const { records, temporal } = deserialize(data) as { records: Records; temporal: TemporalCell[] };
  for (const [row, field, text, kind, instant] of temporal) {
    records[row]![field] = new SqlTemporal(text, kind, instant);
  }
  return records;
}

export class BatchSpool {
  private readonly held: Held[] = [];
  private inMemory = 0;
  private file: Promise<ScratchFile> | undefined;
  private closed = false;

  /** Keep a batch. One at a time: await each before the next. */
  async add(batch: RecordBatch): Promise<void> {
    if (this.closed) throw new Error('the step that was reading these records has ended');
    if (this.inMemory === 0 || this.inMemory + batch.records.length <= MEMORY_RECORDS) {
      this.keep(batch);
      return;
    }
    const data = encode(batch.records);
    if (!data) {
      this.keep(batch);
      return;
    }
    const { records: _records, ...rest } = batch;
    try {
      this.file ??= openScratchFile();
      const at = await (await this.file).append(data);
      this.held.push({ batch: rest, at, length: data.length });
    } catch (error) {
      if (this.closed) throw error;
      // No folder to write to, or a full disk: slower on memory, not a failure.
      this.keep(batch);
    }
  }

  private keep(batch: RecordBatch): void {
    this.inMemory += batch.records.length;
    this.held.push({ batch });
  }

  /** Every batch, in the order they were added. */
  async *batches(): AsyncGenerator<RecordBatch> {
    for (const entry of this.held) {
      if ('at' in entry) {
        const data = await (await this.file!).read(entry.at, entry.length);
        yield { ...entry.batch, records: decode(data) };
      } else yield entry.batch;
    }
  }

  /** Let go of the records and the file. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.held.length = 0;
    await (await this.file?.catch(() => undefined))?.close();
  }
}
