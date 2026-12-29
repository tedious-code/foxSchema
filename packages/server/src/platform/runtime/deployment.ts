/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which deployment shape this process is running as.
 *
 * The answer decides more than which auth guard is installed: a handful of
 * routes are only safe when the caller is the person sitting at the machine
 * (probing an arbitrary metadata-DB URL, installing a driver, self-updating).
 * Those checks used to be described in comments while the code did nothing, so
 * the predicate lives here where a route can actually call it.
 *
 * Read per call rather than captured at import: tests flip the variable, and a
 * module-load snapshot silently ignores them.
 */

function hasEnvSsoConfigured(): boolean {
  return Boolean(
    process.env.SSO_GOOGLE_CLIENT_ID?.trim() ||
      process.env.SSO_MICROSOFT_CLIENT_ID?.trim() ||
      process.env.SSO_GITHUB_CLIENT_ID?.trim() ||
      process.env.SSO_CLERK_CLIENT_ID?.trim()
  );
}

/**
 * A personal install (desktop app, `fox open`) rather than a shared server.
 * `LOCAL_SINGLE_USER=false` declares a shared server.
 *
 * In production (`NODE_ENV=production`) or when SSO env vars are configured,
 * this fails closed (`false`) unless `LOCAL_SINGLE_USER=true` is explicitly
 * set, so an ops-managed deployment never silently opens machine-level routes.
 *
 * This no longer decides whether anyone signs in: every install does. It
 * decides only which machine-level actions a signed-in user may take.
 */
export function isLocalSingleUser(): boolean {
  if (process.env.LOCAL_SINGLE_USER === 'false') return false;
  if (process.env.LOCAL_SINGLE_USER === 'true') return true;
  if (process.env.NODE_ENV === 'production' || hasEnvSsoConfigured()) {
    return false;
  }
  return true;
}

/**
 * Whether the database drivers belong to the program that ships Fox, which set
 * `FOXSCHEMA_MANAGED_DRIVERS=true` (the desktop app). Its folder is read-only
 * and signed, so installing, updating or removing a driver cannot work there.
 */
export function driversManaged(): boolean {
  return process.env.FOXSCHEMA_MANAGED_DRIVERS === 'true';
}

export const MANAGED_DRIVERS_ERROR =
  'The database drivers come with this app and cannot be installed, updated or removed here.';

export const MANAGED_UPDATE_ERROR =
  'This copy of Fox Schema is part of the desktop app and is updated with it.';

/**
 * A missing-driver error as the desktop app can say it: the engine package
 * ends it with an `npm install`, which does nothing for a driver that has to
 * come with the app. The start stays, because the web app reads the package
 * name from it.
 */
export function withoutDriverInstall(message: string): string {
  if (!driversManaged()) return message;
  return message.replace(
    /^(Database driver "[^"]+" is not installed for [^.]+)\. Install it with:[\s\S]*$/,
    '$1. This app does not include it. To use this database, run Fox Schema from npm or Docker instead.'
  );
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Whether a listen address is reachable only from this machine. */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(h) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** Where to listen when nobody says: the network in production (Docker), this machine otherwise. */
export function defaultListenHost(): string {
  return process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
}

/**
 * Refuse to serve the network without production settings.
 *
 * Outside `NODE_ENV=production` Fox encrypts saved credentials with a fixed
 * development key when `APP_ENCRYPTION_KEY` is unset, sends its session cookie
 * without the Secure flag, and lets a request from this machine skip the
 * first-run setup code. Harmless on loopback; on a network address it is a
 * server anyone nearby can read the secrets of. `FOX_INSECURE_DEV=1` is the
 * deliberate opt-in for a development server on a network you trust.
 */
export function assertListenPosture(host: string): void {
  if (isLoopbackHost(host) || process.env.NODE_ENV === 'production' || process.env.FOX_INSECURE_DEV === '1') return;
  throw new Error(
    `Fox will not listen on ${host} outside production: it would encrypt saved credentials with a ` +
      'development key and send its session cookie without the Secure flag. Set NODE_ENV=production ' +
      '(with APP_ENCRYPTION_KEY) to serve on the network, or FOX_INSECURE_DEV=1 for a development server on a network you trust.'
  );
}
