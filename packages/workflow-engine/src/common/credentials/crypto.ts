/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow engine — moved from FoxAgent (packages/common/src/credentials/crypto.ts).
 */
import { timingSafeEqual } from 'node:crypto';
import { decryptWith, encryptWith } from '@foxschema/vault';

// The encryption is `packages/vault`'s, always with its scheme `v1`: the key itself.
const SCHEME = 'v1';
const KEY_BYTES = 32;

export class CryptoError extends Error {}

/**
 * Decode a configured key. Accepts base64 or hex; must decode to exactly 32
 * bytes. Kept explicit so a misconfigured key fails loudly at boot, not on the
 * first decrypt.
 */
export function decodeKey(raw: string): Buffer {
  const trimmed = raw.trim();
  const candidates: Buffer[] = [];
  try {
    candidates.push(Buffer.from(trimmed, 'base64'));
  } catch {
    // ignore — try hex next
  }
  if (/^[0-9a-fA-F]+$/.test(trimmed)) {
    candidates.push(Buffer.from(trimmed, 'hex'));
  }
  const key = candidates.find((b) => b.length === KEY_BYTES);
  if (!key) {
    throw new CryptoError(
      `encryption key must decode to ${KEY_BYTES} bytes (base64 or hex)`,
    );
  }
  return key;
}

/** Encrypt UTF-8 plaintext. Returns `v1:<iv>:<tag>:<ciphertext>` (all base64). */
export function encrypt(plaintext: string, key: Buffer): string {
  assertKey(key);
  return encryptWith({ bytes: key }, SCHEME, plaintext);
}

/** Decrypt a `v1:` payload. Throws CryptoError on a wrong key or tampering. */
export function decrypt(payload: string, key: Buffer): string {
  assertKey(key);
  // The vault also reads older and email-bound payloads, which this store never held.
  if (!payload.startsWith(`${SCHEME}:`)) throw new CryptoError('unrecognized ciphertext format');
  try {
    return decryptWith({ bytes: key }, payload);
  } catch {
    throw new CryptoError('decryption failed (wrong key or corrupted data)');
  }
}

/** Constant-time compare for secret-equality checks (e.g. shared webhook tokens). */
export function secretEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new CryptoError(`key must be ${KEY_BYTES} bytes, got ${key.length}`);
  }
}
