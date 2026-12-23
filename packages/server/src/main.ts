import { registerDb2 } from '@foxschema/db-db2';
import { startServer } from './api/server';
import { captureServerException, flushSentry, initSentryServer } from './platform/logger/sentry';

// Load a local .env (SSO credentials, UPDATE_FEED_URL, etc.) from the working
// directory if present — convenient for local dev. No-ops when there's no file.
try {
  process.loadEnvFile();
} catch {
  /* no .env file — fine */
}

initSentryServer();

// Db2 is an add-on to @foxschema/db; the app always ships it.
registerDb2();

// startServer is async now (Fastify's listen is). Without awaiting, a boot
// failure would surface as an unhandled rejection with no exit code.
startServer().catch(async (error: unknown) => {
  console.error(error);
  captureServerException(error, { component: 'boot' });
  await flushSentry();
  process.exit(1);
});
