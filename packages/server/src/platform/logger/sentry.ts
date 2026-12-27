/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Production error & structured log reporting via Sentry.
 *
 * Strictly opt-in and production-only by default:
 *   - Inactive unless `SENTRY_DSN` is set AND (`NODE_ENV === 'production'` or
 *     `SENTRY_ENABLED=1`). Never runs under Vitest or when `SENTRY_ENABLED=0`.
 *   - Request bodies, auth/cookie headers, and user PII are stripped.
 *   - Database credentials, OAuth query tokens, AND end-user raw SQL / query
 *     parameters / row data are scrubbed from every error, log, breadcrumb,
 *     and span before anything leaves the host.
 */
import * as Sentry from '@sentry/node';
import { redactCredentials } from '../http/redact';
import { redactUrl } from './logger';

export interface ServerSentryConfig {
  dsn: string;
  environment: string;
  release: string;
  tracesSampleRate: number;
  logsEnabled: boolean;
}

export interface FrontendSentryConfig {
  dsn: string;
  environment: string;
  release: string;
  ingestOrigin: string;
}

const SENSITIVE_KEY_RE = /(pass|secret|token|apikey|api_key|auth|cookie|dsn|connectionstring|credential|private_key)/i;

/**
 * Keys that commonly carry end-user raw SQL, bind parameters, or row values
 * (including Postgres `detail` / MySQL `sqlMessage` / OpenTelemetry `db.statement`).
 * Safe numeric/code diagnostic keys (e.g. `sqlState`, `rowCount`, `queryMs`) are preserved.
 */
const SQL_OR_DATA_KEY_RE =
  /^(?:raw_?sql|sql|sql_?text|sql_?message|sql_?query|sqlmessage|query|query_?text|db\.statement|db\.query\.text|statement|statements|script|ddl|dml|params|parameters|bindings|bind_?params|rows|row_?data|records|detail|pg_?detail|migration_?sql|preview_?sql|source_?sql|target_?sql|cell_?code)$/i;

/**
 * Simple, linear SQL statement patterns that may appear inline inside driver errors or log lines.
 * Split into individual non-backtracking regexes so `security/detect-unsafe-regex` stays clean.
 */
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

/** Driver error fragments that echo user values (Postgres `Key (col)=(val)`, MySQL `near '...'`). */
const PG_KEY_VALUE_DETAIL_RE = /\bKey\s*\([^)]+\)\s*=\s*\([^)]+\)/gi;
const SQL_NEAR_QUOTED_RE = /\b((?:at or )?near\s+)(['"`])[^'"`\r\n]{1,500}\2/gi;

/** Breadcrumb categories emitted by DB / SQL drivers that can carry raw SQL statements. */
const DB_BREADCRUMB_CATEGORY_RE = /^(?:db|query|sql|postgres|pg|mysql|mysql2|sqlite|mssql|tedious|oracle|db2|duckdb|clickhouse)\b/i;

/** Scrub both credentials and any inline end-user raw SQL / row values from a string. */
export function scrubSqlAndCredentials(text: string): string {
  let out = redactCredentials(text);
  out = out.replace(PG_KEY_VALUE_DETAIL_RE, 'Key ([REDACTED])=([REDACTED])');
  out = out.replace(SQL_NEAR_QUOTED_RE, '$1[SQL REDACTED]');
  const idx = findInlineSqlIndex(out);
  if (idx !== -1) {
    out = `${out.slice(0, idx)}[SQL REDACTED]`;
  }
  return out;
}

/** Parse and validate a Sentry DSN (`https://`, or `http://` on loopback for local testing). */
export function parseSentryDsn(raw: string | undefined): { dsn: string; ingestOrigin: string } | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    return null;
  }
  if (!parsed.username || !parsed.pathname || parsed.pathname === '/') {
    return null;
  }
  return { dsn: trimmed, ingestOrigin: parsed.origin };
}

function isTruthyFlag(raw: string | undefined): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function isFalsyFlag(raw: string | undefined): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === '0' || v === 'false' || v === 'no';
}

function parseSampleRate(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(1, n);
}

/** Resolve whether server Sentry should initialize under `env`. */
export function resolveServerSentryConfig(
  env: Record<string, string | undefined> = process.env,
  appVersion = env.npm_package_version || '0.0.0'
): ServerSentryConfig | null {
  if (env.VITEST || isFalsyFlag(env.SENTRY_ENABLED)) return null;
  const active = env.NODE_ENV === 'production' || isTruthyFlag(env.SENTRY_ENABLED);
  if (!active) return null;
  const parsed = parseSentryDsn(env.SENTRY_DSN);
  if (!parsed) return null;
  return {
    dsn: parsed.dsn,
    environment: (env.SENTRY_ENVIRONMENT || env.NODE_ENV || 'production').trim(),
    release: (env.SENTRY_RELEASE || `foxschema@${appVersion}`).trim(),
    tracesSampleRate: parseSampleRate(env.SENTRY_TRACES_SAMPLE_RATE),
    logsEnabled: !isFalsyFlag(env.SENTRY_LOGS_ENABLED),
  };
}

/** Resolve optional browser Sentry config (exposed via GET /api/config & CSP connect-src). */
export function resolveFrontendSentryConfig(
  env: Record<string, string | undefined> = process.env,
  appVersion = env.npm_package_version || '0.0.0'
): FrontendSentryConfig | null {
  if (env.VITEST || isFalsyFlag(env.SENTRY_ENABLED)) return null;
  const active = env.NODE_ENV === 'production' || isTruthyFlag(env.SENTRY_ENABLED);
  if (!active) return null;
  const parsed = parseSentryDsn(env.SENTRY_FRONTEND_DSN);
  if (!parsed) return null;
  return {
    dsn: parsed.dsn,
    environment: (env.SENTRY_ENVIRONMENT || env.NODE_ENV || 'production').trim(),
    release: (env.SENTRY_RELEASE || `foxschema@${appVersion}`).trim(),
    ingestOrigin: parsed.ingestOrigin,
  };
}

/** Recursively scrub credentials, raw SQL, and sensitive keys from plain objects/arrays (bounded & cycle-safe). */
export function scrubSentryValue(
  value: unknown,
  depth = 0,
  seen = new WeakMap<object, unknown>()
): unknown {
  if (typeof value === 'string') return scrubSqlAndCredentials(value);
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (depth > 6) return '[MaxDepth]';
  seen.set(value, '[Circular]');
  if (Array.isArray(value)) {
    const out = value.map((item) => scrubSentryValue(item, depth + 1, seen));
    seen.set(value, out);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (SQL_OR_DATA_KEY_RE.test(k)) {
      out[k] = '[SQL REDACTED]';
    } else {
      out[k] = scrubSentryValue(v, depth + 1, seen);
    }
  }
  seen.set(value, out);
  return out;
}

/** Drop DB/SQL query breadcrumbs and scrub credentials/SQL from all others. */
export function scrubSentryBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (breadcrumb.category && DB_BREADCRUMB_CATEGORY_RE.test(breadcrumb.category)) {
    return null;
  }
  if (typeof breadcrumb.message === 'string') {
    breadcrumb.message = scrubSqlAndCredentials(breadcrumb.message);
  }
  if (breadcrumb.data) {
    breadcrumb.data = scrubSentryValue(breadcrumb.data) as Record<string, unknown>;
  }
  return breadcrumb;
}

/** Scrub a Sentry ErrorEvent before transmission. */
export function scrubSentryEvent<T extends Sentry.ErrorEvent>(event: T): T {
  if (typeof event.message === 'string') {
    event.message = scrubSqlAndCredentials(event.message);
  }
  if (event.exception?.values) {
    for (const ex of event.exception.values) {
      if (typeof ex.value === 'string') ex.value = scrubSqlAndCredentials(ex.value);
    }
  }
  if (event.request) {
    if (typeof event.request.url === 'string') {
      event.request.url = scrubSqlAndCredentials(redactUrl(event.request.url) ?? event.request.url);
    }
    if (typeof event.request.query_string === 'string') {
      const scrubbed = redactUrl(`https://x/?${event.request.query_string}`) ?? '';
      event.request.query_string = scrubSqlAndCredentials(scrubbed.replace(/^https:\/\/x\/\?/, ''));
    } else if (event.request.query_string && typeof event.request.query_string === 'object') {
      event.request.query_string = scrubSentryValue(event.request.query_string) as Record<string, string>;
    }
    if (event.request.headers && typeof event.request.headers === 'object') {
      const cleanHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(event.request.headers)) {
        if (SENSITIVE_KEY_RE.test(k)) continue;
        cleanHeaders[k] = typeof v === 'string' ? redactCredentials(v) : String(v);
      }
      event.request.headers = cleanHeaders;
    }
    // Never ship request bodies (can contain DB passwords, raw SQL, row data, or OAuth secrets).
    delete event.request.data;
    delete event.request.cookies;
  }
  if (event.user) {
    delete event.user.email;
    delete event.user.ip_address;
    delete event.user.username;
  }
  if (event.extra) {
    event.extra = scrubSentryValue(event.extra) as Record<string, unknown>;
  }
  if (event.contexts) {
    event.contexts = scrubSentryValue(event.contexts) as typeof event.contexts;
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs
      .map((crumb) => scrubSentryBreadcrumb(crumb))
      .filter((crumb): crumb is Sentry.Breadcrumb => crumb !== null);
  }
  return event;
}

interface SentryTransactionLike {
  spans?: Array<{ op?: string; description?: string; data?: Record<string, unknown> }>;
  contexts?: Record<string, unknown>;
}

/** Scrub SQL statements and credentials from transaction spans when tracing is opted in. */
export function scrubSentryTransaction<T extends SentryTransactionLike>(event: T): T {
  if (event.spans) {
    for (const span of event.spans) {
      if (span.op && /^db\b/i.test(span.op)) {
        span.description = '[SQL REDACTED]';
      } else if (typeof span.description === 'string') {
        span.description = scrubSqlAndCredentials(span.description);
      }
      if (span.data) {
        span.data = scrubSentryValue(span.data) as typeof span.data;
      }
    }
  }
  if (event.contexts) {
    event.contexts = scrubSentryValue(event.contexts) as typeof event.contexts;
  }
  return event;
}

/** Scrub a Sentry structured log record before transmission. */
export function scrubSentryLog<T extends { body?: unknown; attributes?: Record<string, unknown> }>(log: T): T {
  if (typeof log.body === 'string') {
    log.body = scrubSqlAndCredentials(log.body);
  }
  if (log.attributes && typeof log.attributes === 'object') {
    log.attributes = scrubSentryValue(log.attributes) as Record<string, unknown>;
  }
  return log;
}

let initialized = false;

/** Initialize Sentry for the Node/Fastify server (idempotent; no-op unless active). */
export function initSentryServer(appVersion?: string): boolean {
  if (initialized) return true;
  const cfg = resolveServerSentryConfig(process.env, appVersion);
  if (!cfg) return false;

  const integrations = cfg.logsEnabled
    ? [Sentry.pinoIntegration({ log: { levels: ['warn', 'error', 'fatal'] } })]
    : [];

  Sentry.init({
    dsn: cfg.dsn,
    environment: cfg.environment,
    release: cfg.release,
    tracesSampleRate: cfg.tracesSampleRate,
    integrations,
    initialScope: {
      tags: { service: 'foxschema-api' },
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubSentryBreadcrumb(breadcrumb);
    },
    beforeSend(event) {
      return scrubSentryEvent(event);
    },
    beforeSendTransaction(event) {
      return scrubSentryTransaction(event);
    },
    beforeSendLog(log) {
      return scrubSentryLog(log);
    },
  });

  initialized = true;
  return true;
}

/** Capture an unexpected 5xx or lifecycle error when Sentry is active. */
export function captureServerException(
  error: unknown,
  context?: { method?: string; url?: string; reqId?: string; component?: string }
): void {
  if (!initialized) return;
  Sentry.withScope((scope) => {
    if (context?.component) scope.setTag('component', context.component);
    if (context?.reqId) scope.setTag('req_id', context.reqId);
    if (context?.method || context?.url) {
      scope.setContext('http', {
        method: context.method,
        url: redactUrl(context.url),
      });
    }
    Sentry.captureException(error);
  });
}

/** Flush queued Sentry events & logs during graceful shutdown. */
export async function flushSentry(timeoutMs = 2000): Promise<void> {
  if (!initialized) return;
  try {
    await Sentry.flush(timeoutMs);
  } catch {
    /* never block shutdown on telemetry flush */
  }
}
