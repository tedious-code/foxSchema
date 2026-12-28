/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseKey } from './key';

/**
 * The key in this file, or null when there is no file or it is blank. A file
 * that cannot be read, or that holds something else, throws: a new key in its
 * place would make every saved password unreadable.
 */
export function readKeyFile(file: string): string | null {
  let text: string;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the install's own key file, set by its operator
    text = readFileSync(file, 'utf8').trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Cannot read the encryption key in ${file}: ${err instanceof Error ? err.message : err}`);
  }
  if (!text) return null;
  try {
    parseKey(text);
  } catch {
    throw new Error(`${file} does not hold a valid encryption key. Restore the original file: saved passwords cannot be read without it.`);
  }
  return text;
}

/** Makes a file only its owner can read. False when there is one already; never half a file. */
export function createPrivateFile(file: string, text: string): boolean {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- as above
  mkdirSync(dirname(file), { recursive: true });
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- as above
    writeFileSync(file, `${text}\n`, { mode: 0o600, flag: 'wx' });
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return false;
    // A full disk leaves the start of one, which the next start would refuse.
    if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'EIO') rmSync(file, { force: true });
    throw err;
  }
}

/** Keeps a key in a file. If another start wrote one first, that one is the answer. */
export function createKeyFile(file: string, key: string): string {
  if (createPrivateFile(file, key)) return key;
  const there = readKeyFile(file);
  if (there) return there;
  // Blank: left by a start that was cut off.
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- as above
  writeFileSync(file, `${key}\n`);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- as above
  chmodSync(file, 0o600);
  return key;
}
