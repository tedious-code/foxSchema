/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { execFileSync } from 'node:child_process';
import { SETUP_CODE_COMMAND } from '@foxschema/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { resetSetupCode, setupCode, setupCodeMatches } from './setup-code';

/** Before any test resets the code: a server that has just started is at generation 0. */
const FRESH_KEY = 'b3'.repeat(32);
const freshCode = (() => {
  const saved = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = FRESH_KEY;
  try {
    return setupCode();
  } finally {
    if (saved === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = saved;
  }
})();

describe.skipIf(process.platform === 'win32')('the command Fox shows for working the code out', () => {
  it('prints the code the server expects', () => {
    const out = execFileSync('sh', ['-c', SETUP_CODE_COMMAND], {
      env: { PATH: process.env.PATH, APP_ENCRYPTION_KEY: FRESH_KEY },
      encoding: 'utf8',
    });
    expect(out.trim()).toBe(freshCode);
  });
});

describe('setup-code (derived from install encryption key)', () => {
  const prevAppKey = process.env.APP_ENCRYPTION_KEY;
  const prevFlowKey = process.env.FOXFLOW_ENCRYPTION_KEY;

  afterEach(() => {
    if (prevAppKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = prevAppKey;
    if (prevFlowKey === undefined) delete process.env.FOXFLOW_ENCRYPTION_KEY;
    else process.env.FOXFLOW_ENCRYPTION_KEY = prevFlowKey;
    resetSetupCode();
  });

  it('derives a deterministic XXXX-XXXX code from APP_ENCRYPTION_KEY and rotates on resetSetupCode', () => {
    process.env.APP_ENCRYPTION_KEY = 'a'.repeat(64);
    const first = setupCode();
    expect(first).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(setupCode()).toBe(first);

    // Matching works case-insensitively, with or without the hyphen, and also accepts the raw key.
    expect(setupCodeMatches(first)).toBe(true);
    expect(setupCodeMatches(first.toLowerCase())).toBe(true);
    expect(setupCodeMatches(first.replace('-', ''))).toBe(true);
    expect(setupCodeMatches('a'.repeat(64))).toBe(true);
    expect(setupCodeMatches('A'.repeat(64))).toBe(true);
    expect(setupCodeMatches('0000-0000')).toBe(false);

    // Rotating the code changes the derived token.
    resetSetupCode();
    const rotated = setupCode();
    expect(rotated).not.toBe(first);
    expect(setupCodeMatches(rotated)).toBe(true);
    expect(setupCodeMatches(first)).toBe(false);
  });
});
