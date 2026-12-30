/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Entry file for a Hostinger Node.js website: the published `foxschema`
 * package, set up as a public demo. See README.md in this folder.
 */
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = dirname(fileURLToPath(import.meta.url));

function stop(message) {
  console.error(`[fox-demo] ${message}`);
  process.exit(1);
}

// The key encrypts the saved database passwords. One made up at start would be
// lost with the next deploy, and those passwords with it.
if (!/^[0-9a-f]{64}$/i.test(process.env.APP_ENCRYPTION_KEY ?? '')) {
  stop('Set APP_ENCRYPTION_KEY to 64 hex characters in the website’s environment variables.');
}

// Each deploy replaces the app's folder, so Fox's own data must live outside it.
const data = resolve(process.env.FOX_DATA_DIR || join(homedir(), 'fox-demo-data'));
mkdirSync(data, { recursive: true, mode: 0o700 });
const fromApp = relative(realpathSync(app), realpathSync(data));
if (!fromApp.startsWith('..')) stop(`FOX_DATA_DIR (${data}) is inside the app, which every deploy replaces.`);

const defaults = {
  NODE_ENV: 'production',
  APP_DB_PATH: join(data, 'foxschema.db'),
  FOXFLOW_DB_PATH: join(data, 'workflow-engine.sqlite'),
  FOXFLOW_FILES_DIR: join(data, 'workflow-files'),
  WORKFLOW_LOG_DIR: join(data, 'workflow-logs'),
  // A demo runs the version it was tested with, and mails nobody.
  UPDATE_FEED_URL: 'off',
  SIGNUP_WEBHOOK_URL: 'off',
  FOX_VERIFY_MAIL_URL: 'off',
  FOX_ACCOUNT_MAIL_URL: 'off',
};
for (const [name, value] of Object.entries(defaults)) process.env[name] ||= value;

const fox = join(app, 'node_modules', 'foxschema');
process.env.STATIC_DIR ||= join(fox, 'ui-dist');
await import(pathToFileURL(join(fox, 'dist', 'ui-server.js')).href);
