/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reports over HTTP, as the server ships: who may send one, what reaches the
 * mail service, and what the person is told when it does not go.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

const realFetch = globalThis.fetch;
let app: FastifyInstance;
let base = '';
let cookie = '';
const relay = vi.fn();

const post = async (body: unknown, as = cookie) => {
  const res = await realFetch(`${base}/api/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: as },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as { ok: boolean; error?: string } };
};
const report = { kind: 'bug', title: 'Hang', description: 'It hangs.', details: '- Fox Schema: 1', replyTo: 'ann@example.com' };

beforeAll(async () => {
  const { createFastifyApp } = await import('../../api/fastify-server');
  app = await createFastifyApp({});
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const setup = await realFetch(`${base}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', password: 'blue-lantern-42' }),
  });
  expect(setup.status).toBe(200);
  cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  vi.stubGlobal('fetch', relay);
});
// The test setup turns foxschema.com off for every suite; here `fetch` is a stand-in.
beforeEach(() => {
  relay.mockReset();
  delete process.env.FOX_FEEDBACK_URL;
  delete process.env.FOX_VERIFY_MAIL_URL;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
});

describe('POST /api/feedback', () => {
  it('hands the report to the Fox mail service, which decides the recipient', async () => {
    relay.mockResolvedValue({ status: 200 });
    expect(await post({ ...report, title: 'Hang\r\nBcc: x@example.com', to: 'x@example.com' })).toEqual({ status: 200, json: { ok: true } });
    const [url, init] = relay.mock.calls[0]!;
    expect(url).toBe('https://foxschema.com/wp-json/foxschema/v1/feedback');
    expect(JSON.parse(init.body)).toEqual({ ...report, title: 'Hang Bcc: x@example.com' });
  });

  it('needs a signed-in person', async () => {
    expect((await post(report, '')).status).toBe(401);
    expect(relay).not.toHaveBeenCalled();
  });

  it('refuses a report that is not one, before anything is sent', async () => {
    const { readReport } = await import('./feedback.service');
    for (const bad of [
      null,
      { ...report, kind: 'spam' },
      { ...report, title: '  ' },
      { ...report, title: '\u0000\u0007\u001b\u007f' },
      { ...report, description: 'x'.repeat(10_001) },
      { ...report, details: ['a'] },
      { ...report, replyTo: 'a@b.c, d@e.f' },
    ]) {
      expect(() => readReport(bad)).toThrow();
    }
    expect((await post({ ...report, kind: 'spam' })).status).toBe(400);
    expect(relay).not.toHaveBeenCalled();
  });

  it('strips ASCII control characters in readReport while preserving multiline description/details', async () => {
    const { readReport } = await import('./feedback.service');
    const cleaned = readReport({
      kind: 'bug',
      title: 'Crash\u0000\u0007 on\u001b[31m save\u007f',
      description: 'Line 1\u0000\nLine 2\u0008\tindented\u007f',
      details: '- Version: 1\u0000\n- OS: mac\u001b',
      replyTo: 'ann\u0000@example.com\u0007',
    });
    expect(cleaned).toEqual({
      kind: 'bug',
      title: 'Crash on[31m save',
      description: 'Line 1\nLine 2\tindented',
      details: '- Version: 1\n- OS: mac',
      replyTo: 'ann@example.com',
    });
  });

  it('says so when the service is unreachable, refuses or is turned off', async () => {
    relay.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.1'));
    const down = await post(report);
    expect(down.status).toBe(503);
    expect(down.json.error).toBe('Fox could not reach foxschema.com to send the report.');
    relay.mockResolvedValueOnce({ status: 404 });
    expect((await post(report)).json.error).toMatch(/could not send the report \(404\)/);

    relay.mockReset();
    process.env.FOX_FEEDBACK_URL = 'off';
    expect((await post(report)).json.error).toMatch(/does not send reports/);
    // An install that already sends nothing to foxschema.com sends no reports there either.
    delete process.env.FOX_FEEDBACK_URL;
    process.env.FOX_VERIFY_MAIL_URL = 'off';
    expect((await post(report)).status).toBe(503);
    expect(relay).not.toHaveBeenCalled();
  });

  it('stops one person after ten reports in an hour', async () => {
    relay.mockResolvedValue({ status: 200 });
    let last = 200;
    for (let i = 0; i < 11 && last === 200; i++) last = (await post(report)).status;
    expect(last).toBe(429);
  });
});
