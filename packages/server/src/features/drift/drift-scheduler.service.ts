/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Runs due monitors while the server is up.
 *
 * It polls rather than holding a timer per monitor: a monitor saved in another
 * process that shares the metadata database is picked up too, and one that
 * came due while Fox was stopped runs once at the next start.
 */
import { getLogger } from '../../platform/logger/logger';
import type { DriftService } from './drift.service';
import type { DriftStore } from './drift-store.service';

const POLL_MS = 15_000;
/** Schema reads are heavy; more would compete with the people using Fox. */
const PARALLEL = 3;

export class DriftScheduler {
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly store: Pick<DriftStore, 'due'>,
    private readonly service: Pick<DriftService, 'runScheduled'>,
    private readonly now: () => Date = () => new Date()
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      void this.tick().finally(() => this.schedule());
    }, POLL_MS);
    this.timer.unref?.();
  }

  /** Start what is due, up to the limit, and return without waiting: one slow database must not hold up the rest. */
  async tick(): Promise<void> {
    const free = PARALLEL - this.inFlight.size;
    if (free <= 0) return;
    try {
      const due = await this.store.due(this.now(), PARALLEL * 2);
      for (const monitor of due.filter((m) => !this.inFlight.has(m.id)).slice(0, free)) {
        this.inFlight.add(monitor.id);
        void this.service
          .runScheduled(monitor)
          .catch((err: unknown) => getLogger().error({ component: 'drift', monitorId: monitor.id, err }, 'drift check could not be recorded'))
          .finally(() => this.inFlight.delete(monitor.id));
      }
    } catch (err: unknown) {
      getLogger().error({ component: 'drift', err }, 'drift scheduler could not read the monitors');
    }
  }
}
