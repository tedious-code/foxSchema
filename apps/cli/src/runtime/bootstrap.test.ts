/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readConfig = vi.fn();
const writeConfig = vi.hoisted(() => vi.fn());
vi.mock('./config', () => ({ readConfig: () => readConfig(), writeConfig, DEFAULT_DB_PATH: ':memory:', CONFIG_DIR: '', CONFIG_FILE: 'config.json' }));
const keys = vi.hoisted(() => ({ keychain: {} as Record<string, string>, locked: false, dir: '' }));
vi.mock('./keyring', async () => {
  const { MasterKey } = await vi.importActual<typeof import('@foxschema/vault')>('@foxschema/vault');
  const open = () => {
    if (keys.locked) throw new Error('locked');
    return keys.keychain;
  };
  const vault = {
    get: async (name: string) => open()[name] ?? null,
    set: async (name: string, value: string) => void (open()[name] = value),
    delete: async (name: string) => void delete open()[name],
  };
  return {
    systemKeychain: () => vault,
    installKey: () => new MasterKey(`${keys.dir}/key`, vault),
  };
});
vi.mock('./paths', () => ({
  get DATA_DIR() {
    return keys.dir;
  },
  LOCAL_KEY_FILE: 'the key file',
}));

import { applyEnv, checkReady, requireReady } from './bootstrap';
import { performSetup } from './setup';
import { ensureUiEnv } from './ensureUiEnv';
import { keyLines } from '../commands/doctor';
import { uiServerEnv } from '../commands/open';

const before = { ...process.env };
beforeEach(() => {
  delete process.env.APP_USER_EMAIL;
  delete process.env.APP_KEY_SCHEME;
  process.env.FOXSCHEMA_KEY = '0'.repeat(64);
  keys.keychain = {};
  keys.locked = false;
  keys.dir = mkdtempSync(join(tmpdir(), 'fox-cli-key-'));
});
afterEach(() => {
  rmSync(keys.dir, { recursive: true, force: true });
  process.env = { ...before };
});

const config = (email: string) => ({ setupComplete: false, email, dbEngine: 'sqlite', dbPath: '', dbUrl: '', keyScheme: 'v2' });

describe('applyEnv', () => {
  it('does not ask for an email-bound key when there is no email, or nothing could be saved', async () => {
    readConfig.mockReturnValue(config(''));
    expect(await applyEnv()).toBe(true);
    expect(process.env.APP_KEY_SCHEME).toBe('v1');
  });

  it('keeps the configured scheme once setup recorded an email', async () => {
    readConfig.mockReturnValue(config('owner@example.com'));
    await applyEnv();
    expect(process.env.APP_KEY_SCHEME).toBe('v2');
    expect(process.env.APP_USER_EMAIL).toBe('owner@example.com');
  });
});

describe('an install the app set up by itself', () => {
  const FILE_KEY = 'a'.repeat(64);
  beforeEach(() => {
    delete process.env.FOXSCHEMA_KEY;
    delete process.env.APP_ENCRYPTION_KEY;
    writeFileSync(join(keys.dir, 'key'), FILE_KEY);
    readConfig.mockReturnValue({ ...config(''), setupComplete: true, keyScheme: 'v1' });
  });

  it('works from the terminal with the key the app uses', async () => {
    await requireReady();
    expect(process.env.APP_ENCRYPTION_KEY).toBe(FILE_KEY);
    expect(process.env.APP_KEY_SCHEME).toBe('v1');
  });

  it('keeps that key when setup adds an email, so saved passwords stay readable', async () => {
    expect(await performSetup('owner@example.com')).toMatchObject({ created: false, cfg: { keyScheme: 'v1', email: 'owner@example.com' } });
    expect(keys.keychain['owner@example.com']).toBe(FILE_KEY);
  });

  it('refuses to swap it for another key already in the keychain', async () => {
    keys.keychain['owner@example.com'] = 'b'.repeat(64);
    writeConfig.mockClear();
    await expect(performSetup('owner@example.com')).rejects.toThrow(/not needed/);
    expect(writeConfig).not.toHaveBeenCalled();
    expect(keys.keychain['owner@example.com']).toBe('b'.repeat(64));
  });

  it('does not use the file for an install bound to an email whose keychain is locked', async () => {
    readConfig.mockReturnValue({ ...config('owner@example.com'), setupComplete: true });
    expect(await checkReady()).toMatchObject({ ready: false, why: expect.stringMatching(/none for owner@example.com/) });
  });
});

describe('checkReady', () => {
  it('needs a key, and only a key', async () => {
    readConfig.mockReturnValue(config(''));
    expect(await checkReady()).toEqual({ ready: true });
    delete process.env.FOXSCHEMA_KEY;
    expect(await checkReady()).toEqual({ ready: false });
  });
});

describe('starting the app', () => {
  const FILE_KEY = 'a'.repeat(64);
  beforeEach(() => {
    delete process.env.FOXSCHEMA_KEY;
    delete process.env.APP_ENCRYPTION_KEY;
    delete process.env.FOXFLOW_ENCRYPTION_KEY;
    readConfig.mockReturnValue(config(''));
  });

  it('keeps a new key in the keychain, and the terminal then finds the same one', async () => {
    expect(await ensureUiEnv()).toMatchObject({ from: 'vault', created: true });
    const key = process.env.APP_ENCRYPTION_KEY;
    expect(Object.values(keys.keychain)).toEqual([key]);
    expect(uiServerEnv(1, '', '').FOXFLOW_ENCRYPTION_KEY).toBe(key);
    expect(existsSync(join(keys.dir, 'key'))).toBe(false);
    delete process.env.APP_ENCRYPTION_KEY;
    await requireReady();
    expect(process.env.APP_ENCRYPTION_KEY).toBe(key);
  });

  it('copies the key of an existing install, and doctor says that its file can go', async () => {
    writeFileSync(join(keys.dir, 'key'), FILE_KEY);
    expect(await ensureUiEnv()).toMatchObject({ from: 'vault', moved: true });
    expect(process.env.APP_ENCRYPTION_KEY).toBe(FILE_KEY);
    expect(readFileSync(join(keys.dir, 'key'), 'utf8')).toBe(FILE_KEY);
    expect((await keyLines()).join('\n')).toMatch(/in the system keychain[^]*can be deleted/);
    keys.locked = true;
    expect((await keyLines()).join('\n')).toMatch(/keep this file.*locked/);
  });

  it('setup gives the email the key from the keychain, not a new one', async () => {
    await ensureUiEnv();
    const key = process.env.APP_ENCRYPTION_KEY;
    expect(await performSetup('owner@example.com')).toMatchObject({ created: false, cfg: { keyScheme: 'v1' } });
    expect(keys.keychain['owner@example.com']).toBe(key);
  });

  it('setup refuses another email, which would lose every saved password', async () => {
    readConfig.mockReturnValue({ ...config('owner@example.com'), setupComplete: true });
    keys.keychain['owner@example.com'] = FILE_KEY;
    writeConfig.mockClear();
    await expect(performSetup('new@example.com')).rejects.toThrow(/set up here with owner@example.com/);
    expect(keys.keychain).toEqual({ 'owner@example.com': FILE_KEY });
    expect(writeConfig).not.toHaveBeenCalled();
  });

  it('doctor names the old key file after setup too, and why a key is out of reach', async () => {
    readConfig.mockReturnValue({ ...config('owner@example.com'), setupComplete: true });
    writeFileSync(join(keys.dir, 'key'), FILE_KEY);
    keys.keychain['owner@example.com'] = FILE_KEY;
    expect((await keyLines()).join('\n')).toMatch(/can be deleted/);
    keys.locked = true;
    expect((await keyLines()).join('\n')).toMatch(/not reachable.*locked/);
  });

  it('setup makes no key while the keychain is locked', async () => {
    readConfig.mockReturnValue({ ...config('owner@example.com'), setupComplete: true });
    keys.keychain['owner@example.com'] = FILE_KEY;
    keys.locked = true;
    await expect(performSetup('owner@example.com')).rejects.toThrow(/locked/);
    expect(keys.keychain).toEqual({ 'owner@example.com': FILE_KEY });
  });

  it('refuses to start with another key when the one of an email is out of reach', async () => {
    readConfig.mockReturnValue({ ...config('owner@example.com'), setupComplete: true });
    keys.locked = true;
    await expect(ensureUiEnv()).rejects.toThrow(/did not answer: locked/);
    expect(process.env.APP_ENCRYPTION_KEY).toBeUndefined();
    expect(existsSync(join(keys.dir, 'key'))).toBe(false);
  });

  it('takes a key from the environment and leaves the keychain alone', async () => {
    process.env.APP_ENCRYPTION_KEY = FILE_KEY;
    expect(await ensureUiEnv()).toBeNull();
    expect(process.env.APP_ENCRYPTION_KEY).toBe(FILE_KEY);
    expect(keys.keychain).toEqual({});
  });
});
