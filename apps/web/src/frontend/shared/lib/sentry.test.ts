/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type * as SentryTypes from '@sentry/browser';
import { scrubBrowserEvent, scrubBrowserText, scrubBrowserValue } from './sentry';

describe('frontend Sentry scrubbing', () => {
  it('scrubs credentials, bearer tokens, raw SQL, and secret OAuth query params from text', () => {
    expect(scrubBrowserText('postgres://alice:secret@host/db')).toBe('postgres://alice:***@host/db');
    expect(scrubBrowserText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload')).toBe(
      'Authorization: Bearer [REDACTED]'
    );
    expect(scrubBrowserText('https://fox.example.com/callback?code=abc&state=xyz&view=home')).toBe(
      'https://fox.example.com/callback?code=[REDACTED]&state=[REDACTED]&view=home'
    );
    expect(
      scrubBrowserText('Session expired? Redirected to https://fox.example.com/callback?code=secret&state=csrf')
    ).toBe('Session expired? Redirected to https://fox.example.com/callback?code=[REDACTED]&state=[REDACTED]');
    expect(scrubBrowserText("Error running SELECT email, ssn FROM customers WHERE id = 7")).toBe(
      'Error running [SQL REDACTED]'
    );
    expect(scrubBrowserText("Key (email)=(alice@acme.com) already exists")).toBe(
      'Key ([REDACTED])=([REDACTED]) already exists'
    );
  });

  it('strips headers, cookies, request data, query_string, contexts, tags, and nested secrets', () => {
    const shared = { password: 'secret-password', sql: 'SELECT * FROM users', safe: 'ok' };
    const clean = scrubBrowserEvent({
      message: 'Failed with Password=secret;',
      request: {
        url: 'https://fox.example.com/?token=tok123',
        query_string: 'code=oauth-123&view=home',
        headers: { Authorization: 'Bearer x' },
        cookies: { sid: 's' },
        data: { secret: '1' },
      },
      user: { id: 'u1', email: 'a@b.com', ip_address: '1.2.3.4' },
      extra: { a: shared, b: shared },
      contexts: { db: { connectionString: 'postgres://u:p@h/db', query: 'SELECT * FROM t' } },
      tags: { note: 'Bearer supersecrettoken123' },
      breadcrumbs: [{ data: { nested: { apiKey: 'sk_123', query: 'SELECT 1 FROM t' } } }],
    } as unknown as SentryTypes.ErrorEvent);

    expect(clean.message).toBe('Failed with Password=***;');
    expect(clean.request?.url).toBe('https://fox.example.com/?token=[REDACTED]');
    expect(clean.request?.query_string).toBe('code=[REDACTED]&view=home');
    expect(clean.request?.headers).toBeUndefined();
    expect(clean.request?.cookies).toBeUndefined();
    expect(clean.request?.data).toBeUndefined();
    expect(clean.user).toEqual({ id: 'u1' });
    expect(clean.extra).toEqual({
      a: { password: '[REDACTED]', sql: '[SQL REDACTED]', safe: 'ok' },
      b: { password: '[REDACTED]', sql: '[SQL REDACTED]', safe: 'ok' },
    });
    expect(clean.contexts).toEqual({
      db: { connectionString: '[REDACTED]', query: '[SQL REDACTED]' },
    });
    expect(clean.tags).toEqual({ note: 'Bearer [REDACTED]' });
    expect(clean.breadcrumbs?.[0]?.data).toEqual({
      nested: { apiKey: '[REDACTED]', query: '[SQL REDACTED]' },
    });
  });

  it('handles circular references and enforces max depth without leaking secrets', () => {
    const cyclic: Record<string, unknown> = { password: 'top-secret' };
    cyclic.self = cyclic;
    const scrubbedCyclic = scrubBrowserValue(cyclic) as Record<string, unknown>;
    expect(scrubbedCyclic.password).toBe('[REDACTED]');
    expect(scrubbedCyclic.self).toBe('[Circular]');

    const deep = { l1: { l2: { l3: { l4: { l5: { l6: { l7: { password: 'leaked' } } } } } } } };
    const serialized = JSON.stringify(scrubBrowserValue(deep));
    expect(serialized).not.toContain('leaked');
    expect(serialized).toContain('[MaxDepth]');
  });
});
