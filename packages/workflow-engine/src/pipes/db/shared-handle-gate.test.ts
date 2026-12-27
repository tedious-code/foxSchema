/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { SharedHandleGate, gateForHandle } from './shared-handle-gate.js';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('SharedHandleGate', () => {
  it('holds other sessions’ statements and BEGIN until the owner releases', async () => {
    const gate = new SharedHandleGate();
    const a = Symbol('a');
    const b = Symbol('b');
    const order: string[] = [];

    await gate.begin(a, async () => void order.push('a:begin'));
    const bQuery = gate.run(b, async () => void order.push('b:query'));
    const bBegin = gate.begin(b, async () => void order.push('b:begin'));
    await gate.run(a, async () => void order.push('a:query'));
    await tick();
    expect(order).toEqual(['a:begin', 'a:query']);

    gate.release(a);
    await Promise.all([bQuery, bBegin]);
    expect(order).toEqual(['a:begin', 'a:query', 'b:query', 'b:begin']);
    expect(gate.holds(b)).toBe(true);
  });

  it('lets a transaction in between two batches of a read, and ends the read in turn', async () => {
    const gate = new SharedHandleGate();
    const reader = Symbol('reader');
    const writer = Symbol('writer');
    const order: string[] = [];
    async function* rows() {
      try {
        for (let i = 0; ; i++) {
          order.push(`read ${i}`);
          yield i;
        }
      } finally {
        order.push('end');
      }
    }
    const batches = gate.each(reader, rows());
    await batches.next();
    await gate.begin(writer, async () => void order.push('begin'));
    const next = batches.next();
    await tick();
    expect(order).toEqual(['read 0', 'begin']);
    gate.release(writer);
    await next;
    await gate.begin(writer, async () => void order.push('begin'));
    const ended = batches.return(undefined);
    await tick();
    expect(order).toEqual(['read 0', 'begin', 'read 1', 'begin']);
    gate.release(writer);
    await ended;
    expect(order.at(-1)).toBe('end');
  });

  it('lets only one of several woken waiters take the handle', async () => {
    const gate = new SharedHandleGate();
    const owner = Symbol('owner');
    await gate.begin(owner, async () => undefined);
    const sessions = [Symbol('x'), Symbol('y'), Symbol('z')];
    let inside = 0;
    let most = 0;
    const runs = sessions.map((s) =>
      (async () => {
        await gate.begin(s, async () => undefined);
        inside += 1;
        most = Math.max(most, inside);
        await tick();
        inside -= 1;
        gate.release(s);
      })(),
    );
    gate.release(owner);
    await Promise.all(runs);
    expect(most).toBe(1);
  });

  it('releases the handle when BEGIN itself fails', async () => {
    const gate = new SharedHandleGate();
    const a = Symbol('a');
    await expect(gate.begin(a, async () => Promise.reject(new Error('locked')))).rejects.toThrow('locked');
    expect(gate.holds(a)).toBe(false);
    await expect(gate.run(Symbol('b'), async () => 'ran')).resolves.toBe('ran');
  });

  it('waits for an in-flight async query before another session calls BEGIN', async () => {
    const gate = new SharedHandleGate();
    const a = Symbol('a');
    const b = Symbol('b');
    const order: string[] = [];
    let finishQuery!: () => void;
    const running = new Promise<void>((resolve) => {
      finishQuery = resolve;
    });

    const aQuery = gate.run(a, async () => {
      order.push('a:start');
      await running;
      order.push('a:end');
    });
    await tick();
    const bBegin = gate.begin(b, async () => void order.push('b:begin'));
    await tick();
    expect(order).toEqual(['a:start']);

    finishQuery();
    await Promise.all([aQuery, bBegin]);
    expect(order).toEqual(['a:start', 'a:end', 'b:begin']);
    expect(gate.holds(b)).toBe(true);
  });

  it('shares one gate per handle object, and none for a primitive', () => {
    const handle = {};
    expect(gateForHandle(handle)).toBe(gateForHandle(handle));
    expect(gateForHandle({})).not.toBe(gateForHandle(handle));
    expect(gateForHandle('conn')).not.toBe(gateForHandle('conn'));
  });
});

/**
 * Review 2026-12-13: target gates were never evicted (one per file path ever
 * used, for the life of the process), and every ':memory:' session shared one
 * gate although each in-memory database is its own — unrelated sessions
 * queued behind each other's transactions.
 */
describe('gates by target', () => {
  it('keeps one gate while a session holds it, and forgets it once the last session lets go', async () => {
    const { gateForTarget } = await import('./shared-handle-gate.js');
    const a = gateForTarget('sqlite\u0000/tmp/evict.db');
    const b = gateForTarget('sqlite\u0000/tmp/evict.db');
    expect(b).toBe(a);
    a.detach();
    expect(gateForTarget('sqlite\u0000/tmp/evict.db')).toBe(a);
    a.detach();
    b.detach();
    expect(gateForTarget('sqlite\u0000/tmp/evict.db')).not.toBe(a);
  });

  it('never shares a gate between two in-memory databases', async () => {
    const { sessionGateFor } = await import('./sql.js');
    const one = sessionGateFor('duckdb', { database: ':memory:' }, { handle: 1 });
    const two = sessionGateFor('duckdb', { database: ':memory:' }, { handle: 2 });
    expect(two).not.toBe(one);
    // The same handle still shares its gate.
    const handle = { handle: 3 };
    expect(sessionGateFor('duckdb', { database: ':memory:' }, handle)).toBe(sessionGateFor('duckdb', { database: ':memory:' }, handle));
  });
});
