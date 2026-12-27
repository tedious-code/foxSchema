/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { createCipheriv, hkdfSync } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decryptWith, encryptWith, MasterKey, newKey, parseKey, type CredentialVault } from './index';
import { createKeyFile, readKeyFile } from './key-file';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'fox-vault-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const keyFile = () => join(dir, '.app_encryption_key');
const pointerFile = () => join(dir, '.key_in_keychain.json');
const OLD = 'a'.repeat(64);

class FakeKeychain implements CredentialVault {
  entries = new Map<string, string>();
  locked = false;
  private check() {
    if (this.locked) throw new Error('locked');
  }
  async get(name: string) {
    this.check();
    return this.entries.get(name) ?? null;
  }
  async set(name: string, value: string) {
    this.check();
    this.entries.set(name, value);
  }
  async delete(name: string) {
    this.check();
    this.entries.delete(name);
  }
}
const master = (vault: CredentialVault | null) => new MasterKey(keyFile(), vault);

describe('cipher', () => {
  const key = { bytes: parseKey(OLD), email: 'Owner@Example.com ' };

  it('opens what Fox wrote before this package existed', () => {
    const old = (aes: Buffer, prefix: string) => {
      const iv = Buffer.alloc(12, 3);
      const c = createCipheriv('aes-256-gcm', aes, iv);
      const data = Buffer.concat([c.update('p@ss', 'utf8'), c.final()]);
      return prefix + [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join(':');
    };
    const bound = Buffer.from(hkdfSync('sha256', key.bytes, Buffer.from('foxschema:owner@example.com', 'utf8'), Buffer.from('foxschema-credential-key', 'utf8'), 32));
    expect(decryptWith(key, old(key.bytes, ''))).toBe('p@ss');
    expect(decryptWith(key, old(key.bytes, 'v1:'))).toBe('p@ss');
    expect(decryptWith(key, old(bound, 'v2:'))).toBe('p@ss');
  });

  it('refuses another key, another email, a changed payload and an unknown scheme', () => {
    const v2 = encryptWith(key, 'v2', 'x');
    expect(decryptWith(key, v2)).toBe('x');
    expect(() => decryptWith({ ...key, email: 'other@example.com' }, v2)).toThrow();
    expect(() => decryptWith({ bytes: parseKey(newKey()) }, encryptWith(key, 'v1', 'x'))).toThrow();
    expect(() => decryptWith(key, v2.replace('v2:', 'v9:'))).toThrow(/Malformed/);
    expect(() => encryptWith({ bytes: key.bytes }, 'v2', 'x')).toThrow(/APP_USER_EMAIL/);
  });

  it('keeps an empty secret', () => {
    expect(decryptWith(key, encryptWith(key, 'v1', ''))).toBe('');
  });
});

describe('key file', () => {
  it('makes one key, readable by its owner only, and keeps giving that one', () => {
    const key = createKeyFile(keyFile(), newKey());
    expect(createKeyFile(keyFile(), newKey())).toBe(key);
    if (process.platform !== 'win32') expect(statSync(keyFile()).mode & 0o777).toBe(0o600);
  });

  it('replaces a blank file, and never one that holds something', () => {
    writeFileSync(keyFile(), '\n');
    const key = createKeyFile(keyFile(), newKey());
    expect(readKeyFile(keyFile())).toBe(key);
    writeFileSync(keyFile(), 'half a ke');
    expect(() => readKeyFile(keyFile())).toThrow(/valid encryption key/);
    expect(() => createKeyFile(keyFile(), newKey())).toThrow(/valid encryption key/);
    expect(readFileSync(keyFile(), 'utf8')).toBe('half a ke');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('does not take a file it may not read for a missing one', () => {
    writeFileSync(keyFile(), OLD);
    chmodSync(keyFile(), 0o000);
    expect(() => createKeyFile(keyFile(), newKey())).toThrow(/Cannot read/);
  });
});

describe('the key of an install on a personal computer', () => {
  it('goes to the keychain on a new install, with nothing secret on disk', async () => {
    const keychain = new FakeKeychain();
    const made = await master(keychain).open();
    expect(made).toMatchObject({ from: 'vault', created: true });
    expect([...keychain.entries.values()]).toEqual([made.key]);
    expect(readdirSync(dir)).toEqual(['.key_in_keychain.json']);
    expect(readFileSync(pointerFile(), 'utf8')).not.toContain(made.key);
    expect(await master(keychain).open()).toEqual({ key: made.key, from: 'vault' });
  });

  it('copies an existing key, keeps its file, and says that the file can go', async () => {
    writeFileSync(keyFile(), OLD);
    const keychain = new FakeKeychain();
    expect(await master(keychain).open()).toEqual({ key: OLD, from: 'vault', moved: true });
    expect(readFileSync(keyFile(), 'utf8')).toBe(OLD);
    expect(master(keychain).leftover(OLD)).toBe('same');
    rmSync(keyFile());
    expect(await master(keychain).open()).toEqual({ key: OLD, from: 'vault' });
  });

  it('only looks when asked to find: nothing is made or moved', async () => {
    const keychain = new FakeKeychain();
    expect(await master(keychain).find()).toBeNull();
    writeFileSync(keyFile(), OLD);
    expect(await master(keychain).find()).toEqual({ key: OLD, from: 'file' });
    expect(keychain.entries.size).toBe(0);
    expect(existsSync(pointerFile())).toBe(false);
  });

  it('stays in the file where there is no keychain, or it is locked', async () => {
    const locked = new FakeKeychain();
    locked.locked = true;
    const made = await master(null).open();
    expect(made).toMatchObject({ from: 'file', created: true });
    expect(await master(locked).open()).toEqual({ key: made.key, from: 'file', why: 'locked' });
    expect(existsSync(pointerFile())).toBe(false);
  });

  it('does not trust a keychain that gives back something else', async () => {
    writeFileSync(keyFile(), OLD);
    const keychain = new FakeKeychain();
    keychain.get = async () => 'b'.repeat(64);
    expect(await master(keychain).open()).toMatchObject({ key: OLD, from: 'file', why: expect.stringMatching(/give the key back/) });
    expect(keychain.entries.size).toBe(0);
    expect(existsSync(pointerFile())).toBe(false);
  });

  it('never makes a second key when the keychain is locked, empty, wrong or turned off', async () => {
    const keychain = new FakeKeychain();
    await master(keychain).open();
    const [entry] = keychain.entries.keys();
    const refuse = async (vault: CredentialVault | null, why: RegExp) => {
      const attempt = master(vault).open();
      await expect(attempt).rejects.toThrow(/Cannot reach the key/);
      await expect(attempt).rejects.toThrow(why);
      expect(existsSync(keyFile())).toBe(false);
    };
    keychain.locked = true;
    await refuse(keychain, /locked/);
    await refuse(null, /does not use/);
    keychain.locked = false;
    keychain.entries.set(entry!, 'b'.repeat(64));
    await refuse(keychain, /different key/);
    keychain.entries.clear();
    await refuse(keychain, /no key for this install/);
    expect(keychain.entries.size).toBe(0);
  });

  it('goes back to the file while the keychain is locked, if the file holds that key', async () => {
    writeFileSync(keyFile(), OLD);
    const keychain = new FakeKeychain();
    await master(keychain).open();
    keychain.locked = true;
    expect(await master(keychain).open()).toMatchObject({ key: OLD, from: 'file', why: expect.stringMatching(/locked/) });
    writeFileSync(keyFile(), 'b'.repeat(64));
    await expect(master(keychain).open()).rejects.toThrow(/Cannot reach the key/);
    expect(master(keychain).leftover(OLD)).toBe('other');
  });

  it('gives two starts at once the same key', async () => {
    const keychain = new FakeKeychain();
    const keys = await Promise.all([master(keychain).open(), master(keychain).open(), master(keychain).open()]);
    expect(new Set(keys.map((k) => k.key)).size).toBe(1);
    expect([...keychain.entries.values()]).toEqual([keys[0]!.key]);
  });

  it('keeps two installs on one computer apart', async () => {
    const keychain = new FakeKeychain();
    const one = await master(keychain).open();
    rmSync(pointerFile());
    const two = await master(keychain).open();
    expect(two.key).not.toBe(one.key);
    expect(new Set(keychain.entries.values())).toEqual(new Set([one.key, two.key]));
  });

  it('refuses a damaged pointer rather than starting afresh', async () => {
    writeFileSync(pointerFile(), '{"entry":');
    await expect(master(new FakeKeychain()).open()).rejects.toThrow(/damaged/);
  });
});
