/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `foxschema serve`: the UI server in the foreground, owned by the program
 * that started it (the desktop app).
 *
 * `open` starts a detached server that outlives the terminal, and replaces an
 * outdated one. An app needs the opposite: a server that ends with it, and
 * never at another window's expense. So `serve`:
 *   - prints one `foxschema-ready {…}` line when the page can be loaded, or
 *     `foxschema-running {…}` and exits when Fox is already running;
 *   - stops when its stdin closes, which also happens when the owner crashes;
 *   - never stops a server it did not start.
 *
 * Both lines carry a one-time sign-in link while the install has no account
 * (see runtime/launchLink.ts), so the reader must not log them.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ensureUiEnv } from '../runtime/ensureUiEnv';
import { prepareWorkflowData } from '../runtime/workflowData';
import { launchAddress } from '../runtime/launchLink';
import { readCliPackageVersion } from '../runtime/packageVersion';
import { DATA_DIR, DEFAULT_UI_PORT, PORT_FILE } from '../runtime/paths';
import { resolveStaticDir, resolveUiServerEntry } from '../runtime/resolvePaths';
import {
  clearLock,
  isHealthy,
  isProcessAlive,
  isUiShellPresent,
  probeRunningVersion,
  readManagedPid,
  resolveListenPort,
  uiServerEnv,
  writeLock,
} from './open';

export const READY_PREFIX = 'foxschema-ready ';
export const RUNNING_PREFIX = 'foxschema-running ';

/** How long a shutdown may take before the process ends anyway. */
const SHUTDOWN_LIMIT_MS = 8_000;

export interface ServeOptions {
  port?: number;
}

/** The port of a Fox server on this machine that already uses this install's data. */
export async function findRunningServer(preferred: number): Promise<number | null> {
  const ports = [preferred];
  const pid = readManagedPid();
  if (pid && isProcessAlive(pid)) {
    try {
      const recorded = Number(readFileSync(PORT_FILE, 'utf8').trim());
      if (Number.isInteger(recorded) && recorded > 0) ports.unshift(recorded);
    } catch {
      /* no port recorded */
    }
  }
  for (const port of new Set(ports)) {
    if ((await isHealthy(port)) && (await isUiShellPresent(port))) return port;
  }
  return null;
}

/**
 * Stop with the owner. Its end of the pipe closes when it quits or crashes.
 * `emit`, not `kill`: on Windows a signal to oneself ends the process at once,
 * without the server's own shutdown.
 */
export function stopWithOwner(
  stdin: NodeJS.ReadableStream = process.stdin,
  stop: () => void = () => void process.emit('SIGTERM')
): void {
  let stopping = false;
  const onGone = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), SHUTDOWN_LIMIT_MS).unref();
    stop();
  };
  stdin.on('end', onGone);
  stdin.on('close', onGone);
  stdin.on('error', onGone);
  stdin.resume();
}

export async function runServe(opts: ServeOptions = {}): Promise<void> {
  const preferred = opts.port ?? DEFAULT_UI_PORT;
  const version = readCliPackageVersion();

  const running = await findRunningServer(preferred);
  if (running) {
    const target = await launchAddress(`http://localhost:${running}`);
    const runningVersion = await probeRunningVersion(running);
    console.log(RUNNING_PREFIX + JSON.stringify({ url: target.url, port: running, version: runningVersion }));
    return;
  }

  const { port } = await resolveListenPort(preferred, opts.port == null);
  await ensureUiEnv();
  prepareWorkflowData(DATA_DIR);
  for (const [key, value] of Object.entries(uiServerEnv(port, resolveStaticDir(), version))) {
    // Assigning undefined to process.env stores the text "undefined".
    if (value !== undefined) process.env[key] = value;
  }

  stopWithOwner();
  // The server entry resolves once it is listening, and exits the process if it cannot.
  const entry = resolveUiServerEntry().args.at(-1)!;
  await import(pathToFileURL(entry).href);

  // So `foxschema open` finds this server and `foxschema stop` can stop it.
  writeLock(process.pid, port);
  process.on('exit', () => {
    if (readManagedPid() === process.pid) clearLock();
  });

  const target = await launchAddress(`http://localhost:${port}`);
  console.log(READY_PREFIX + JSON.stringify({ url: target.url, port, version }));
}
