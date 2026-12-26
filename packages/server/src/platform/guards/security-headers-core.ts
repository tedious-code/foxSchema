/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which response headers to set, with no framework in it.
 *
 * Applied by the server's `onRequest` hook, which is early enough to cover
 * 404s, rate-limit rejections and error responses — the places per-route
 * middleware tends to miss.
 */

export interface SecurityHeaderOptions {
  /** Serving the built UI from this origin, so a CSP applies. */
  servesUi?: boolean;
  /**
   * Send HSTS. Off by default: this usually runs on plain-HTTP localhost, and
   * the header there pins a developer's browser to https://localhost for
   * months — a self-inflicted outage that is awkward to undo.
   */
  hsts?: boolean;
  /** Tighter production CSP (omits dev HMR wildcard ws:/wss:). Defaults to NODE_ENV === 'production'. */
  isProduction?: boolean;
  /** Opt-in: allow the pinned Pyodide WASM CDN for browser `-- @py` cells. Defaults to FOX_PYODIDE_CDN=1. */
  allowPyodideCdn?: boolean;
  /** Opt-in: allow the configured Sentry ingest origin when frontend Sentry is active in production. */
  sentryIngestOrigin?: string;
}

const PYODIDE_CDN_PREFIX = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';

function isSafeOrigin(raw: string | undefined): raw is string {
  if (!raw || /[\s;,'"]/.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin === raw;
  } catch {
    return false;
  }
}

/**
 * Workers whose job is to run typed code: JavaScript cells and Zod schemas. A
 * worker follows the policy on its own file, so only these may compile text.
 * The page never may: that is what stops injected script there. They have no
 * DOM, and each gets only the network its job needs.
 *
 * Browsers cache an asset for a year with its headers, so a tighter policy
 * reaches a returning browser only when the worker's file name changes.
 */
const WORKER_POLICIES: ReadonlyArray<{ file: RegExp; csp: string }> = [
  {
    // Cells may call this server and nothing else.
    file: /^\/assets\/codeCell\.worker-[\w-]+\.js$/,
    csp: "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'",
  },
  {
    // A schema is saved with its workflow, so the code may be a teammate's:
    // with a connection it could call the API as whoever edits it. worker-src
    // is spelled out because it falls back to script-src, which would let the
    // code start the cell worker above and borrow its connection.
    file: /^\/assets\/zodCompile\.worker-[\w-]+\.js$/,
    csp: "default-src 'none'; script-src 'self' 'unsafe-eval'; worker-src 'none'",
  },
];

function cspFor(isProduction: boolean, allowPyodideCdn: boolean, sentryIngestOrigin?: string): string {
  const scriptSrc = allowPyodideCdn
    ? `script-src 'self' 'wasm-unsafe-eval' ${PYODIDE_CDN_PREFIX}`
    : "script-src 'self'";
  const connectParts = [isProduction ? "connect-src 'self'" : "connect-src 'self' ws: wss:"];
  if (allowPyodideCdn) connectParts.push(PYODIDE_CDN_PREFIX);
  if (isSafeOrigin(sentryIngestOrigin)) {
    connectParts.push(sentryIngestOrigin);
  }
  const connectSrc = connectParts.join(' ');
  return [
    "default-src 'self'",
    scriptSrc,
    // Required by Tailwind runtime theming, which sets CSS variables inline.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // Same-origin XHR; dev also permits ws:/wss: for Vite HMR.
    connectSrc,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * The headers for one request path.
 *
 * `path` decides two things: API responses must never sit in a shared cache
 * (they carry schema data and connection metadata), while the UI's
 * content-hashed assets are meant to be cached; and a CSP on a JSON body does
 * nothing, so it is sent only for UI routes.
 */
export function securityHeadersFor(
  path: string,
  options: SecurityHeaderOptions = {}
): Record<string, string> {
  const {
    servesUi = true,
    hsts = false,
    isProduction = process.env.NODE_ENV === 'production',
    allowPyodideCdn = process.env.FOX_PYODIDE_CDN === '1',
    sentryIngestOrigin,
  } = options;
  const isApi = path.startsWith('/api');

  const headers: Record<string, string> = {
    // Stop a browser second-guessing a JSON response into something executable.
    'X-Content-Type-Options': 'nosniff',
    // Clickjacking a page that can run migrations is a real risk, not a
    // theoretical one.
    'X-Frame-Options': 'DENY',
    // Referrers can carry connection names and object paths.
    'Referrer-Policy': 'no-referrer',
    // Isolate browsing context and block cross-origin resource reads.
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy':
      'geolocation=(), microphone=(), camera=(), payment=(), usb=(), interest-cohort=()',
  };

  if (isApi) {
    headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, private';
    headers.Pragma = 'no-cache';
  }
  if (hsts) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  if (servesUi && !isApi) {
    headers['Content-Security-Policy'] =
      WORKER_POLICIES.find((worker) => worker.file.test(path))?.csp ??
      cspFor(isProduction, allowPyodideCdn, sentryIngestOrigin);
  }
  return headers;
}
