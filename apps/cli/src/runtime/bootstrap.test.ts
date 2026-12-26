/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readConfig = vi.fn();
const writeConfig = vi.hoisted(() => vi.fn());
vi.mock('./config', () => ({ readConfig: () => readConfig(), writeConfig, DEFAULT_DB_PATH: ':memory:' }));
const keys = vi.hoisted(() => ({ keychain: {} as Record<string, string>, file: null as string | null }));
vi.mock('./keyring', () => ({
  getDek: (email: string) => keys.keychain[email] ?? null,
  setDek: (email: string, dek: string) => void (keys.keychain[email] = dek),
  randomKeyHex: () => 'f'.repeat(64),
  readLocalKeyFile: () => keys.file,
}));

import { applyEnv, checkReady, requireReady } from './bootstrap';
import { performSetup } from './setup';

const before = { ...process.env };
beforeEach(() => {
  delete process.env.APP_USER_EMAIL;
  delete process.env.APP_KEY_SCHEME;
  process.env.FOXSCHEMA_KEY = '0'.repeat(64);
  keys.keychain = {};
  keys.file = null;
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

describe('an install the app set up by itself', () => {
  const FILE_KEY = 'a'.repeat(64);
  beforeEach(() => {
    delete process.env.FOXSCHEMA_KEY;
    delete process.env.APP_ENCRYPTION_KEY;
    keys.file = FILE_KEY;
    readConfig.mockReturnValue({ ...config(''), setupComplete: true, keyScheme: 'v1' });
  });

  it('works from the terminal with the key the app uses', () => {
    expect(() => requireReady()).not.toThrow();
    expect(process.env.APP_ENCRYPTION_KEY).toBe(FILE_KEY);
    expect(process.env.APP_KEY_SCHEME).toBe('v1');
  });

  it('keeps that key when setup adds an email, so saved passwords stay readable', () => {
    expect(performSetup('owner@example.com')).toMatchObject({ created: false, cfg: { keyScheme: 'v1', email: 'owner@example.com' } });
    expect(keys.keychain['owner@example.com']).toBe(FILE_KEY);
  });

  it('refuses to swap it for another key already in the keychain', () => {
    keys.keychain['owner@example.com'] = 'b'.repeat(64);
    writeConfig.mockClear();
    expect(() => performSetup('owner@example.com')).toThrow(/not needed/);
    expect(writeConfig).not.toHaveBeenCalled();
    expect(keys.keychain['owner@example.com']).toBe('b'.repeat(64));
  });

  it('does not use the file for an install bound to an email whose keychain is locked', () => {
    readConfig.mockReturnValue({ ...config('owner@example.com'), setupComplete: true });
    expect(checkReady()).toEqual({ ready: false, reason: 'key-unreachable' });
  });
});

describe('checkReady', () => {
  it('needs a key, and only a key', () => {
    readConfig.mockReturnValue(config(''));
    expect(checkReady()).toEqual({ ready: true });
    delete process.env.FOXSCHEMA_KEY;
    expect(checkReady()).toEqual({ ready: false, reason: 'not-set-up' });
  });
});
