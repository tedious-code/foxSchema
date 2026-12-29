/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { hasNextPage } from './nextPage';

describe('hasNextPage', () => {
  it('is false after a size limit, where the next page would skip rows', () => {
    const result = { ok: true as const, columns: ['a'], rows: [[1]], rowCount: 1, truncated: true, durationMs: 1 };
    expect(hasNextPage(result)).toBe(true);
    expect(hasNextPage({ ...result, sizeLimitMb: 64 })).toBe(false);
    expect(hasNextPage({ ok: false, error: 'x', durationMs: 1 })).toBe(false);
  });
});
