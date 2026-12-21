/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it } from 'vitest';
import { resetPythonWorker, runPythonCodeCell } from './pythonCellRunner';

class MockWorker {
  static instances: MockWorker[] = [];
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  terminated = false;
  messages: unknown[] = [];

  constructor() {
    MockWorker.instances.push(this);
  }

  postMessage(msg: unknown) {
    this.messages.push(msg);
    const req = msg as { id: number; body: string };
    if (req.body.includes('__TIMEOUT__')) return;
    if (req.body.includes('__WORKER_ERROR__')) {
      queueMicrotask(() => {
        this.onerror?.({ message: 'WASM load failed' } as ErrorEvent);
      });
      return;
    }
    queueMicrotask(() => {
      this.onmessage?.({
        data: {
          id: req.id,
          ok: true,
          columns: ['n'],
          rows: [[42]],
          rowCount: 1,
          truncated: false,
        },
      } as MessageEvent);
    });
  }

  terminate() {
    this.terminated = true;
  }
}

afterEach(() => {
  resetPythonWorker();
  MockWorker.instances = [];
});

describe('runPythonCodeCell', () => {
  it('runs a Python cell in a Web Worker and reuses the warm worker on subsequent runs', async () => {
    const Ctor = MockWorker as unknown as new () => Worker;
    const first = await runPythonCodeCell(
      { body: '[{"n": 42}]', last: null, vars: {}, maxRows: 100 },
      Ctor
    );
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.columns).toEqual(['n']);
      expect(first.rows).toEqual([[42]]);
    }
    expect(MockWorker.instances).toHaveLength(1);
    expect(MockWorker.instances[0].terminated).toBe(false);

    const second = await runPythonCodeCell(
      { body: '[{"n": 99}]', last: null, vars: {}, maxRows: 100 },
      Ctor
    );
    expect(second.ok).toBe(true);
    expect(MockWorker.instances).toHaveLength(1);
  });

  it('terminates and resets the worker on error so the next run gets a fresh worker', async () => {
    const Ctor = MockWorker as unknown as new () => Worker;
    const failed = await runPythonCodeCell(
      { body: '__WORKER_ERROR__', last: null, vars: {}, maxRows: 100 },
      Ctor
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toContain('WASM load failed');
    }
    expect(MockWorker.instances[0].terminated).toBe(true);

    const recovered = await runPythonCodeCell(
      { body: '[{"n": 1}]', last: null, vars: {}, maxRows: 100 },
      Ctor
    );
    expect(recovered.ok).toBe(true);
    expect(MockWorker.instances).toHaveLength(2);
  });

  it('returns a clear error when Web Workers are unavailable', async () => {
    const res = await runPythonCodeCell(
      { body: '1 + 1', last: null, vars: {}, maxRows: 100 },
      null
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toMatch(/Web Worker/i);
    }
  });

  it('serializes concurrent multi-destination calls without dropping replies', async () => {
    const Ctor = MockWorker as unknown as new () => Worker;
    const [r1, r2, r3] = await Promise.all([
      runPythonCodeCell({ body: '[{"n": 1}]', last: null, vars: {}, maxRows: 100 }, Ctor),
      runPythonCodeCell({ body: '[{"n": 2}]', last: null, vars: {}, maxRows: 100 }, Ctor),
      runPythonCodeCell({ body: '[{"n": 3}]', last: null, vars: {}, maxRows: 100 }, Ctor),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(MockWorker.instances).toHaveLength(1);
    expect(MockWorker.instances[0].messages).toHaveLength(3);
  });

  it('enforces explicit timeoutMs, terminates the worker, and recovers on next run', async () => {
    const Ctor = MockWorker as unknown as new () => Worker;
    const timedOut = await runPythonCodeCell(
      { body: '__TIMEOUT__', last: null, vars: {}, maxRows: 100, timeoutMs: 120 },
      Ctor
    );
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) {
      expect(timedOut.error).toMatch(/timed out after 120ms/i);
    }
    expect(MockWorker.instances[0].terminated).toBe(true);

    const next = await runPythonCodeCell(
      { body: '[{"n": 42}]', last: null, vars: {}, maxRows: 100 },
      Ctor
    );
    expect(next.ok).toBe(true);
    expect(MockWorker.instances).toHaveLength(2);
  });
});
