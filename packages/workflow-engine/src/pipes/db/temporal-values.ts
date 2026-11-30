/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Dates and timestamps read by the SQL pipes, carried at the precision the
 * database stored them.
 *
 * PostgreSQL and MySQL keep microseconds; a JavaScript `Date` holds
 * milliseconds. With the drivers' defaults a PostgreSQL → MySQL copy turned
 * `03:04:06.123456` into `.123`, and mysql2 wrote every date in the engine
 * host's local time, so `03:04 UTC` was stored as `20:04` on a machine seven
 * hours behind.
 *
 * A {@link SqlTemporal} is still a `Date` — every driver, template and script
 * that took the old value takes this one, at the old precision — and it also
 * carries the exact text the database sent. Writing to PostgreSQL or MySQL
 * uses that text; writing anywhere else sees an ordinary `Date`.
 */

export type TemporalKind = 'date' | 'timestamp' | 'timestamptz';

export class SqlTemporal extends Date {
  constructor(
    /** Exactly what the database sent, e.g. `2026-01-02 03:04:06.123456+00`. */
    readonly text: string,
    readonly kind: TemporalKind,
    instant: number,
  ) {
    super(instant);
  }
}

// Each piece is matched on its own: one pattern with every part optional is
// the shape that makes a regular expression backtrack.
const DATE_PART = /^(\d{4})-(\d{2})-(\d{2})/;
const TIME_PART = /^[ T](\d{2}):(\d{2}):(\d{2})/;
const FRACTION_PART = /^\.(\d{1,6})/;
const ZONES = [
  /^([+-])(\d{2})$/,
  /^([+-])(\d{2}):?(\d{2})$/,
  /^([+-])(\d{2}):(\d{2}):(\d{2})$/,
];

interface Parts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  fraction: string;
  /** Seconds east of UTC, or undefined when the text names no zone. */
  offset?: number;
}

function partsOf(text: string): Parts | undefined {
  const date = DATE_PART.exec(text);
  if (!date) return undefined;
  let rest = text.slice(date[0].length);
  const time = TIME_PART.exec(rest);
  if (time) rest = rest.slice(time[0].length);
  const fraction = time ? FRACTION_PART.exec(rest) : null;
  if (fraction) rest = rest.slice(fraction[0].length);
  let offset: number | undefined;
  if (rest === 'Z') offset = 0;
  else if (rest !== '') {
    const zone = ZONES.map((pattern) => pattern.exec(rest)).find(Boolean);
    if (!zone) return undefined;
    const seconds = Number(zone[2]) * 3600 + Number(zone[3] ?? 0) * 60 + Number(zone[4] ?? 0);
    offset = zone[1] === '-' ? -seconds : seconds;
  }
  return {
    y: Number(date[1]),
    mo: Number(date[2]),
    d: Number(date[3]),
    h: Number(time?.[1] ?? 0),
    mi: Number(time?.[2] ?? 0),
    s: Number(time?.[3] ?? 0),
    fraction: fraction?.[1] ?? '',
    ...(offset === undefined ? {} : { offset }),
  };
}

const ms = (fraction: string) => Number(fraction.padEnd(3, '0').slice(0, 3));

/**
 * The value for text a database sent. A zoned timestamp is that instant; a
 * date or a timestamp without a zone is read in local time, as the drivers
 * always read it. Text outside the plain forms (`infinity`, BC dates) stays
 * text: no `Date` can hold it.
 */
export function sqlTemporal(text: string, kind: TemporalKind): SqlTemporal | string {
  const p = partsOf(text);
  // A zero date (MySQL's `0000-00-00`) names no day at all.
  if (!p || p.mo === 0 || p.d === 0) return text;
  const instant =
    p.offset !== undefined
      ? Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s, ms(p.fraction)) - p.offset * 1000
      : new Date(p.y, p.mo - 1, p.d, p.h, p.mi, p.s, ms(p.fraction)).getTime();
  return Number.isNaN(instant) ? text : new SqlTemporal(text, kind, instant);
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** `YYYY-MM-DD HH:MM:SS[.ffffff]` in UTC, microseconds kept. */
function utcText(instant: Date, fraction: string): string {
  const base = instant.toISOString().slice(0, 19).replace('T', ' ');
  return fraction ? `${base}.${fraction}` : base;
}

/** A parameter for PostgreSQL: the exact text where there is one. */
export function postgresParam(value: unknown): unknown {
  return value instanceof SqlTemporal ? value.text : value;
}

/**
 * A parameter for MySQL. Its `DATETIME` has no zone, so an instant is written
 * in UTC; a date or a zoneless timestamp is written as the wall-clock text it
 * already is. Never the engine host's local time.
 */
export function mysqlParam(value: unknown): unknown {
  if (value instanceof SqlTemporal) {
    const p = partsOf(value.text);
    if (!p) return value.text;
    if (p.offset === undefined) return value.text.replace('T', ' ');
    // Whole seconds from the instant, the fraction from the text.
    return utcText(new Date(Math.floor(value.getTime() / 1000) * 1000), p.fraction);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return utcText(value, pad(value.getUTCMilliseconds(), 3));
  }
  return value;
}

/** MySQL column types read as {@link SqlTemporal}. */
const MYSQL_TEMPORAL: Record<string, TemporalKind> = {
  DATE: 'date',
  NEWDATE: 'date',
  DATETIME: 'timestamp',
  TIMESTAMP: 'timestamp',
};

/**
 * A mysql2 `typeCast` that reads dates and timestamps as {@link SqlTemporal}
 * and leaves every other column to the driver.
 */
export function mysqlTemporalTypeCast(
  field: { type: string; string(): string | null },
  next: () => unknown,
): unknown {
  const kind = MYSQL_TEMPORAL[field.type];
  if (!kind) return next();
  const text = field.string();
  return text === null ? null : sqlTemporal(text, kind);
}
