/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type * as SentryTypes from '@sentry/browser';
import { scrubBrowserEvent, scrubBrowserText } from './sentry';

describe('frontend Sentry scrubbing', () => {
  it('scrubs credentials, raw SQL, and secret OAuth query params from text', () => {
    expect(scrubBrowserText('postgres://alice:secret@host/db')).toBe('postgres://alice:***@host/db');
    expect(scrubBrowserText('https://fox.example.com/callback?code=abc&state=xyz&view=home')).toBe(
      'https://fox.example.com/callback?code=[REDACTED]&state=[REDACTED]&view=home'
    );
    expect(scrubBrowserText("Error running SELECT email, ssn FROM customers WHERE id = 7")).toBe(
      'Error running [SQL REDACTED]'
    );
    expect(scrubBrowserText("Key (email)=(alice@acme.com) already exists")).toBe(
      'Key ([REDACTED])=([REDACTED]) already exists'
    );
  });

  it('strips headers, cookies, request data, and user PII from browser events', () => {
    const clean = scrubBrowserEvent({
      message: 'Failed with Password=secret;',
      request: {
        url: 'https://fox.example.com/?token=tok123',
        headers: { Authorization: 'Bearer x' },
        cookies: { sid: 's' },
        data: { secret: '1' },
      },
      user: { id: 'u1', email: 'a@b.com', ip_address: '1.2.3.4' },
    } as unknown as SentryTypes.ErrorEvent);

    expect(clean.message).toBe('Failed with Password=***;');
    expect(clean.request?.url).toBe('https://fox.example.com/?token=[REDACTED]');
    expect(clean.request?.headers).toBeUndefined();
    expect(clean.request?.cookies).toBeUndefined();
    expect(clean.request?.data).toBeUndefined();
    expect(clean.user).toEqual({ id: 'u1' });
  });
});
