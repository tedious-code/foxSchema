import { describe, it, expect } from 'vitest';
import { RateLimitCore } from './rate-limit-core';

describe('memory safety under a distinct-key flood', () => {
  /**
   * The periodic sweep bounds keys over time, not between sweeps: a flood from
   * rotating source addresses can add one key per request for a full 30s.
   * That is the exhaustion this limiter exists to prevent, so it must not be
   * the way to cause it.
   */
  it('stops growing once the ceiling is reached', () => {
    const core = new RateLimitCore({ windowMs: 60_000, max: 5 });
    const now = 1_000_000;
    for (let i = 0; i < 25_000; i++) core.consume(`ip-${i}`, now);
    // 20k cap; the exact figure matters less than it being bounded.
    expect(core.size).toBeLessThanOrEqual(20_000);
  });

  it('refuses new keys rather than evicting established ones', () => {
    // Recency-based eviction would be backwards: under a flood the attacker's
    // buckets are the freshest, so evicting by recency discards the legitimate
    // users and hands the attacker a clean allowance.
    const core = new RateLimitCore({ windowMs: 60_000, max: 5 });
    const now = 1_000_000;
    core.consume('legit', now);
    for (let i = 0; i < 25_000; i++) core.consume(`flood-${i}`, now);
    // The established key is still tracked and still has its allowance.
    const d = core.consume('legit', now);
    expect(d.allowed).toBe(true);
    expect(d.remaining).toBeLessThan(5);
  });

  it('lets keys through again once the window drains', () => {
    const core = new RateLimitCore({ windowMs: 1_000, max: 5 });
    const now = 1_000_000;
    for (let i = 0; i < 25_000; i++) core.consume(`ip-${i}`, now);
    // Well past the window: the sweep should reclaim and admit new keys.
    expect(core.consume('fresh', now + 60_000).allowed).toBe(true);
  });

  it('does not rescan the whole map for each key it refuses', () => {
    const core = new RateLimitCore({ windowMs: 60_000, max: 5 });
    const now = 1_000_000;
    for (let i = 0; i < 20_000; i++) core.consume(`ip-${i}`, now);

    // Count the buckets the limiter walks over, rather than timing it.
    const { buckets } = core as unknown as { buckets: Map<string, number[]> };
    let looked = 0;
    buckets[Symbol.iterator] = function* () {
      for (const entry of Map.prototype.entries.call(buckets)) {
        looked++;
        yield entry as [string, number[]];
      }
      return undefined;
    };

    for (let i = 0; i < 100; i++) expect(core.consume(`new-${i}`, now).allowed).toBe(false);
    // One look finds the oldest bucket; nothing can expire before it does.
    expect(looked).toBe(1);
  });

  it('reclaims expired keys that sit behind one hit again since', () => {
    const core = new RateLimitCore({ windowMs: 1_000, max: 5 });
    const now = 1_000_000;
    core.consume('returning', now);
    for (let i = 0; i < 19_999; i++) core.consume(`ip-${i}`, now);
    core.consume('returning', now + 900);
    // The flood has expired; the first key inserted has not.
    expect(core.consume('fresh', now + 1_500).allowed).toBe(true);
    expect(core.size).toBe(2);
  });

  it('reclaims expired keys after the clock steps back', () => {
    const core = new RateLimitCore({ windowMs: 1_000, max: 5 });
    const now = 1_000_000;
    core.consume('ahead', now + 3_600_000);
    for (let i = 0; i < 19_999; i++) core.consume(`ip-${i}`, now);
    expect(core.consume('fresh', now + 1_500).allowed).toBe(true);
    expect(core.size).toBe(2);
  });

  it('clears sweep watermarks on reset so earlier timestamps can still sweep', () => {
    const core = new RateLimitCore({ windowMs: 60_000, max: 5 });
    const highNow = 1_000_000;
    // Fill to MAX_KEYS and trigger a sweep at highNow so nothingExpiresUntil = 1_060_000 and lastSweep = 1_000_000.
    for (let i = 0; i < 20_001; i++) core.consume(`a-${i}`, highNow);
    core.reset();

    // Refill at an earlier timestamp, then advance past windowMs (still < highNow).
    const lowNow = 100_000;
    for (let i = 0; i < 20_000; i++) core.consume(`b-${i}`, lowNow);
    // All 20,000 keys from lowNow have expired at lowNow + 70_000; sweep must reclaim them.
    expect(core.consume('fresh', lowNow + 70_000).allowed).toBe(true);
  });
});
