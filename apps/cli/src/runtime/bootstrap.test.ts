/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readConfig = vi.fn();
vi.mock('./config', () => ({ readConfig: () => readConfig(), DEFAULT_DB_PATH: ':memory:' }));
vi.mock('./keyring', () => ({ getDek: () => null }));

import { applyEnv } from './bootstrap';

const before = { ...process.env };
beforeEach(() => {
  delete process.env.APP_USER_EMAIL;
  delete process.env.APP_KEY_SCHEME;
  process.env.FOXSCHEMA_KEY = '0'.repeat(64);
});
afterEach(() => {
  process.env = { ...before };
});

const config = (email: string) => ({ setupComplete: false, email, dbEngine: 'sqlite', dbPath: '', dbUrl: '', keyScheme: 'v2' });

describe('applyEnv', () => {
  it('does not ask for an email-bound key when there is no email, or nothing could be saved', () => {
    readConfig.mockReturnValue(config(''));
    expect(applyEnv()).toBe(true);
    expect(process.env.APP_KEY_SCHEME).toBe('v1');
  });

  it('keeps the configured scheme once setup recorded an email', () => {
    readConfig.mockReturnValue(config('owner@example.com'));
    applyEnv();
    expect(process.env.APP_KEY_SCHEME).toBe('v2');
    expect(process.env.APP_USER_EMAIL).toBe('owner@example.com');
  });
});
