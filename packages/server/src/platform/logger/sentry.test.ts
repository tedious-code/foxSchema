/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type * as Sentry from '@sentry/node';
import {
  parseSentryDsn,
  resolveFrontendSentryConfig,
  resolveServerSentryConfig,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentryLog,
  scrubSentryTransaction,
  scrubSentryValue,
  scrubSqlAndCredentials,
} from './sentry';
import { securityHeadersFor } from '../guards/security-headers-core';

const VALID_DSN = 'https://abc123@o456.ingest.us.sentry.io/789';

describe('Sentry production configuration & scrubbing', () => {
  it('validates Sentry DSNs strictly', () => {
    expect(parseSentryDsn(VALID_DSN)).toEqual({
      dsn: VALID_DSN,
      ingestOrigin: 'https://o456.ingest.us.sentry.io',
    });
    expect(parseSentryDsn('http://abc123@localhost:9000/1')).toEqual({
      dsn: 'http://abc123@localhost:9000/1',
      ingestOrigin: 'http://localhost:9000',
    });
    expect(parseSentryDsn('')).toBeNull();
    expect(parseSentryDsn('http://abc123@o456.ingest.us.sentry.io/789')).toBeNull();
    expect(parseSentryDsn('https://o456.ingest.us.sentry.io/789')).toBeNull();
    expect(parseSentryDsn('https://abc123@o456.ingest.us.sentry.io/')).toBeNull();
    expect(parseSentryDsn('not-a-url')).toBeNull();
  });

  it('activates server Sentry only in production (or when SENTRY_ENABLED=1) and never under VITEST', () => {
    expect(resolveServerSentryConfig({ NODE_ENV: 'development', SENTRY_DSN: VALID_DSN })).toBeNull();
    expect(resolveServerSentryConfig({ NODE_ENV: 'production', SENTRY_DSN: VALID_DSN, VITEST: 'true' })).toBeNull();
    expect(resolveServerSentryConfig({ NODE_ENV: 'production', SENTRY_DSN: VALID_DSN, SENTRY_ENABLED: '0' })).toBeNull();
    expect(resolveServerSentryConfig({ NODE_ENV: 'production' })).toBeNull();

    expect(
      resolveServerSentryConfig(
        {
          NODE_ENV: 'production',
          SENTRY_DSN: VALID_DSN,
          SENTRY_TRACES_SAMPLE_RATE: '0.25',
        },
        '0.3.78'
      )
    ).toEqual({
      dsn: VALID_DSN,
      environment: 'production',
      release: 'foxschema@0.3.78',
      tracesSampleRate: 0.25,
      logsEnabled: true,
    });

    expect(
      resolveServerSentryConfig(
        {
          NODE_ENV: 'development',
          SENTRY_ENABLED: '1',
          SENTRY_DSN: VALID_DSN,
          SENTRY_LOGS_ENABLED: '0',
          SENTRY_TRACES_SAMPLE_RATE: '5',
        },
        '0.3.78'
      )
    ).toMatchObject({
      tracesSampleRate: 1,
      logsEnabled: false,
    });
  });

  it('resolves optional frontend Sentry config and appends only valid origins to CSP connect-src', () => {
    expect(resolveFrontendSentryConfig({ NODE_ENV: 'production', SENTRY_DSN: VALID_DSN })).toBeNull();
    const cfg = resolveFrontendSentryConfig(
      { NODE_ENV: 'production', SENTRY_FRONTEND_DSN: VALID_DSN },
      '0.3.78'
    );
    expect(cfg).toEqual({
      dsn: VALID_DSN,
      environment: 'production',
      release: 'foxschema@0.3.78',
      ingestOrigin: 'https://o456.ingest.us.sentry.io',
    });

    const csp = securityHeadersFor('/', { isProduction: true, sentryIngestOrigin: cfg?.ingestOrigin })[
      'Content-Security-Policy'
    ];
    expect(csp).toContain("connect-src 'self' https://o456.ingest.us.sentry.io");

    const injected = securityHeadersFor('/', {
      isProduction: true,
      sentryIngestOrigin: "https://evil.example; script-src 'unsafe-inline'",
    })['Content-Security-Policy'];
    expect(injected).not.toContain('evil.example');
  });

  it('scrubs credentials, auth headers, request bodies, secret query params, and user PII from events', () => {
    const event = {
      message: 'Failed connecting to postgres://admin:supersecret@db.internal:5432/prod',
      exception: {
        values: [{ value: 'Login failed; Password=topsecret; Server=sql01' }],
      },
      request: {
        url: 'https://fox.example.com/api/auth/sso/clerk/callback?code=oauth-code-123&state=csrf-456',
        query_string: 'code=oauth-code-123&state=csrf-456&ok=1',
        headers: {
          authorization: 'Bearer secret-jwt',
          cookie: 'sid=secret-session',
          'user-agent': 'FoxTest/1.0',
        },
        cookies: { sid: 'secret-session' },
        data: { password: 'plaintext-password' },
      },
      user: { id: 'u1', email: 'alice@example.com', ip_address: '10.0.0.5', username: 'alice' },
      extra: {
        clientSecret: 'clerk-secret-xyz',
        nested: { connectionString: 'mysql://root:pw@host/db', safe: 'ok' },
      },
      breadcrumbs: [
        {
          message: 'Dialing postgres://user:pw123@host/db',
          data: { token: 'tok-999', note: 'pwd=abc123;' },
        },
      ],
    } as unknown as Sentry.ErrorEvent;

    const clean = scrubSentryEvent(event);
    expect(clean.message).toBe('Failed connecting to postgres://admin:***@db.internal:5432/prod');
    expect(clean.exception?.values?.[0]?.value).toBe('Login failed; Password=***; Server=sql01');
    expect(clean.request?.url).toBe('https://fox.example.com/api/auth/sso/clerk/callback?code=[REDACTED]&state=[REDACTED]');
    expect(clean.request?.query_string).toBe('code=[REDACTED]&state=[REDACTED]&ok=1');
    expect(clean.request?.headers).toEqual({ 'user-agent': 'FoxTest/1.0' });
    expect(clean.request?.data).toBeUndefined();
    expect(clean.request?.cookies).toBeUndefined();
    expect(clean.user).toEqual({ id: 'u1' });
    expect(clean.extra).toEqual({
      clientSecret: '[REDACTED]',
      nested: { connectionString: '[REDACTED]', safe: 'ok' },
    });
    expect(clean.breadcrumbs?.[0]?.message).toBe('Dialing postgres://user:***@host/db');
    expect(clean.breadcrumbs?.[0]?.data).toEqual({ token: '[REDACTED]', note: 'pwd=***;' });
  });

  it('scrubs structured Sentry logs before transmission', () => {
    const clean = scrubSentryLog({
      body: 'Connection failed for postgres://dbuser:hunter2@db.local/app',
      attributes: {
        component: 'db',
        apiKey: 'sk_live_secret',
        error: 'Password=mysecret;',
        sql: 'SELECT email, ssn FROM customers WHERE id = 42',
        params: ['alice@acme.com', '123-45-6789'],
        rows: [{ email: 'alice@acme.com' }],
        rowCount: 1,
      },
    });
    expect(clean.body).toBe('Connection failed for postgres://dbuser:***@db.local/app');
    expect(clean.attributes).toEqual({
      component: 'db',
      apiKey: '[REDACTED]',
      error: 'Password=***;',
      sql: '[SQL REDACTED]',
      params: '[SQL REDACTED]',
      rows: '[SQL REDACTED]',
      rowCount: 1,
    });
  });

  it('never leaks end-user raw SQL or row values in errors, logs, breadcrumbs, or spans', () => {
    expect(scrubSqlAndCredentials("Query failed: SELECT email, ssn FROM customers WHERE ssn = '123-45-6789'")).toBe(
      'Query failed: [SQL REDACTED]'
    );
    expect(scrubSqlAndCredentials("Failed: INSERT INTO payroll (email, salary) VALUES ('a@b.com', 200000)")).toBe(
      'Failed: [SQL REDACTED]'
    );
    expect(scrubSqlAndCredentials("UPDATE users SET password_hash = 'x' WHERE id = 1")).toBe('[SQL REDACTED]');
    expect(scrubSqlAndCredentials('DELETE FROM audit_logs WHERE tenant_id = 9')).toBe('[SQL REDACTED]');
    expect(scrubSqlAndCredentials('duplicate key value violates unique constraint; Key (email)=(alice@acme.com) already exists.')).toBe(
      'duplicate key value violates unique constraint; Key ([REDACTED])=([REDACTED]) already exists.'
    );
    expect(scrubSqlAndCredentials("syntax error at or near 'SECRET_CUSTOMER_VALUE'")).toBe(
      'syntax error at or near [SQL REDACTED]'
    );

    // DB breadcrumbs are dropped entirely
    expect(scrubSentryBreadcrumb({ category: 'db.query', message: 'SELECT * FROM users' })).toBeNull();
    expect(scrubSentryBreadcrumb({ category: 'postgres', data: { sql: 'SELECT 1' } })).toBeNull();
    expect(
      scrubSentryBreadcrumb({
        category: 'http',
        message: 'Executed SELECT * FROM secrets',
        data: { query: 'SELECT * FROM secrets', statusCode: 500 },
      })
    ).toEqual({
      category: 'http',
      message: 'Executed [SQL REDACTED]',
      data: { query: '[SQL REDACTED]', statusCode: 500 },
    });

    // DB spans in transactions are scrubbed
    const tx = scrubSentryTransaction({
      spans: [
        {
          op: 'db.sql.query',
          description: 'SELECT * FROM customers WHERE email = $1',
          data: { 'db.statement': 'SELECT * FROM customers', 'db.system': 'postgresql' },
        },
      ],
    });
    expect(tx.spans?.[0]?.description).toBe('[SQL REDACTED]');
    expect(tx.spans?.[0]?.data).toEqual({ 'db.statement': '[SQL REDACTED]', 'db.system': 'postgresql' });
  });

  it('never leaks secrets via shared references, circular references, or deeply nested objects', () => {
    const shared = { password: 'secret-password', sql: 'SELECT * FROM users', ok: 'yes' };
    const dag = scrubSentryValue({ a: shared, b: shared }) as Record<string, unknown>;
    expect(dag).toEqual({
      a: { password: '[REDACTED]', sql: '[SQL REDACTED]', ok: 'yes' },
      b: { password: '[REDACTED]', sql: '[SQL REDACTED]', ok: 'yes' },
    });

    const cyclic: Record<string, unknown> = { password: 'top-secret' };
    cyclic.self = cyclic;
    const scrubbedCyclic = scrubSentryValue(cyclic) as Record<string, unknown>;
    expect(scrubbedCyclic.password).toBe('[REDACTED]');
    expect(scrubbedCyclic.self).toBe('[Circular]');

    const deep = { l1: { l2: { l3: { l4: { l5: { l6: { l7: { password: 'leaked' } } } } } } } };
    const scrubbedDeep = JSON.stringify(scrubSentryValue(deep));
    expect(scrubbedDeep).not.toContain('leaked');
    expect(scrubbedDeep).toContain('[MaxDepth]');
  });
});
