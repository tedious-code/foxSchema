/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PipeContext, RecordBatch } from '../../registry/index.js';
import { FILES_DIR_ENV } from './file-root.js';
import { JsonSinkPipe } from './json-sink.js';

let root = '';
let outside = '';
let prevFilesDir: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'foxflow-json-sink-root-'));
  outside = await mkdtemp(join(tmpdir(), 'foxflow-json-sink-outside-'));
  prevFilesDir = process.env[FILES_DIR_ENV];
  process.env[FILES_DIR_ENV] = root;
});

afterEach(async () => {
  if (prevFilesDir === undefined) delete process.env[FILES_DIR_ENV];
  else process.env[FILES_DIR_ENV] = prevFilesDir;
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

function contextFor(config: unknown, runId = 'run-1'): PipeContext {
  return {
    workflowRunId: runId,
    pipelineId: 'main',
    pipe: { id: 'json-out', type: 'sink.file.json', role: 'sink', config },
  } as never;
}

function batch(records: Record<string, unknown>[], id = 'b1'): RecordBatch {
  return { id, partitionId: '0', records };
}

describe('JsonSinkPipe (sink.file.json)', () => {
  it('exposes expected metadata and configSchema', () => {
    const sink = new JsonSinkPipe();
    const meta = sink.metadata();
    expect(meta.type).toBe('sink.file.json');
    expect(meta.name).toBe('Write JSON file');
    expect(meta.category).toBe('Output/File');
    expect(meta.family).toBe('file');
    expect(meta.role).toBe('sink');
    expect(meta.sideEffects).toBe(true);
    expect(meta.inputs).toEqual([{ name: 'in', type: 'records' }]);
    expect(meta.outputs).toEqual([{ name: 'out', type: 'records' }]);
    expect(meta.configSchema).toEqual(expect.objectContaining({ type: 'object' }));
  });

  it('rejects format "array" with mode "append" during validation', () => {
    const sink = new JsonSinkPipe();
    expect(() =>
      sink.validateConfig({ path: 'out.json', format: 'array', mode: 'append' }),
    ).toThrow(/append.*not supported.*array/i);
  });

  it('rejects forbidden prototype keys in fields allowlist', () => {
    const sink = new JsonSinkPipe();
    for (const bad of ['__proto__', 'constructor', 'prototype', 'a.__proto__.b']) {
      expect(() =>
        sink.validateConfig({ path: 'out.ndjson', fields: ['id', bad] }),
      ).toThrow(/forbidden prototype property/i);
    }
  });

  it('writes NDJSON in overwrite mode, truncating only once per run across batches', async () => {
    const sink = new JsonSinkPipe();
    await writeFile(join(root, 'events.ndjson'), '{"old":true}\n', 'utf8');

    const ctx1 = contextFor({ path: 'events.ndjson' }, 'run-1');
    await sink.write(batch([{ id: 1, name: 'a' }]), ctx1);
    await sink.write(batch([{ id: 2, name: 'b' }]), ctx1);

    expect(await readFile(join(root, 'events.ndjson'), 'utf8')).toBe(
      '{"id":1,"name":"a"}\n{"id":2,"name":"b"}\n',
    );

    sink.finishRun('run-1');

    const ctx2 = contextFor({ path: 'events.ndjson' }, 'run-2');
    await sink.write(batch([{ id: 3, name: 'c' }]), ctx2);
    expect(await readFile(join(root, 'events.ndjson'), 'utf8')).toBe(
      '{"id":3,"name":"c"}\n',
    );
  });

  it('appends NDJSON to an existing file and across batches', async () => {
    const sink = new JsonSinkPipe();
    await writeFile(join(root, 'log.ndjson'), '{"id":0}\n', 'utf8');

    const ctx = contextFor({ path: 'log.ndjson', format: 'ndjson', mode: 'append' });
    await sink.write(batch([{ id: 1 }]), ctx);
    await sink.write(batch([{ id: 2 }]), ctx);

    expect(await readFile(join(root, 'log.ndjson'), 'utf8')).toBe(
      '{"id":0}\n{"id":1}\n{"id":2}\n',
    );
  });

  it('writes a valid JSON array across multiple batches with optional pretty formatting', async () => {
    const sink = new JsonSinkPipe();
    const ctx = contextFor({ path: 'sub/users.json', format: 'array', pretty: true });

    await sink.write(batch([{ id: 1, name: 'Ada' }]), ctx);
    await sink.write(batch([{ id: 2, name: 'Grace' }]), ctx);

    const text = await readFile(join(root, 'sub/users.json'), 'utf8');
    expect(JSON.parse(text)).toEqual([
      { id: 1, name: 'Ada' },
      { id: 2, name: 'Grace' },
    ]);
    expect(text).toContain('\n  {\n');
  });

  it('preserves bigint values as decimal strings in both formats', async () => {
    const sink = new JsonSinkPipe();
    const record = { id: 9_007_199_254_740_993n, nested: { value: -42n } };

    await sink.write(
      batch([record]),
      contextFor({ path: 'bigint.ndjson', format: 'ndjson' }),
    );
    await sink.write(
      batch([record]),
      contextFor({ path: 'bigint.json', format: 'array' }),
    );

    expect(await readFile(join(root, 'bigint.ndjson'), 'utf8')).toBe(
      '{"id":"9007199254740993","nested":{"value":"-42"}}\n',
    );
    expect(JSON.parse(await readFile(join(root, 'bigint.json'), 'utf8'))).toEqual([
      { id: '9007199254740993', nested: { value: '-42' } },
    ]);
  });

  it('handles empty input cleanly for both array and ndjson formats', async () => {
    const sink = new JsonSinkPipe();
    await sink.write(batch([]), contextFor({ path: 'empty.json', format: 'array' }));
    expect(await readFile(join(root, 'empty.json'), 'utf8')).toBe('[]\n');

    await sink.write(batch([]), contextFor({ path: 'empty.ndjson', format: 'ndjson' }));
    expect(await readFile(join(root, 'empty.ndjson'), 'utf8')).toBe('');
  });

  it('picks only allowlisted fields in declared order', async () => {
    const sink = new JsonSinkPipe();
    const ctx = contextFor({
      path: 'picked.ndjson',
      fields: ['name', 'meta.tier', 'id'],
    });

    await sink.write(
      batch([{ id: 42, secret: 'nope', name: 'Ada', meta: { tier: 'pro' } }]),
      ctx,
    );

    expect(await readFile(join(root, 'picked.ndjson'), 'utf8')).toBe(
      '{"name":"Ada","meta.tier":"pro","id":42}\n',
    );
  });

  it('enforces maxBytes before mutating disk in ndjson and array modes', async () => {
    const sink = new JsonSinkPipe();
    await writeFile(join(root, 'small.ndjson'), '{"a":1}\n', 'utf8');

    // Append mode counts pre-existing file size too
    await expect(
      sink.write(
        batch([{ a: 2, payload: '1234567890' }]),
        contextFor({ path: 'small.ndjson', mode: 'append', maxBytes: 15 }),
      ),
    ).rejects.toThrow(/exceeds maxBytes limit/i);

    // Original file untouched
    expect(await readFile(join(root, 'small.ndjson'), 'utf8')).toBe('{"a":1}\n');

    // Array mode cap
    await expect(
      sink.write(
        batch([{ text: 'too long for ten bytes' }]),
        contextFor({ path: 'capped.json', format: 'array', maxBytes: 10 }),
      ),
    ).rejects.toThrow(/exceeds maxBytes limit/i);
    await expect(readFile(join(root, 'capped.json'), 'utf8')).rejects.toThrow();
  });

  it('blocks path traversal, absolute outside paths, and escaping symlinks', async () => {
    const sink = new JsonSinkPipe();

    await expect(
      sink.write(batch([{ a: 1 }]), contextFor({ path: '../escape.ndjson' })),
    ).rejects.toThrow(/outside the workflow files directory/);

    await expect(
      sink.write(
        batch([{ a: 1 }]),
        contextFor({ path: join(outside, 'escape.ndjson') }),
      ),
    ).rejects.toThrow(/outside the workflow files directory/);

    await symlink(outside, join(root, 'escape-dir'));
    await expect(
      sink.write(batch([{ a: 1 }]), contextFor({ path: 'escape-dir/out.ndjson' })),
    ).rejects.toThrow(/outside the workflow files directory/);
  });

  it('serializes concurrent overwrite batches so neither clobbers the other', async () => {
    const sink = new JsonSinkPipe();
    const ctx = contextFor({ path: 'concurrent.ndjson', mode: 'overwrite' });

    await Promise.all([
      sink.write(batch([{ id: 1 }]), ctx),
      sink.write(batch([{ id: 2 }]), ctx),
    ]);

    const lines = (await readFile(join(root, 'concurrent.ndjson'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(expect.arrayContaining([{ id: 1 }, { id: 2 }]));
  });

  it('refuses a second run that would truncate an active overwrite target', async () => {
    const sink = new JsonSinkPipe();
    const config = { path: 'shared.ndjson', mode: 'overwrite' as const };

    await sink.write(batch([{ run: 1, batch: 1 }]), contextFor(config, 'run-1'));
    await expect(
      sink.write(batch([{ run: 2 }]), contextFor(config, 'run-2')),
    ).rejects.toThrow(/another active workflow run/i);
    await sink.write(batch([{ run: 1, batch: 2 }]), contextFor(config, 'run-1'));

    expect(await readFile(join(root, 'shared.ndjson'), 'utf8')).toBe(
      '{"run":1,"batch":1}\n{"run":1,"batch":2}\n',
    );

    sink.finishRun('run-1');
    await sink.write(batch([{ run: 2 }]), contextFor(config, 'run-2'));
    expect(await readFile(join(root, 'shared.ndjson'), 'utf8')).toBe(
      '{"run":2}\n',
    );
  });

  it('does not let overwrite truncate an active append run', async () => {
    const sink = new JsonSinkPipe();
    const append = { path: 'mixed.ndjson', mode: 'append' as const };
    const overwrite = { path: 'mixed.ndjson', mode: 'overwrite' as const };

    await sink.write(batch([{ run: 1 }]), contextFor(append, 'run-1'));
    await expect(
      sink.write(batch([{ run: 2 }]), contextFor(overwrite, 'run-2')),
    ).rejects.toThrow(/another active workflow run/i);

    expect(await readFile(join(root, 'mixed.ndjson'), 'utf8')).toBe(
      '{"run":1}\n',
    );
  });

  it('counts bytes appended by other active runs against maxBytes', async () => {
    const sink = new JsonSinkPipe();
    const config = {
      path: 'bounded.ndjson',
      mode: 'append' as const,
      maxBytes: 25,
    };

    await sink.write(batch([{ run: 1 }]), contextFor(config, 'run-1'));
    await sink.write(batch([{ run: 2 }]), contextFor(config, 'run-2'));
    await expect(
      sink.write(batch([{ run: 1 }]), contextFor(config, 'run-1')),
    ).rejects.toThrow(/exceeds maxBytes limit/i);

    expect(await readFile(join(root, 'bounded.ndjson'), 'utf8')).toBe(
      '{"run":1}\n{"run":2}\n',
    );
  });
});
