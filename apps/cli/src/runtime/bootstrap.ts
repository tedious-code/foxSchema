import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { readConfig, DEFAULT_DB_PATH } from './config';
import type { FoundKey } from '@foxschema/vault';
import { installKey, systemKeychain } from './keyring';

/**
 * The key this install's saved passwords are encrypted with, or null when it
 * never had one. Throws, with the reason, when it has one that cannot be reached.
 */
export async function findKey(): Promise<Pick<FoundKey, 'key' | 'why'> & { from: FoundKey['from'] | 'env' } | null> {
  if (process.env.FOXSCHEMA_KEY) return { key: process.env.FOXSCHEMA_KEY, from: 'env' };
  const { email } = readConfig();
  // `fox setup` keeps the key under the email it was given.
  if (!email) return installKey().find();
  let why = 'FOXSCHEMA_KEYCHAIN is off';
  const keychain = systemKeychain();
  if (keychain) {
    try {
      const key = await keychain.get(email);
      if (key) return { key, from: 'vault' };
      why = `the system keychain has none for ${email}`;
    } catch (err) {
      why = `the system keychain did not answer: ${err instanceof Error ? err.message : err}`;
    }
  }
  throw new Error(
    `Cannot reach the key that protects saved passwords (${why}). Unlock the keychain and try again, or set FOXSCHEMA_KEY to the key. ` +
      'To start over with a new key, and enter saved passwords again, run `foxschema setup`.'
  );
}

/**
 * Push the stored config + key into process.env so the shared backend modules
 * (getStore / crypto / connection-store) — which read everything from env — run
 * unchanged in the CLI and the server.
 * Returns false if this install has no key yet; throws if its key cannot be reached.
 */
export async function applyEnv(): Promise<boolean> {
  const c = readConfig();
  if (c.email) process.env.APP_USER_EMAIL = c.email;
  // The email-bound scheme needs an email. A key from the environment comes
  // without one until `fox setup`, and then nothing could be encrypted.
  process.env.APP_KEY_SCHEME = c.email || process.env.APP_USER_EMAIL ? c.keyScheme : 'v1';
  process.env.APP_DB_ENGINE = c.dbEngine;
  if (c.dbEngine === 'sqlite') {
    const dbPath = c.dbPath || DEFAULT_DB_PATH;
    mkdirSync(dirname(dbPath), { recursive: true }); // node:sqlite won't create the dir
    process.env.APP_DB_PATH = dbPath;
  } else if (c.dbUrl) {
    process.env.APP_DB_URL = c.dbUrl;
  }
  process.env.EDITION = process.env.EDITION || 'community';
  const found = await findKey();
  if (found) process.env.APP_ENCRYPTION_KEY = found.key;
  return !!found;
}

/**
 * Guard for commands that need the store: ensure setup ran and apply env.
 *
 * The one place these two checks live. `getContext()` used to repeat them with
 * its own wording, and the two had already drifted apart.
 */
export async function requireReady(): Promise<void> {
  const ready = await checkReady();
  if (ready.ready) return;
  throw new Error(ready.why ?? 'Not set up yet — start the app once with `foxschema`, or run `fox setup`.');
}

/** `why`: this install has a key that cannot be reached. Without it, it was never set up. */
export type Ready = { ready: true } | { ready: false; why?: string };

/**
 * Non-throwing counterpart to requireReady(), for the TUI: a thrown error there
 * would crash the whole interactive session instead of landing on a helpful
 * screen. Line commands use requireReady(), directly or through getContext().
 */
export async function checkReady(): Promise<Ready> {
  try {
    // A key is all it takes: FOXSCHEMA_KEY alone is how a server with no keychain runs.
    return (await applyEnv()) ? { ready: true } : { ready: false };
  } catch (err) {
    return { ready: false, why: err instanceof Error ? err.message : String(err) };
  }
}
