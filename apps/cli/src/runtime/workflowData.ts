/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Where an installed Fox keeps its workflows.
 *
 * Up to 0.3.89 they were in the package's own folder, which npm deletes on
 * every update. They now live in the data folder, and two steps bring older
 * ones there: `rescueWorkflowData` runs while npm replaces the package, and
 * `prepareWorkflowData` when the server starts.
 *
 * Also bundled alone as the package's install script (src/keep-workflows.ts):
 * Node built-ins only, nothing that needs an installed dependency.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_DB = 'workflow-engine.sqlite';
const FILES = 'workflow-files';
const LOGS = 'workflow-logs';
const DB_FAMILY = [WORKFLOW_DB, `${WORKFLOW_DB}-wal`, `${WORKFLOW_DB}-shm`, `${WORKFLOW_DB}-journal`];

export type InstallRoot = { kind: 'package'; dir: string } | { kind: 'source' } | { kind: 'unknown' };

/** The installed package this code runs from, or that it runs from a checkout. */
export function findInstallRoot(from: string = dirname(fileURLToPath(import.meta.url))): InstallRoot {
  for (let dir = from; ; dir = dirname(dir)) {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string; workspaces?: unknown };
      if (manifest.name === 'foxschema') return manifest.workspaces ? { kind: 'source' } : { kind: 'package', dir };
    } catch {
      // no manifest here, or not a readable one
    }
    if (dirname(dir) === dir) return { kind: 'unknown' };
  }
}

/**
 * Copy the database so that it is whole even while another Fox still writes to
 * it, and appears under its name only once complete.
 */
function copyDatabase(from: string, to: string): void {
  const partial = `${to}.${process.pid}.partial`;
  const discard = () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(partial + suffix, { force: true });
  };
  discard();
  // SQLite would replay a stray log into the new file.
  for (const suffix of ['-wal', '-shm', '-journal']) rmSync(to + suffix, { force: true });
  try {
    try {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const source = new DatabaseSync(from);
      try {
        source.exec('PRAGMA busy_timeout = 5000');
        source.exec(`VACUUM INTO '${partial.replaceAll("'", "''")}'`);
      } finally {
        source.close();
      }
    } catch {
      // No node:sqlite (Node 22 before 22.13), or a file it cannot read: copy as is.
      discard();
      copyFileSync(from, partial);
      if (existsSync(`${from}-wal`)) copyFileSync(`${from}-wal`, `${to}-wal`);
    }
    renameSync(partial, to);
  } finally {
    discard();
  }
}

/** Copy one folder's workflows to another. The database goes last: it marks the copy as complete. */
function copyWorkflowData(from: string, to: string, folders: string[]): void {
  mkdirSync(to, { recursive: true });
  for (const name of folders) {
    if (existsSync(join(from, name))) cpSync(join(from, name), join(to, name), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  }
  copyDatabase(join(from, WORKFLOW_DB), join(to, WORKFLOW_DB));
}

/**
 * Point the server at the workflows in `dataDir`, moving older ones there first.
 * Call it only when no Fox is running from this package.
 */
export function prepareWorkflowData(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  root: InstallRoot = findInstallRoot(),
  warn: (message: string) => void = console.warn
): void {
  // A chosen location stays, and a checkout keeps its own (docs/guides/workflow.md).
  if (env.FOXFLOW_DB_PATH?.trim() || root.kind === 'source') return;

  const target = join(dataDir, WORKFLOW_DB);
  const old = root.kind === 'package' ? root.dir : null;
  if (old && existsSync(join(old, WORKFLOW_DB))) {
    if (existsSync(target)) {
      warn(`Older workflows are still in ${join(old, WORKFLOW_DB)}. Fox uses the ones in ${target}.`);
    } else {
      const folders = [...(env.FOXFLOW_FILES_DIR?.trim() ? [] : [FILES]), ...(env.WORKFLOW_LOG_DIR?.trim() ? [] : [LOGS])];
      try {
        copyWorkflowData(old, dataDir, folders);
      } catch (error) {
        // Starting with no workflows would look like losing them: stay where they are.
        warn(`Could not move your workflows to ${dataDir}: ${(error as Error).message}. Updating Fox would delete them; copy ${join(old, WORKFLOW_DB)} first.`);
        return;
      }
      for (const name of [...DB_FAMILY, ...folders]) {
        try {
          rmSync(join(old, name), { recursive: true, force: true });
        } catch {
          // A leftover does no harm: the copy in the data folder is used.
        }
      }
    }
  }
  mkdirSync(dataDir, { recursive: true });
  env.FOXFLOW_DB_PATH = target;
}

/**
 * During an update npm keeps the replaced package beside the new one, as
 * `.foxschema-XXXXXXXX`, until install scripts have run. Take the workflows out
 * of it, into the new package, where the next start finds them. Not straight to
 * the data folder: under `sudo` that would be another person's.
 */
export function rescueWorkflowData(packageDir: string): boolean {
  if (existsSync(join(packageDir, WORKFLOW_DB))) return false;
  const beside = dirname(packageDir);
  const changed = (dir: string) =>
    Math.max(...DB_FAMILY.map((name) => statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0));
  const replaced = readdirSync(beside)
    .filter((name) => name.startsWith(`.${basename(packageDir)}-`))
    .map((name) => join(beside, name))
    .filter((dir) => existsSync(join(dir, WORKFLOW_DB)))
    .sort((a, b) => changed(b) - changed(a))[0];
  if (!replaced) return false;
  copyWorkflowData(replaced, packageDir, [FILES, LOGS]);
  return true;
}
