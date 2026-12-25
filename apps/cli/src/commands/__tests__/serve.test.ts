import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uiServerEnv } from '../open';
import { findRunningServer, stopWithOwner } from '../serve';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const page = () =>
  new Response('<!doctype html><div id="app">Fox Schema</div>', { status: 200, headers: { 'content-type': 'text/html' } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('stopWithOwner', () => {
  it('stops once when the owner closes its end of the pipe', async () => {
    const stdin = new PassThrough();
    const stop = vi.fn();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    stopWithOwner(stdin, stop);
    expect(stop).not.toHaveBeenCalled();
    stdin.end();
    stdin.destroy();
    await new Promise((r) => setImmediate(r));
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('findRunningServer', () => {
  it('finds a Fox server on the preferred port', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/api/health') ? json({ ok: true }) : page())));
    await expect(findRunningServer(45_991)).resolves.not.toBeNull();
  });

  it('does not take an API without a page, or another app, for Fox', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url.endsWith('/api/health') ? json({ ok: true }) : new Response('', { status: 404 })))
    );
    await expect(findRunningServer(45_991)).resolves.toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => page()));
    await expect(findRunningServer(45_991)).resolves.toBeNull();
  });
});

describe('uiServerEnv', () => {
  it('listens on this machine only, on the chosen port', () => {
    const env = uiServerEnv(4321, '/ui', '1.2.3');
    expect(env).toMatchObject({ LISTEN_HOST: '127.0.0.1', API_PORT: '4321', STATIC_DIR: '/ui', APP_VERSION: '1.2.3' });
  });

  it('keeps self-update off when the owner turned it off', () => {
    vi.stubEnv('FOXSCHEMA_SELF_UPDATE', 'false');
    expect(uiServerEnv(1, '/ui', '1').FOXSCHEMA_SELF_UPDATE).toBe('false');
    vi.unstubAllEnvs();
  });
});
