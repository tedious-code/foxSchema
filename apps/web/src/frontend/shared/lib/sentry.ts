/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Lazy-loaded browser Sentry integration.
 *
 * Never statically imports `@sentry/browser` so the first-load bundle stays
 * well within the 170 KB gzip budget. `@sentry/browser` is dynamically imported
 * only when production config (`GET /api/config`) returns a valid Sentry DSN.
 *
 * End-user raw SQL, query parameters, row data, credentials, and OAuth tokens
 * are stripped before any event or breadcrumb leaves the browser.
 */
import type * as SentryTypes from '@sentry/browser';
import { getApiBase } from '@/shared/api/apiBase';

export interface BrowserSentryConfig {
  dsn: string;
  environment?: string;
  release?: string;
}

const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^:/?#\s@]+):([^@\s]+)@/gi;
const KEY_VALUE_RE = /\b(password|passwd|pwd)\s*=\s*([^;,&\s"')]+)/gi;
const INLINE_SQL_PATTERNS: RegExp[] = [
  /\bSELECT\s+[^;]{1,400}\bFROM\b/i,
  /\bINSERT\s+INTO\b/i,
  /\bUPDATE\s+["`[\]a-zA-Z0-9_.]+\s+SET\b/i,
  /\bDELETE\s+FROM\b/i,
  /\bMERGE\s+INTO\b/i,
  /\bREPLACE\s+INTO\b/i,
  /\bCREATE\s+OR\s+REPLACE\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|FUNCTION|PROCEDURE|TRIGGER)\b/i,
  /\bCREATE\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|FUNCTION|PROCEDURE|TRIGGER)\b/i,
  /\bALTER\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|USER|ROLE)\b/i,
  /\bDROP\s+(?:TABLE|VIEW|INDEX|SCHEMA|DATABASE|FUNCTION|PROCEDURE|TRIGGER)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bTRUNCATE\s+["`[\]a-zA-Z0-9_.]+/i,
  /\bWITH\s+["`[\]a-zA-Z0-9_]+\s+AS\s*\(/i,
  /\bCOPY\s+["`[\]a-zA-Z0-9_.]+\s+(?:FROM|TO)\b/i,
];

function findInlineSqlIndex(text: string): number {
  let earliest = -1;
  for (const pattern of INLINE_SQL_PATTERNS) {
    const match = pattern.exec(text);
    if (match && match.index !== undefined && (earliest === -1 || match.index < earliest)) {
      earliest = match.index;
    }
  }
  return earliest;
}

const PG_KEY_VALUE_DETAIL_RE = /\bKey\s*\([^)]+\)\s*=\s*\([^)]+\)/gi;
const SQL_NEAR_QUOTED_RE = /\b((?:at or )?near\s+)(['"`])[^'"`\r\n]{1,500}\2/gi;
const SQL_OR_SECRET_KEY_RE =
  /^(?:raw_?sql|sql|sql_?text|sql_?message|sql_?query|query|query_?text|statement|statements|script|ddl|dml|params|parameters|bindings|rows|records|detail|password|secret|token|apikey|authorization|cookie)$/i;

const SECRET_QUERY_PARAMS = new Set([
  'assertion',
  'code',
  'state',
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'code_verifier',
]);

/** Scrub embedded credentials, raw SQL, and secret query parameters from a string. */
export function scrubBrowserText(text: string): string {
  let out = text
    .replace(URL_USERINFO_RE, '$1$2:***@')
    .replace(KEY_VALUE_RE, '$1=***')
    .replace(PG_KEY_VALUE_DETAIL_RE, 'Key ([REDACTED])=([REDACTED])')
    .replace(SQL_NEAR_QUOTED_RE, '$1[SQL REDACTED]');
  const idx = findInlineSqlIndex(out);
  if (idx !== -1) {
    out = `${out.slice(0, idx)}[SQL REDACTED]`;
  }
  const q = out.indexOf('?');
  if (q === -1) return out;
  const query = out
    .slice(q + 1)
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      const name = (eq === -1 ? pair : pair.slice(0, eq)).toLowerCase();
      return SECRET_QUERY_PARAMS.has(name) && eq !== -1 ? `${pair.slice(0, eq)}=[REDACTED]` : pair;
    })
    .join('&');
  return `${out.slice(0, q)}?${query}`;
}

function scrubBrowserRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (SQL_OR_SECRET_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      out[k] = scrubBrowserText(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Scrub a browser Sentry ErrorEvent before transmission. */
export function scrubBrowserEvent<T extends SentryTypes.ErrorEvent>(event: T): T {
  if (typeof event.message === 'string') {
    event.message = scrubBrowserText(event.message);
  }
  if (event.exception?.values) {
    for (const ex of event.exception.values) {
      if (typeof ex.value === 'string') ex.value = scrubBrowserText(ex.value);
    }
  }
  if (event.request) {
    if (typeof event.request.url === 'string') event.request.url = scrubBrowserText(event.request.url);
    delete event.request.headers;
    delete event.request.cookies;
    delete event.request.data;
  }
  if (event.user) {
    delete event.user.email;
    delete event.user.ip_address;
    delete event.user.username;
  }
  if (event.extra) {
    event.extra = scrubBrowserRecord(event.extra);
  }
  if (event.breadcrumbs) {
    for (const crumb of event.breadcrumbs) {
      if (typeof crumb.message === 'string') crumb.message = scrubBrowserText(crumb.message);
      if (crumb.data) crumb.data = scrubBrowserRecord(crumb.data);
    }
  }
  return event;
}

let sentryClient: typeof SentryTypes | null = null;
let initStarted = false;

/** Fetch `/api/config` and lazily initialize `@sentry/browser` if enabled. */
export function initFrontendSentry(): void {
  if (initStarted) return;
  initStarted = true;
  void (async () => {
    try {
      const res = await fetch(`${getApiBase()}/config`, { credentials: 'include' });
      if (!res.ok) return;
      const body = (await res.json()) as { sentry?: BrowserSentryConfig };
      const cfg = body?.sentry;
      if (!cfg?.dsn || !/^https?:\/\//i.test(cfg.dsn)) return;

      const Sentry = await import('@sentry/browser');
      Sentry.init({
        dsn: cfg.dsn,
        environment: cfg.environment || 'production',
        release: cfg.release,
        beforeBreadcrumb(breadcrumb) {
          if (typeof breadcrumb.message === 'string') breadcrumb.message = scrubBrowserText(breadcrumb.message);
          if (breadcrumb.data) breadcrumb.data = scrubBrowserRecord(breadcrumb.data);
          return breadcrumb;
        },
        beforeSend(event) {
          return scrubBrowserEvent(event);
        },
      });
      sentryClient = Sentry;
    } catch {
      /* telemetry is strictly best-effort and never blocks or errors the UI */
    }
  })();
}

/** Forward a caught UI exception to Sentry when initialized (no-op otherwise). */
export function captureFrontendException(error: unknown, context?: Record<string, unknown>): void {
  if (!sentryClient) return;
  sentryClient.withScope((scope) => {
    if (context) {
      for (const [k, v] of Object.entries(scrubBrowserRecord(context))) {
        scope.setExtra(k, v);
      }
    }
    sentryClient?.captureException(error);
  });
}
