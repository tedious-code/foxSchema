import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { readConfig, DEFAULT_DB_PATH } from './config';
import { getDek, readLocalKeyFile } from './keyring';

/**
 * Push the stored config + key into process.env so the shared backend modules
 * (getStore / crypto / connection-store) — which read everything from env — run
 * unchanged in the CLI and the server.
 * Returns false if the key couldn't be resolved.
 */
export function applyEnv(): boolean {
  const c = readConfig();
  // With an email the key is in the keychain; without one it is in the file the
  // app made on its first start, and the app reads that same file.
  const dek = process.env.FOXSCHEMA_KEY || (c.email ? getDek(c.email) : readLocalKeyFile()) || '';
  if (dek) process.env.APP_ENCRYPTION_KEY = dek;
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
  return !!dek;
}

/**
 * Guard for commands that need the store: ensure setup ran and apply env.
 *
 * The one place these two checks live. `getContext()` used to repeat them with
 * its own wording, and the two had already drifted apart.
 */
export function requireReady(): void {
  const ready = checkReady();
  if (ready.ready) return;
  if (ready.reason === 'not-set-up') {
    throw new Error('Not set up yet — start the app once with `foxschema`, or run `fox setup`.');
  } else {
    throw new Error(
      'Encryption key unavailable (keychain locked or on a different machine). ' +
        'Re-run `fox setup`, or set FOXSCHEMA_KEY for headless use.'
    );
  }
}

/**
 * Non-throwing counterpart to requireReady(), for the TUI: a thrown error there
 * would crash the whole interactive session instead of landing on a helpful
 * screen. Line commands use requireReady(), directly or through getContext().
 */
export function checkReady(): { ready: true } | { ready: false; reason: 'not-set-up' | 'key-unreachable' } {
  // A key is all it takes: FOXSCHEMA_KEY alone is how a server with no keychain runs.
  if (applyEnv()) return { ready: true };
  return { ready: false, reason: readConfig().setupComplete ? 'key-unreachable' : 'not-set-up' };
}
