/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM. The scheme says what the AES key is, and each payload starts
 * with its scheme, so one install can hold both:
 *   - v1: the key itself.
 *   - v2: HKDF(key, salt = email), so the same key with another email opens nothing.
 */
export type KeyScheme = 'v1' | 'v2';

export interface VaultKey {
  bytes: Buffer;
  /** The email v2 binds the key to, in any case. */
  email?: string;
}

function aesKey(scheme: KeyScheme, key: VaultKey): Buffer {
  if (scheme === 'v1') return key.bytes;
  const email = key.email?.trim().toLowerCase();
  if (!email) throw new Error('APP_USER_EMAIL is required for the email-bound (v2) key scheme.');
  return Buffer.from(hkdfSync('sha256', key.bytes, `foxschema:${email}`, 'foxschema-credential-key', 32));
}

/** Encrypts to "scheme:iv:authTag:ciphertext" (the last three in base64). */
export function encryptWith(key: VaultKey, scheme: KeyScheme, plaintext: string): string {
  const iv = randomBytes(12); // GCM standard nonce size
  const cipher = createCipheriv('aes-256-gcm', aesKey(scheme, key), iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [scheme, ...[iv, cipher.getAuthTag(), data].map((part) => part.toString('base64'))].join(':');
}

/** Throws on a wrong key or a changed payload. */
export function decryptWith(key: VaultKey, payload: string): string {
  const parts = payload.split(':');
  if (parts.length === 3) parts.unshift('v1'); // From before payloads named their scheme.
  const [scheme, ...rest] = parts;
  const [iv, tag, data] = rest.map((part) => Buffer.from(part, 'base64'));
  if (parts.length !== 4 || (scheme !== 'v1' && scheme !== 'v2') || iv?.length !== 12 || tag?.length !== 16 || !data) {
    throw new Error('Malformed encrypted payload.');
  }
  const decipher = createDecipheriv('aes-256-gcm', aesKey(scheme, key), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
