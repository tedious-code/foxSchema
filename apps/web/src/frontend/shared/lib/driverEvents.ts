/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Lightweight pub-sub for signaling that a dialect's database driver has been
 * proven installed and working (e.g. after a successful connection test).
 * Kept separate from `schemaApi.ts` so `driverStatus.ts` stays decoupled from
 * API module mocks.
 */
const listeners = new Set<(dialect: string) => void>();

export function onDriverReady(listener: (dialect: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitDriverReady(dialect: string): void {
  if (!dialect.trim()) return;
  for (const listener of listeners) {
    listener(dialect);
  }
}
