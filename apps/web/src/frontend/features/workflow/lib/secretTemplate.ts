/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Whether a setting names a secret, which FoxSchema's own steps refuse.
 */
export function hasSecretTemplate(value: string): boolean {
  let cursor = 0;
  while (cursor < value.length) {
    const start = value.indexOf('{{', cursor);
    if (start === -1) return false;
    const end = value.indexOf('}}', start + 2);
    if (end === -1) return false;
    const inner = value.slice(start + 2, end).trim().toLowerCase();
    if (inner === 'secrets' || inner.startsWith('secrets.')) return true;
    cursor = end + 2;
  }
  return false;
}
