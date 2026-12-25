/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Who may hand the server connection details inline (dialect + host/port/…)
 * instead of naming a saved connection.
 *
 * Inline details make the Fox server open a connection to wherever they point,
 * which turns any route that connects into a port scanner and SSRF probe of the
 * server's own network. Whoever may save a connection can point one anywhere
 * anyway; everyone else (the Demo role, a viewer in a shared workspace) uses
 * the saved connections they were given. Asked of the server that ships, over a
 * socket, because the guard is about which mount and role reach the resolver.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

let app: FastifyInstance;
let port = 0;
let admin = '';
let demo = '';
let viewer = '';
let editor = '';
let shared = '';
let savedId = '';
let dir = '';
let inline: { dialect: string; option: { database: string } };

async function call(method: string, path: string, cookie: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
}

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

async function addUser(email: string, password: string, role: string): Promise<{ id: string; cookie: string }> {
  const made = await call('POST', '/admin/users', admin, { email, password, role });
  expect(made.status, made.text).toBe(200);
  return { id: made.json.user.id, cookie: await login(email, password) };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fox-inline-conn-'));
  const file = join(dir, 'inline.db');
  // An empty file is a valid, empty SQLite database.
  writeFileSync(file, '');
  inline = { dialect: 'sqlite', option: { database: file } };

  const { createFastifyApp } = await import('../../api/fastify-server');
  app = await createFastifyApp({});
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as { port: number }).port;

  const setup = await fetch(`http://127.0.0.1:${port}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'inline-admin@example.com', password: 'correct-horse-staple-9' }),
  });
  expect(setup.status, await setup.clone().text()).toBe(200);
  admin = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;

  demo = (await addUser('inline-demo@example.com', 'shared-demo-login-9', 'demo')).cookie;
  const v = await addUser('inline-viewer@example.com', 'viewer-pass-1234', 'viewer');
  const e = await addUser('inline-editor@example.com', 'editor-pass-1234', 'editor');
  viewer = v.cookie;
  editor = e.cookie;

  shared = (await call('POST', '/workspaces', admin, { name: 'Shared data' })).json.workspace.id;
  expect((await call('PUT', `/workspaces/${shared}/members/${v.id}`, admin, { role: 'viewer' })).status).toBe(200);
  expect((await call('PUT', `/workspaces/${shared}/members/${e.id}`, admin, { role: 'editor' })).status).toBe(200);
  const saved = await call(
    'POST',
    '/connections',
    admin,
    { name: 'shared-sqlite', ...inline },
    { 'x-fox-workspace': shared }
  );
  expect(saved.status, saved.text).toBe(200);
  savedId = saved.json.connection.id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('inline connection details', () => {
  it('are refused to a viewer in a shared workspace, who cannot save a connection there', async () => {
    const res = await call('POST', '/connection/test', viewer, inline, { 'x-fox-workspace': shared });
    expect(res.status, res.text).toBe(403);
    expect(res.json.error).toMatch(/saved connection/i);
  });

  it('are refused to the Demo role on the reads it may otherwise call', async () => {
    const res = await call('POST', '/schema/list', demo, inline);
    expect(res.status, res.text).toBe(403);
    expect(res.json.error).toMatch(/saved connection/i);
  });

  it('still let a viewer use the saved connection it was given', async () => {
    const res = await call('POST', '/connection/test', viewer, { connectionId: savedId }, { 'x-fox-workspace': shared });
    expect(res.status, res.text).toBe(200);
    expect(res.json.success).toBe(true);
  });

  it('work for whoever may save connections: an editor in the workspace, and an admin', async () => {
    const byEditor = await call('POST', '/connection/test', editor, inline, { 'x-fox-workspace': shared });
    expect(byEditor.status, byEditor.text).toBe(200);
    expect(byEditor.json.success).toBe(true);
    expect((await call('POST', '/connection/test', admin, inline)).json.success).toBe(true);
  });

  it('compare two SQLite files that were never saved', async () => {
    const file = join(dir, 'with-table.db');
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)');
    db.close();
    const source = { dialect: 'sqlite', option: { database: file }, schema: 'main' };
    const target = { ...inline, schema: 'main' };

    const res = await call('POST', '/compare', admin, { source, target });
    expect(res.status, res.text).toBe(200);
    expect(res.json.tables).toEqual([expect.objectContaining({ tableName: 'CUSTOMERS' })]);
  });

  it('are refused on compare to whoever may not save connections', async () => {
    const body = { source: inline, target: inline };
    for (const [who, cookie, headers] of [
      ['demo', demo, {}],
      ['shared-workspace viewer', viewer, { 'x-fox-workspace': shared }],
    ] as Array<[string, string, Record<string, string>]>) {
      const res = await call('POST', '/compare', cookie, body, headers);
      expect(res.status, `${who}: ${res.text}`).toBe(403);
      expect(res.json.error, who).toMatch(/entering connection details/i);
    }
  });
});
