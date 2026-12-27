/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CredentialVault } from './credential-vault';
import { keyCheck, newKey } from './key';
import { createKeyFile, createPrivateFile, readKeyFile } from './key-file';

export interface FoundKey {
  key: string;
  /** Where this key was read from, or is now kept. */
  from: 'vault' | 'file';
  /** Why it is in the file and not in the vault, when there is a vault. */
  why?: string;
  /** Made just now. */
  created?: boolean;
  /** Copied from the file to the vault just now. */
  moved?: boolean;
}

/** Which entry of the vault holds the key. Not secret: it says where, and how to recognise it. */
interface Pointer {
  entry: string;
  check: string;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The key of an install that Fox makes by itself.
 *
 * It belongs in the system keychain (`vault`). A file beside the data is where
 * it was before, and where it stays on a machine without a keychain. A pointer
 * file beside that one names the keychain entry, so two installs on one
 * computer never share or overwrite a key.
 *
 * It never makes a key while an older one may still exist, and never deletes one.
 */
export class MasterKey {
  private readonly pointerFile: string;

  constructor(
    private readonly keyFile: string,
    private readonly vault: CredentialVault | null
  ) {
    this.pointerFile = join(dirname(keyFile), '.key_in_keychain.json');
  }

  /** The install's key, or null when it never had one. Throws when it has one that cannot be reached. */
  async find(): Promise<FoundKey | null> {
    const pointer = this.pointer();
    if (!pointer) {
      const key = readKeyFile(this.keyFile);
      return key ? { key, from: 'file' } : null;
    }
    let why = 'Fox does not use the system keychain here';
    if (this.vault) {
      try {
        const key = await this.vault.get(pointer.entry);
        if (key && keyCheck(key) === pointer.check) return { key, from: 'vault' };
        why = key ? 'the keychain holds a different key' : 'the keychain has no key for this install';
      } catch (err) {
        why = `the keychain did not answer: ${messageOf(err)}`;
      }
    }
    const left = readKeyFile(this.keyFile);
    if (left && keyCheck(left) === pointer.check) return { key: left, from: 'file', why };
    throw new Error(
      `Cannot reach the key that protects saved passwords (${why}). Unlock the keychain of the account that set Fox up and try again, or set FOXSCHEMA_KEY to the key. ` +
        `To start over with a new key, and enter saved passwords again, delete ${this.pointerFile}`
    );
  }

  /** The install's key, made if it never had one, and kept in the vault if there is one. */
  async open(): Promise<FoundKey> {
    const found = await this.find();
    if (found && this.pointer()) return found;
    const key = found?.key ?? newKey();
    const why = this.vault ? await this.keepIn(this.vault, key) : undefined;
    if (why === null) return { key, from: 'vault', ...(found ? { moved: true } : { created: true }) };
    // Another start may have kept its key between the look and now.
    const theirs = await this.find();
    if (theirs) return { why, ...theirs };
    const kept = createKeyFile(this.keyFile, key);
    return { key: kept, from: 'file', why, created: kept === key };
  }

  /** What the key file holds, beside the key in use: that `same` key, which can go, or an`other`. */
  leftover(inUse: string): 'same' | 'other' | null {
    const left = readKeyFile(this.keyFile);
    if (!left) return null;
    return keyCheck(left) === keyCheck(inUse) ? 'same' : 'other';
  }

  /** Null once the vault has given the same key back and the pointer is on disk; otherwise why not. */
  private async keepIn(vault: CredentialVault, key: string): Promise<string | null> {
    const entry = `install-${randomUUID()}`;
    let why: string;
    try {
      await vault.set(entry, key);
      if ((await vault.get(entry)) !== key) why = 'the keychain did not give the key back';
      else if (createPrivateFile(this.pointerFile, JSON.stringify({ entry, check: keyCheck(key) } satisfies Pointer))) return null;
      else why = 'another start of Fox was first';
    } catch (err) {
      why = messageOf(err);
    }
    // Nothing points to our entry, if there is one.
    await vault.delete(entry).catch(() => undefined);
    return why;
  }

  private pointer(): Pointer | null {
    let text: string;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name beside the install's own key file
      text = readFileSync(this.pointerFile, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    try {
      const { entry, check } = JSON.parse(text) as Partial<Pointer>;
      if (typeof entry === 'string' && typeof check === 'string') return { entry, check };
    } catch {
      // Said below.
    }
    throw new Error(`${this.pointerFile} is damaged, so Fox cannot tell which key is its own. Restore it from a backup, or set FOXSCHEMA_KEY to the key.`);
  }
}
