import { CONFIG_FILE, readConfig, writeConfig, DEFAULT_DB_PATH, type CliConfig } from './config';
import { newKey } from '@foxschema/vault';
import { installKey, systemKeychain } from './keyring';

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export interface SetupResult {
  cfg: CliConfig;
  created: boolean; // true when a new key was generated, false when an existing one was reused
}

function noKeychain(err: unknown): never {
  throw new Error(
    `Couldn't use the OS keychain for the key (${err instanceof Error ? err.message : err}). ` +
      'On a headless server that is new, set FOXSCHEMA_KEY to a 64-hex key and skip setup.'
  );
}

/**
 * Core "bind email -> encryption key -> config" logic, extracted so both the
 * line `fox setup` command and the TUI's inline setup screen share one path
 * instead of duplicating keyring/config handling.
 */
export async function performSetup(email: string): Promise<SetupResult> {
  const trimmed = email.trim().toLowerCase();
  if (!EMAIL_RE.test(trimmed)) throw new Error('Invalid email.');

  const existing = readConfig();
  if (existing.email && existing.email !== trimmed) {
    throw new Error(
      `Fox is set up here with ${existing.email}, and saved passwords can only be read with that email. ` +
        `To start over with another, and enter saved passwords again, delete ${CONFIG_FILE} first.`
    );
  }
  let keyScheme = existing.keyScheme || 'v2';
  let created = false;
  const keychain = systemKeychain();
  if (!keychain) throw new Error('FOXSCHEMA_KEYCHAIN is off, and setup keeps the key in the keychain.');
  // The app was started before setup: its saved passwords are encrypted with the
  // key it made then. A new key would make every one of them unreadable.
  const inUse = existing.email ? null : (await installKey().find())?.key;
  // Throws when the keychain is locked: a key may be in there, and must not be replaced.
  const dek = await keychain.get(trimmed).catch(noKeychain);
  if (inUse) {
    if (dek && dek !== inUse) {
      throw new Error('Fox already works here, with a key of its own; the keychain holds a different key for this email. Setup is not needed.');
    }
    if (!dek) await keychain.set(trimmed, inUse).catch(noKeychain);
    keyScheme = 'v1';
  } else if (!dek) {
    await keychain.set(trimmed, newKey()).catch(noKeychain);
    keyScheme = 'v2';
    created = true;
  }

  const cfg: CliConfig = {
    setupComplete: true,
    email: trimmed,
    dbEngine: 'sqlite',
    dbPath: existing.dbPath || DEFAULT_DB_PATH,
    dbUrl: '',
    keyScheme,
  };
  writeConfig(cfg);
  return { cfg, created };
}
