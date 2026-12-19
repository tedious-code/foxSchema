/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The SQL Tracer's shared shapes and its redaction (no I/O).
 *
 * A trace shows other people's SQL, literals included: the most sensitive text
 * Fox handles. Secrets are taken out here, on the server, before any text
 * leaves the API — a password in `ALTER USER … IDENTIFIED BY` is not something
 * a tracer should hand to whoever is watching.
 */

/** Phase 1 modes: statements running now, and the statements Fox itself ran. */
export type TraceMode = 'live' | 'fox';

export interface TraceEvent {
  /** Ordinal within the trace: poll with `after` the last one seen. */
  seq: number;
  /** When it was first seen running (live) or when Fox ran it (fox), ISO. */
  at: string;
  /** Live: how long it had been seen running; fox: how long it took. Null when unknown. */
  durationMs: number | null;
  user: string | null;
  database: string | null;
  client: string | null;
  sessionId: string | null;
  /** Rows returned or affected, when known. */
  rows: number | null;
  /** Redacted statement text. */
  text: string;
  /** The error it failed with (fox mode). */
  error: string | null;
  /** The session's state when first seen (live), as the engine words it. */
  state: string | null;
  source: TraceMode;
}

/** At most this long, then a trace stops itself. */
export const TRACE_MAX_MS = 15 * 60 * 1000;
/** At most this many events, then a trace stops itself. */
export const TRACE_MAX_EVENTS = 10_000;
/** Statement text past this many characters is cut, so 10,000 events stay small. */
export const TRACE_MAX_TEXT_CHARS = 8_000;

/**
 * A quoted literal, a double-quoted name, or a bare word (never one already masked).
 * A literal may run to the end of the text unclosed: the Sessions and Locks
 * probes cut other sessions' SQL at 500 characters, sometimes mid-password.
 */
const VALUE = String.raw`(?:'(?:[^']|'')*(?:'|$)|"[^"]*"|[^\s;,)*'"][^\s;,)]*)`;
const QUOTED = String.raw`'(?:[^']|'')*(?:'|$)`;
/** A string literal as JavaScript writes it (MongoDB shell): single, double or backtick quotes, backslash escapes. */
const JS_STRING = String.raw`(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\`(?:[^\`\\]|\\.)*\`)`;
const MASK = "'***'";

const RULES: Array<{ pattern: RegExp; replace: string }> = [
  // password=…; pwd=… inside a connection string (first, so the keyword rules below skip it):
  // ODBC's {braced} value, a "quoted" one, a libpq value quoted inside a SQL literal
  // (''…''), or a bare one.
  {
    pattern: /\b(password|pwd)(\s*=\s*)(?:\{(?:[^}]|\}\})*(?:\}|$)|"(?:[^"]|"")*(?:"|$)|''(?:[^']|'(?!'))*''|[^;'"\s]+)/gi,
    replace: '$1$2***',
  },
  // ADO / ODBC values run to the next `;` and may hold spaces: `…;Password=top secret;…`.
  // Only right after a `;` or the literal's opening quote, where a key=value list is.
  { pattern: /([;'"]\s*)(password|pwd)(\s*=\s*)[^;'"\r\n]+/gi, replace: '$1$2$3***' },
  // scheme://user:password@host
  { pattern: /(:\/\/[^:/@\s'"]+):[^@\s'"]+@/g, replace: '$1:***@' },
  // CREATE/ALTER USER … IDENTIFIED BY x (Oracle, MySQL, Db2, ClickHouse); IDENTIFIED WITH plugin BY|AS 'x'
  // (MySQL, ClickHouse).
  {
    pattern: new RegExp(String.raw`\b(IDENTIFIED(?:\s+WITH\s+\w+)?\s+(?:BY|AS))\s+(?:PASSWORD\s+)?${VALUE}`, 'gi'),
    replace: `$1 ${MASK}`,
  },
  // … IDENTIFIED BY new REPLACE old (Oracle, MySQL): the old password is a secret too.
  // Reads the rule above's output, so it needs no scan back to IDENTIFIED.
  { pattern: new RegExp(String.raw`(\bBY\s+'\*\*\*'\s+REPLACE)\s+${VALUE}`, 'gi'), replace: `$1 ${MASK}` },
  // SET PASSWORD [FOR account] = 'x' (MySQL, MariaDB, TiDB).
  // The account name is bounded, so a run of SET PASSWORD with no `=` stays linear.
  { pattern: new RegExp(String.raw`\b(SET\s+PASSWORD\b[^;=]{0,256}=\s*)${VALUE}`, 'gi'), replace: `$1${MASK}` },
  // WITH PASSWORD = 'x', OLD_PASSWORD = 'x', PASSWORD = x (SQL Server, Snowflake-style options).
  { pattern: new RegExp(String.raw`\b((?:OLD_)?PASSWORD)(\s*=\s*)${VALUE}`, 'gi'), replace: `$1$2${MASK}` },
  // PASSWORD 'x' (Postgres, Redshift, CockroachDB, YugabyteDB, user mappings), and PostgreSQL's
  // E'x'. Only a string literal: every engine spells the secret that way, while a bare word after
  // a `password` column is ordinary SQL (`ORDER BY password DESC`, `password <> ''`, `password || 'x'`).
  {
    pattern: new RegExp(String.raw`\b(PASSWORD)(\s+)(?:${QUOTED}|[Ee]'(?:[^'\\]|\\.|'')*')`, 'gi'),
    replace: `$1$2${MASK}`,
  },
  // Db2: CONNECT TO db USER u USING x.
  { pattern: new RegExp(String.raw`(\bUSER\s+${VALUE}\s+USING)\s+${VALUE}`, 'gi'), replace: `$1 ${MASK}` },
  // Db2 OS accounts: echo "user:x" | chpasswd. Anchored on `echo` and a bounded
  // user name, so a long word with no colon is not rescanned from every letter.
  { pattern: /(\becho\s+["']?[\w.-]{1,64}:)[^"'\s|]+(["']?\s*\|\s*chpasswd)/gi, replace: '$1***$2' },
  // MongoDB: { pwd: 'x' } / "pwd": "x" in createUser / updateUser.
  { pattern: new RegExp(String.raw`(["']?\b(?:pwd|password)["']?\s*:\s*)(?:${QUOTED}|${JS_STRING})`, 'gi'), replace: '$1"***"' },
  // MongoDB shell: db.changeUserPassword('user', 'x'). The user name is bounded, so a long
  // run of `changeUserPassword(` with no comma stays linear.
  {
    pattern: new RegExp(String.raw`(\bchangeUserPassword\s*\(\s*(?:'[^']{0,256}'|"[^"]{0,256}")\s*,\s*)${JS_STRING}`, 'g'),
    replace: '$1"***"',
  },
  // Redis: CONFIG SET requirepass|masterauth x.
  { pattern: /\b(CONFIG\s+SET\s+(?:requirepass|masterauth))\s+\S+/gi, replace: '$1 ***' },
  // Credential options: SECRET 'x', KEY_ID 'x', TOKEN = x. Quoted or after `=`, so
  // `CREATE SECRET name` keeps its name.
  {
    pattern: new RegExp(String.raw`\b(SECRET|SECRET_KEY|ACCESS_KEY|KEY_ID|TOKEN|SESSION_TOKEN)(\s*=\s*${VALUE}|\s+${QUOTED})`, 'gi'),
    replace: `$1 ${MASK}`,
  },
];

/**
 * `text` with every secret it carries replaced by `***`. Errs toward hiding:
 * any string literal after PASSWORD is masked, and any value after
 * `PASSWORD =`. A bare word after PASSWORD is left alone — no engine takes the
 * secret unquoted there, and it is how a `password` column reads in ordinary
 * SQL (`ORDER BY password DESC`).
 * The SQL editor's run history stores what this returns, not the SQL it ran.
 */
export function redactSqlText(text: string): string {
  // Redis AUTH [user] password: the whole argument list is the secret.
  if (/^\s*AUTH\s/i.test(text)) return 'AUTH ***';
  // Redis ACL SETUSER: >password adds one, <password removes one, #hash adds a
  // SHA-256 hash and !hash removes one. Each keeps its sign, so the rule still reads.
  if (/^\s*ACL\s+SETUSER\s/i.test(text)) return text.replace(/(\s)([><#!])\S+/g, '$1$2***');
  let out = text;
  for (const { pattern, replace } of RULES) out = out.replace(pattern, replace);
  return out;
}

/** What a trace keeps of a statement: redacted first, then cut to TRACE_MAX_TEXT_CHARS. */
export function traceText(text: string): string {
  const redacted = redactSqlText(text);
  return redacted.length > TRACE_MAX_TEXT_CHARS ? `${redacted.slice(0, TRACE_MAX_TEXT_CHARS)}…` : redacted;
}
