import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Entry } from '@napi-rs/keyring';
import { LOCAL_KEY_FILE } from './paths';

// The per-install Data Encryption Key (DEK) lives in the OS keychain (macOS
// Keychain / Windows Credential Manager / Linux Secret Service), keyed by email
// — never written to disk. Mirrors the CLI/local-server key model.
const SERVICE = 'com.foxschema.cli';

/** 32-byte key as 64 hex chars — the shape APP_ENCRYPTION_KEY expects. */
export function randomKeyHex(): string {
  return randomBytes(32).toString('hex');
}

export function getDek(email: string): string | null {
  try {
    return new Entry(SERVICE, email).getPassword();
  } catch {
    // Not found, or no keychain access on this host.
    return null;
  }
}

/** The key `foxschema open` makes for an install that never ran `fox setup`. */
export function readLocalKeyFile(): string | null {
  try {
    const raw = readFileSync(LOCAL_KEY_FILE, 'utf8').trim();
    return /^[0-9a-fA-F]{64}$/.test(raw) ? raw.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function setDek(email: string, dek: string): void {
  new Entry(SERVICE, email).setPassword(dek);
}
