/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What one visitor of a shared login (the Demo role) may cost the others.
 *
 * Every visitor of a published demo is the same account, on the same small
 * connection pool, so a few long SELECTs would leave nobody a connection. The
 * database's own statement timeout does not settle it: a visitor may raise it
 * from inside a SELECT on MySQL (`MAX_EXECUTION_TIME(0)`) and MariaDB (`SET
 * STATEMENT max_statement_time=0 FOR …`). So Fox keeps the time and stops the
 * statement itself, the way the editor's Stop button does.
 *
 * SQLite and DuckDB run inside this process and cannot be stopped this way:
 * docs/guides/DEPLOYMENT.md says not to publish a demo on them.
 */
import type { StatementResult } from './sql-execute.service';

/** Runs one visitor may have going at once: one per destination of a small compare. */
export const SHARED_LOGIN_RUNS_PER_VISITOR = 3;
/** Runs all visitors of one shared login may have going at once: fewer than a pool holds. */
export const SHARED_LOGIN_RUNS = 6;

const DEFAULT_SECONDS = 5;
const MAX_SECONDS = 300;

/** `FOX_SHARED_LOGIN_QUERY_SECONDS`: how long one run of a shared login may take. */
export function sharedLoginQuerySeconds(raw = process.env.FOX_SHARED_LOGIN_QUERY_SECONDS): number {
  const seconds = Number(raw);
  return raw?.trim() && Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, MAX_SECONDS) : DEFAULT_SECONDS;
}

export const SHARED_LOGIN_BUSY =
  'This shared login is running as many queries as it may at once. Wait for one to finish, then run this again.';

export function sharedLoginTimeout(seconds: number): string {
  return `Stopped after ${seconds} seconds: this is a shared login, so its queries are kept short.`;
}

/** Counts the runs each shared login, and each of its visitors, has going. */
export class SharedLoginRuns {
  private readonly running = new Map<string, number>();

  /** Take a place, or null when there is none. Call the returned function once the run is over. */
  enter(userId: string, ip: string | undefined): (() => void) | null {
    const places: Array<[key: string, max: number]> = [
      [`u:${userId}`, SHARED_LOGIN_RUNS],
      [`u:${userId}:ip:${ip || 'unknown'}`, SHARED_LOGIN_RUNS_PER_VISITOR],
    ];
    if (places.some(([key, max]) => (this.running.get(key) ?? 0) >= max)) return null;
    for (const [key] of places) this.running.set(key, (this.running.get(key) ?? 0) + 1);
    let left = false;
    return () => {
      if (left) return;
      left = true;
      for (const [key] of places) {
        const rest = (this.running.get(key) ?? 1) - 1;
        if (rest > 0) this.running.set(key, rest);
        else this.running.delete(key);
      }
    };
  }
}

/**
 * The results of a run the time limit ended, with the statement it stopped
 * saying so. The driver's own words for that ("Query execution was
 * interrupted") name no reason, and MySQL's SLEEP reports success.
 */
export function withTimeout(results: readonly StatementResult[], statements: number, seconds: number): StatementResult[] {
  const last = results.at(-1);
  const stopped: StatementResult = { ok: false, error: sharedLoginTimeout(seconds), durationMs: last?.durationMs ?? seconds * 1000 };
  // Ended between two statements: what ran is whole, and the next never started.
  if (!last || (last.ok && results.length < statements && last.durationMs < seconds * 1000)) return [...results, stopped];
  return [...results.slice(0, -1), stopped];
}
