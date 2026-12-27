import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FoundKey } from '@foxschema/vault';
import { readConfig, writeConfig, DEFAULT_DB_PATH } from './config';
import { installKey } from './keyring';
import { applyEnv } from './bootstrap';
import { DATA_DIR } from './paths';

/**
 * Fox's databases hold accounts, sign-ins and query history, and SQLite makes
 * files every account on the computer may read. Closing the folder covers them
 * and whatever SQLite adds beside them, for an install that exists already too.
 */
export function makePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Someone else's folder, shared on purpose: not ours to close, and no reason not to start.
  }
}

/**
 * Ensure encryption + metadata DB env is ready for the browser UI launcher.
 *
 * The key is the one `findKey` finds. A first start makes it, and an older
 * install's key file is copied to the keychain (see `MasterKey`). Without any
 * of those, APP_ENCRYPTION_KEY from the environment is used as it is.
 *
 * Answers with that install key, or null for a key from `fox setup` or the environment.
 */
export async function ensureUiEnv(): Promise<FoundKey | null> {
  makePrivateDir(DATA_DIR);

  if (process.env.FOXSCHEMA_KEY || process.env.APP_ENCRYPTION_KEY) {
    // Out of reach is no reason to stop here: there is a key.
    await applyEnv().catch(() => undefined);
    return null;
  }

  const c = readConfig();
  let found: FoundKey | null;
  if (c.setupComplete && c.email) {
    try {
      await applyEnv();
      return null;
    } catch (err) {
      // Use what the app already worked with here, but never make another key beside it.
      found = await installKey().find().catch(() => null);
      if (!found) throw err;
    }
  } else {
    found = await installKey().open();
  }

  process.env.APP_ENCRYPTION_KEY = found.key;
  process.env.APP_KEY_SCHEME = 'v1';
  process.env.APP_DB_ENGINE = c.dbEngine || 'sqlite';
  const dbPath = c.dbPath || DEFAULT_DB_PATH;
  mkdirSync(dirname(dbPath), { recursive: true });
  process.env.APP_DB_PATH = dbPath;
  process.env.EDITION = process.env.EDITION || 'community';
  process.env.LOCAL_SINGLE_USER = 'true';

  if (!c.setupComplete) {
    writeConfig({
      setupComplete: true,
      email: c.email || '',
      dbEngine: 'sqlite',
      dbPath,
      dbUrl: '',
      keyScheme: 'v1',
    });
  }

  return found;
}
