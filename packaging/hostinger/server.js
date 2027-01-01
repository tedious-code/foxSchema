/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Entry file for a Hostinger Node.js website: the published `foxschema`
 * package, set up as a public demo. See README.md in this folder.
 */
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isKey, serveKeyPage } from './key-page.js';

const app = dirname(fileURLToPath(import.meta.url));

function stop(message) {
  console.error(`[fox-demo] ${message}`);
  process.exit(1);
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
// The key encrypts the saved database passwords. One made up at start would be
// lost with the next deploy, and those passwords with it, so the site asks for it.
if (isKey(process.env.APP_ENCRYPTION_KEY)) {
  process.env.APP_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY.trim();
  // No top-level `await`: Hostinger's web server loads this file with require(),
  // which refuses a module that has one.
  import(pathToFileURL(join(fox, 'dist', 'ui-server.js')).href).catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  const length = (process.env.APP_ENCRYPTION_KEY ?? '').trim().length;
  console.error(
    `[fox-demo] APP_ENCRYPTION_KEY ${length ? `has ${length} characters and is not a key` : 'is not set'}: it must be 64 hex characters. The website shows how to set it.`
  );
  serveKeyPage(existsSync(process.env.APP_DB_PATH));
}
