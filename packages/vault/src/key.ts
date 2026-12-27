/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { createHash, randomBytes } from 'node:crypto';

/** A new 32-byte key as 64 hex characters. */
export function newKey(): string {
  return randomBytes(32).toString('hex');
}

/** The 32 bytes of a key written as 64 hex characters or as base64. */
export function parseKey(text: string): Buffer {
  const raw = text.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('An encryption key must be 32 bytes (64 hex characters, or base64).');
  return key;
}

/** Tells two keys apart without holding either. A random 32-byte key cannot be guessed from it. */
export function keyCheck(key: string): string {
  return createHash('sha256').update('foxschema-key-check:').update(parseKey(key)).digest('hex').slice(0, 16);
}
