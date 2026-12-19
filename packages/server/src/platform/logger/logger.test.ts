/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * One-time sign-in values arrive in URLs (OAuth `code`/`state`, the Fox
 * sign-in service's `assertion`) and must not reach the request log.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import pino from 'pino';
import { loggerConfig, redactUrl } from './logger';

describe('redactUrl', () => {
  it('blanks one-time sign-in values and keeps the rest of the URL', () => {
    expect(redactUrl('/api/auth/sso/broker/callback?assertion=eyJ.abc.def&state=n0nce')).toBe(
      '/api/auth/sso/broker/callback?assertion=[REDACTED]&state=[REDACTED]'
    );
    expect(redactUrl('/api/auth/sso/github/callback?code=gh-code&state=s&scope=read')).toBe(
      '/api/auth/sso/github/callback?code=[REDACTED]&state=[REDACTED]&scope=read'
    );
    expect(redactUrl('/cb?ID_TOKEN=x&Access_Token=y')).toBe('/cb?ID_TOKEN=[REDACTED]&Access_Token=[REDACTED]');
  });

  it('never throws on malformed percent-encoding, and still redacts what it can', () => {
    expect(() => redactUrl('/x?%E0%A4%A=1&code=abc')).not.toThrow();
    expect(redactUrl('/x?%E0%A4%A=1&code=abc')).toBe('/x?%E0%A4%A=1&code=[REDACTED]');
    expect(redactUrl('/x?%=1')).toBe('/x?%=1');
    expect(redactUrl('/x?st%61te=s')).toBe('/x?st%61te=[REDACTED]');
  });

  it('leaves URLs without secrets alone', () => {
    expect(redactUrl('/api/health')).toBe('/api/health');
    expect(redactUrl('/?sso_error=No%20account')).toBe('/?sso_error=No%20account');
    expect(redactUrl('/x?error=cancelled&page=2')).toBe('/x?error=cancelled&page=2');
    expect(redactUrl(undefined)).toBeUndefined();
  });
});

describe('the request log', () => {
  const lines: string[] = [];
  let app: FastifyInstance;

  beforeAll(async () => {
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const config = loggerConfig({ pretty: false, level: 'info' });
    delete (config as { transport?: unknown }).transport;
    app = Fastify({ logger: { ...config, stream } });
    app.get('/api/auth/sso/broker/callback', async () => ({ ok: true }));
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('still logs (and answers) a request whose query name is malformed', async () => {
    const before = lines.length;
    const res = await app.inject({ url: '/api/auth/sso/broker/callback?%E0%A4%A=1&assertion=eyJBAD.x.y' });
    expect(res.statusCode).toBe(200);
    const logged = lines.slice(before).join('\n');
    expect(logged).toContain('assertion=[REDACTED]');
    expect(logged).not.toContain('eyJBAD');
  });

  it('logs the sign-in callback without its assertion or state', async () => {
    await app.inject({ url: '/api/auth/sso/broker/callback?assertion=eyJSECRET.part.sig&state=NONCE123' });
    const logged = lines.join('\n');
    expect(logged).toContain('/api/auth/sso/broker/callback?assertion=[REDACTED]&state=[REDACTED]');
    expect(logged).not.toContain('eyJSECRET');
    expect(logged).not.toContain('NONCE123');
  });
});

describe('the error log', () => {
  /** A logger as configured, writing JSON lines to `lines`. */
  function capture() {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const config = loggerConfig({ pretty: false, level: 'info' });
    delete (config as { transport?: unknown }).transport;
    return { lines, config, stream };
  }

  it('keeps a password out of a failed request logged with its driver error', async () => {
    const { lines, config, stream } = capture();
    const app = Fastify({ logger: { ...config, stream } });
    // A driver quoting its DSN back, and Node's URL parser keeping the whole
    // connection URL on the error (`input`) when it cannot parse it.
    app.get('/dsn', async () => {
      throw new Error('Login failed: Server=db,1433;User Id=sa;Password=Hunter2Secret;Encrypt=True;');
    });
    app.get('/url', async () => {
      new URL('postgres://admin:UrlSecret99@db host:5432/prod');
    });
    await app.ready();
    expect((await app.inject({ url: '/dsn' })).statusCode).toBe(500);
    expect((await app.inject({ url: '/url' })).statusCode).toBe(500);
    await app.close();
    const logged = lines.join('\n');
    expect(logged).toContain('Password=***');
    expect(logged).toContain('admin:***@');
    expect(logged).not.toContain('Hunter2Secret');
    expect(logged).not.toContain('UrlSecret99');
  });

  it('keeps a password out of a message built from an error', () => {
    const { lines, config, stream } = capture();
    const log = pino(config, stream);
    log.warn(`Could not connect: mysql://app:MsgSecret77@10.0.0.5:3306/shop is unreachable`);
    log.warn({ reason: 'pwd=FieldSecret55 rejected' }, 'connection refused');
    const logged = lines.join('\n');
    expect(logged).not.toContain('MsgSecret77');
    expect(logged).not.toContain('FieldSecret55');
    expect(logged).toContain('app:***@10.0.0.5');
  });
});
