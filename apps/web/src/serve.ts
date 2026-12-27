import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { startUiServer, getLogger, initSentryServer, flushSentry } from '@foxschema/server';
import { MasterKey, newKey } from '@foxschema/vault';

/**
 * Production web entry (Docker / self-host / CLI child process).
 * Serves the built Vite frontend AND /api from a single origin.
 *
 * createApp() (shared with the tests) is left exactly
 * as-is; static serving is layered on top in startUiServer().
 */

// Read a local .env if present (dev convenience); real deployments pass env directly.
try {
  process.loadEnvFile();
} catch {
  /* no .env file — fine */
}

initSentryServer();

// Ensure an install encryption key exists on first boot so initial installs
// work without manual env setup, and share it with the workflow engine when
// FOXFLOW_ENCRYPTION_KEY is not set separately.
if (!process.env.APP_ENCRYPTION_KEY) {
  const keyFile =
    process.env.APP_ENCRYPTION_KEY_FILE ||
    (process.env.APP_DB_PATH && process.env.APP_DB_PATH !== ':memory:'
      ? resolve(dirname(process.env.APP_DB_PATH), '.app_encryption_key')
      : '/data/.app_encryption_key');
  const master = new MasterKey(keyFile, null);
  // Outside the try: a key that exists but cannot be read stops the start. A
  // new one in its place would make every saved password unreadable.
  let key = (await master.find())?.key;
  if (!key) {
    try {
      const made = await master.open();
      key = made.key;
      if (made.created) console.log(`[fox] Generated APP_ENCRYPTION_KEY and saved to ${keyFile}`);
    } catch (err) {
      key = newKey();
      console.warn(
        `[fox] Generated an in-memory APP_ENCRYPTION_KEY (could not write ${keyFile}: ${err instanceof Error ? err.message : err}). Set APP_ENCRYPTION_KEY or mount /data to persist it.`
      );
    }
  }
  process.env.APP_ENCRYPTION_KEY = key;
}
if (!process.env.FOXFLOW_ENCRYPTION_KEY && process.env.APP_ENCRYPTION_KEY) {
  process.env.FOXFLOW_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY;
}

// This app owns its build output, so this entry is the right place to know
// where it is: src/ → ../dist. @foxschema/server deliberately has no default.
const staticDir = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');

const { port, close } = await startUiServer({ staticDir });
getLogger().info(
  { component: 'server', port, url: `http://localhost:${port}` },
  'Fox Schema listening'
);

const shutdown = async (signal: string) => {
  getLogger().info({ component: 'server', signal }, 'shutting down — closing connection pools');
  await close();
  await flushSentry();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
