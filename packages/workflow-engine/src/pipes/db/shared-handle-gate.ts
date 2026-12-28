/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Keeps workflow SQL sessions that share one driver handle from stepping on
 * each other's transactions.
 *
 * Some `@foxschema/db` adapters hand every caller the same handle for a target
 * whatever `pooled` says: SQLite caches one `Database` per file, DuckDB one
 * connection per file. A "dedicated" session on those is not dedicated. Two
 * batches reaching one SQLite write pipe at once (a merge feeding it, or two
 * pipes writing the same file) each sent `BEGIN` on the same handle, and the
 * second failed with "cannot start a transaction within a transaction". Worse,
 * a plain statement from another session could land inside the open
 * transaction and be rolled back with it.
 *
 * The gate is keyed by the handle object itself, so it applies exactly where a
 * handle is shared and costs nothing where each session gets its own. While a
 * session holds a transaction, the other sessions on that handle wait: for
 * their own `BEGIN`, and for any statement.
 *
 * Since the SQL editor needed sessions of its own (P0-9, 2026-12-07), a
 * dedicated SQLite or DuckDB session does get its own handle. Two of them on
 * one file are then two connections, and the second writer met SQLite's file
 * lock ("database is locked" after the busy timeout) instead of queueing. So
 * those sessions share a gate by target ({@link gateForTarget}): the queueing
 * stays, and each session's transaction stays on its own handle.
 */

/** Opaque identity of one session on a handle. */
export type GateSession = symbol;

export class SharedHandleGate {
  private owner: GateSession | undefined;
  private activeRuns = 0;
  private waiters: Array<() => void> = [];
  /** Sessions holding this gate from {@link gateForTarget}; at none, it is forgotten. */
  private users = 0;
  private onUnused?: () => void;

  /** @internal {@link gateForTarget}: one more session holds this gate. */
  attach(onUnused: () => void): void {
    this.users += 1;
    this.onUnused = onUnused;
  }

  /**
   * The session that took this gate is done with it (closed). A gate by
   * target is forgotten when its last session lets go; a gate by handle has
   * nothing to forget, and this is a no-op.
   */
  detach(): void {
    if (this.users === 0) return;
    this.users -= 1;
    if (this.users === 0) this.onUnused?.();
  }

  private taken(session: GateSession): boolean {
    return this.owner !== undefined && this.owner !== session;
  }

  private wait(): Promise<void> {
    return new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  private wakeAll(): void {
    const waiting = this.waiters.splice(0);
    for (const wake of waiting) wake();
  }

  // The wait loops are inlined on purpose. Waiting in a separate async helper
  // adds a microtask between "the handle is free" and acting on it, and every
  // waiter woken by one release would see it free in that gap.

  /** Runs one statement, outside any other session's transaction. */
  async run<T>(session: GateSession, work: () => Promise<T>): Promise<T> {
    while (this.taken(session)) await this.wait();
    if (this.owner === session) return work();
    this.activeRuns += 1;
    try {
      return await work();
    } finally {
      this.activeRuns -= 1;
      if (this.activeRuns === 0 && this.owner === undefined) {
        this.wakeAll();
      }
    }
  }

  /**
   * Runs a read that arrives in batches, each batch as a statement of its own:
   * a session waiting to begin a transaction gets its turn between two.
   */
  async *each<T>(session: GateSession, batches: AsyncGenerator<T>): AsyncGenerator<T> {
    try {
      for (;;) {
        const next = await this.run(session, () => batches.next());
        if (next.done) return;
        yield next.value;
      }
    } finally {
      await this.run(session, () => batches.return(undefined));
    }
  }

  /**
   * Takes the handle for `session` and starts its transaction with `begin`.
   * Waits for any in-flight non-transactional statement so an async query
   * cannot end up inside the new transaction. The handle stays taken until
   * {@link release}; a failed `begin` releases it.
   */
  async begin(session: GateSession, begin: () => Promise<void>): Promise<void> {
    while (this.taken(session) || this.activeRuns > 0) await this.wait();
    // Taken in the same tick the loop saw the handle free.
    this.owner = session;
    try {
      await begin();
    } catch (error) {
      this.release(session);
      throw error;
    }
  }

  /** Gives the handle back after commit or rollback. A no-op for a non-owner. */
  release(session: GateSession): void {
    if (this.owner !== session) return;
    this.owner = undefined;
    this.wakeAll();
  }

  /** Whether `session` holds the handle's transaction right now. */
  holds(session: GateSession): boolean {
    return this.owner === session;
  }
}

const gates = new WeakMap<object, SharedHandleGate>();
const targetGates = new Map<string, SharedHandleGate>();

/**
 * The gate for one database target (an embedded file), whatever handle each
 * session holds on it. `key` must name the target exactly, e.g. dialect plus
 * file path; it holds no secret for the file engines it is used for.
 *
 * Each call counts as one session holding the gate: call `detach()` when that
 * session closes. Once none holds it the gate is forgotten, so the map does
 * not grow with every file ever opened — and no session can still be queued
 * on a gate a new one no longer finds.
 */
export function gateForTarget(key: string): SharedHandleGate {
  let gate = targetGates.get(key);
  if (!gate) {
    const created = new SharedHandleGate();
    targetGates.set(key, created);
    gate = created;
  }
  const held = gate;
  held.attach(() => {
    if (targetGates.get(key) === held) targetGates.delete(key);
  });
  return held;
}

/**
 * The gate for a driver handle. Sessions that were handed the same object
 * share one gate. A primitive handle (no identity to share) gets its own.
 */
export function gateForHandle(handle: unknown): SharedHandleGate {
  if (handle === null || (typeof handle !== 'object' && typeof handle !== 'function')) {
    return new SharedHandleGate();
  }
  let gate = gates.get(handle);
  if (!gate) {
    gate = new SharedHandleGate();
    gates.set(handle, gate);
  }
  return gate;
}
