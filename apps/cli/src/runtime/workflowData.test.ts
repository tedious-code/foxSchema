/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findInstallRoot, prepareWorkflowData, rescueWorkflowData, WORKFLOW_DB } from './workflowData';

let base: string;
let pkg: string;
let data: string;
const open: DatabaseSync[] = [];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "fox-wf'data-"));
  pkg = join(base, 'foxschema');
  data = join(base, 'data');
  mkdirSync(pkg);
});
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  rmSync(base, { recursive: true, force: true });
});

/** A database as a running engine leaves it: in WAL mode, with the row only in the log. */
function saveWorkflow(dir: string, name: string): DatabaseSync {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, WORKFLOW_DB));
  open.push(db);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE workflows (name TEXT)');
  db.prepare('INSERT INTO workflows VALUES (?)').run(name);
  return db;
}
function workflowsIn(dir: string): unknown[] {
  const db = new DatabaseSync(join(dir, WORKFLOW_DB));
  try {
    return db.prepare('SELECT name FROM workflows').all().map((row) => row.name);
  } finally {
    db.close();
  }
}
const installed = () => ({ kind: 'package', dir: pkg }) as const;

describe('prepareWorkflowData', () => {
  it('keeps the workflows of a new install in the data folder', () => {
    const env: NodeJS.ProcessEnv = {};
    prepareWorkflowData(data, env, installed());
    expect(env.FOXFLOW_DB_PATH).toBe(join(data, WORKFLOW_DB));
    expect(existsSync(data)).toBe(true);
  });

  it('moves the workflows, files and logs out of the package folder', () => {
    saveWorkflow(pkg, 'nightly').close();
    open.pop();
    mkdirSync(join(pkg, 'workflow-files', 'in'), { recursive: true });
    writeFileSync(join(pkg, 'workflow-files', 'in', 'a.csv'), 'a,b');
    mkdirSync(join(pkg, 'workflow-logs'));
    writeFileSync(join(pkg, 'workflow-logs', 'runs.json'), '{}');

    const env: NodeJS.ProcessEnv = {};
    prepareWorkflowData(data, env, installed());
    expect(workflowsIn(data)).toEqual(['nightly']);
    expect(readFileSync(join(data, 'workflow-files', 'in', 'a.csv'), 'utf8')).toBe('a,b');
    expect(existsSync(join(data, 'workflow-logs', 'runs.json'))).toBe(true);
    expect(readdirSync(pkg)).toEqual([]);
    expect(env.FOXFLOW_DB_PATH).toBe(join(data, WORKFLOW_DB));
  });

  it('replaces nothing in the data folder, and says where the older ones are', () => {
    saveWorkflow(pkg, 'older');
    saveWorkflow(data, 'current');
    const warn = vi.fn();
    prepareWorkflowData(data, {}, installed(), warn);
    expect(workflowsIn(data)).toEqual(['current']);
    expect(workflowsIn(pkg)).toEqual(['older']);
    expect(warn.mock.calls[0][0]).toContain(join(pkg, WORKFLOW_DB));
  });

  it('stays with the package folder when the move fails, rather than starting empty', () => {
    saveWorkflow(pkg, 'nightly');
    writeFileSync(data, 'a file where the data folder should be');
    const env: NodeJS.ProcessEnv = {};
    const warn = vi.fn();
    prepareWorkflowData(data, env, installed(), warn);
    expect(env.FOXFLOW_DB_PATH).toBeUndefined();
    expect(workflowsIn(pkg)).toEqual(['nightly']);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('leaves a chosen location and a source checkout alone', () => {
    saveWorkflow(pkg, 'nightly');
    const chosen: NodeJS.ProcessEnv = { FOXFLOW_DB_PATH: '/srv/fox.sqlite' };
    prepareWorkflowData(data, chosen, installed());
    expect(chosen.FOXFLOW_DB_PATH).toBe('/srv/fox.sqlite');
    const source: NodeJS.ProcessEnv = {};
    prepareWorkflowData(data, source, { kind: 'source' });
    expect(source.FOXFLOW_DB_PATH).toBeUndefined();
    expect(existsSync(data)).toBe(false);
    expect(workflowsIn(pkg)).toEqual(['nightly']);
  });
});

describe('rescueWorkflowData', () => {
  it('takes them from the package npm is replacing, even while Fox is running', () => {
    saveWorkflow(join(base, '.foxschema-Ab12Cd34'), 'nightly');
    mkdirSync(join(base, '.foxschema-Ab12Cd34', 'workflow-files'));
    writeFileSync(join(base, '.foxschema-Ab12Cd34', 'workflow-files', 'a.csv'), 'a');
    expect(rescueWorkflowData(pkg)).toBe(true);
    expect(workflowsIn(pkg)).toEqual(['nightly']);
    expect(existsSync(join(pkg, 'workflow-files', 'a.csv'))).toBe(true);
  });

  it('prefers the newest when a failed update left another behind', () => {
    for (const [dir, name, time] of [['.foxschema-zzzzzzzz', 'stale', 1000], ['.foxschema-aaaaaaaa', 'latest', 2000]] as const) {
      saveWorkflow(join(base, dir), name).close();
      open.pop();
      utimesSync(join(base, dir, WORKFLOW_DB), time, time);
    }
    rescueWorkflowData(pkg);
    expect(workflowsIn(pkg)).toEqual(['latest']);
  });

  it('does nothing on a first install, or for another package', () => {
    saveWorkflow(join(base, '.other-Ab12Cd34'), 'not ours');
    expect(rescueWorkflowData(pkg)).toBe(false);
    expect(readdirSync(pkg)).toEqual([]);
  });
});

describe('findInstallRoot', () => {
  it('tells an installed package from a checkout', () => {
    mkdirSync(join(pkg, 'dist'));
    writeFileSync(join(pkg, 'package.json'), '{"name":"foxschema"}');
    expect(findInstallRoot(join(pkg, 'dist'))).toEqual({ kind: 'package', dir: pkg });
    writeFileSync(join(pkg, 'package.json'), '{"name":"foxschema","workspaces":["apps/*"]}');
    expect(findInstallRoot(join(pkg, 'dist'))).toEqual({ kind: 'source' });
    expect(findInstallRoot()).toEqual({ kind: 'source' });
  });
});
