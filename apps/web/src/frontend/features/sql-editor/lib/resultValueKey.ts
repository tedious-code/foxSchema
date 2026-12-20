/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Canonical text forms for result-grid cells.
 *
 * Cell comparison (`resultValuesEqual` → {@link normalizeResultValue}) and row
 * matching (`rowKey` → {@link normalizeResultKey}) share most of the same
 * folding, but they are not identical: cell comparison may fold DECIMAL scale
 * on numeric-looking strings (`'1.50'` ≡ `'1.5'`), while row keys must not —
 * a VARCHAR key `'1.50'` identifies a different row from `'1.5'`.
 *
 * These two had drifted apart before, and each drift was a bug: cell comparison
 * understood objects but not booleans, so a Postgres `boolean` never equalled
 * a MySQL `TINYINT(1)` and every boolean column showed a diff that migrating
 * could not clear. Row matching understood neither, so an object-valued key
 * stringified to `"[object Object]"` and paired unrelated rows together.
 *
 * The job here is to absorb *representation* differences between drivers
 * without absorbing real value differences. That line is the whole design:
 * `true` and `1` are one value wearing two dialect hats; `'007'` and `7` are
 * two different values, and collapsing them would pair the wrong rows.
 */

// Deterministic serialisation, shared with Lokee Weave's object hashing rather
// than duplicated: two copies that disagreed would mean a cell counted as equal
// while the schema object containing it hashed as changed.
import { stableStringify } from '@foxschema/ui-shared';

const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '9';

/**
 * Plain decimal, no exponent, no leading zeros, no surrounding space.
 *
 * Leading zeros are excluded deliberately. `'007'` in a text key is a distinct
 * value from `7`; normalising it would reintroduce the row-pairing bug this
 * module exists to fix. Exponent form (`'1e3'`) is excluded for the same
 * reason — it is only ever a string a human typed, never a driver's numeric
 * rendering.
 *
 * Scanned rather than matched with `/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/`: that shape
 * nests a quantifier inside an optional group, which is what
 * `security/detect-unsafe-regex` rejects, and this runs per cell per compare.
 */
function isCanonicalDecimal(text: string): boolean {
  let i = text.startsWith('-') ? 1 : 0;
  const intStart = i;
  while (isDigit(text[i])) i += 1;
  const intLength = i - intStart;
  if (intLength === 0) return false;
  // `0` alone is fine; `007` is a distinct text value, not the number 7.
  if (intLength > 1 && text[intStart] === '0') return false;
  if (i === text.length) return true;
  if (text[i] !== '.') return false;
  i += 1;
  const fracStart = i;
  while (isDigit(text[i])) i += 1;
  return i === text.length && i > fracStart;
}

/** `1.50` → `1.5`, `2.0` → `2`. Leaves anything non-canonical alone. */
function trimDecimalScale(text: string): string {
  if (!text.includes('.')) return text;
  const trimmed = text.replace(/0+$/, '').replace(/\.$/, '');
  // `-0` and `-0.0` collapse to `0`, matching how the drivers report zero.
  return trimmed === '-0' ? '0' : trimmed;
}

/**
 * Canonical text for a cell, or `null` for SQL NULL.
 *
 * `null` is returned rather than a string so callers can decide what NULL
 * means for them — equal to another NULL when comparing, but never a usable
 * row key.
 */
export function normalizeResultValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;

  // Dialect hats for the same value: pg `boolean` vs MySQL `TINYINT(1)` vs
  // SQL Server `BIT`. Fold to 1/0 so all three agree.
  if (typeof value === 'boolean') return value ? '1' : '0';

  if (typeof value === 'bigint') return value.toString();

  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? 'Invalid Date' : value.toISOString();
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    return trimDecimalScale(String(value));
  }

  if (typeof value === 'string') {
    // DECIMAL scale differences ('1.50' vs '1.5') are representation noise for
    // cell comparison. Do not use this path for row keys — see
    // {@link normalizeResultKey}.
    return isCanonicalDecimal(value) ? trimDecimalScale(value) : value;
  }

  if (typeof value === 'object') {
    try {
      return stableStringify(value);
    } catch {
      // Cyclic or otherwise unserialisable: fall back to something stable and
      // obviously not a real value rather than throwing mid-compare.
      return '[unserializable]';
    }
  }

  return String(value);
}

/**
 * Canonical text for a **row key** cell, or `null` for SQL NULL.
 *
 * Strings stay exact. Folding `'1.50'` → `'1.5'` is correct when comparing
 * DECIMAL cells across drivers, but as a migrate key it pairs a VARCHAR
 * `'1.50'` row with a VARCHAR `'1.5'` row and emits an UPDATE against the
 * wrong destination key. Non-string values still go through
 * {@link normalizeResultValue} so boolean / number / object keys keep their
 * cross-dialect matching.
 */
export function normalizeResultKey(value: unknown): string | null {
  if (typeof value === 'string') return value;
  return normalizeResultValue(value);
}

/** A zoneless date or date-time cell, split into the parts compared. */
interface ZonelessTemporal {
  date: string;
  /** `HH:MM:SS`; `00:00:00` for a bare date. */
  time: string;
  /** Fraction digits as written (may carry trailing zeros, may be empty). */
  fraction: string;
  bareDate: boolean;
}

function digitsAt(text: string, from: number, count: number): boolean {
  for (let i = from; i < from + count; i += 1) if (!isDigit(text[i])) return false;
  return true;
}

/**
 * The text shapes the adapters give a zoneless DATE / TIMESTAMP:
 * `YYYY-MM-DD`, `YYYY-MM-DD HH:MM:SS[.f…]`, and the ISO `YYYY-MM-DDTHH:MM:SS[.f…]Z`
 * SQL Server's driver produced for the same wall-clock value. Anything else —
 * a real offset, trailing text — is not a temporal here. Scanned by hand for the
 * same reason as {@link isCanonicalDecimal}.
 */
function parseZonelessTemporal(text: string): ZonelessTemporal | null {
  if (text.length < 10 || !digitsAt(text, 0, 4) || text[4] !== '-' || !digitsAt(text, 5, 2)) return null;
  if (text[7] !== '-' || !digitsAt(text, 8, 2)) return null;
  const date = text.slice(0, 10);
  if (text.length === 10) return { date, time: '00:00:00', fraction: '', bareDate: true };
  const sep = text[10];
  if (sep !== ' ' && sep !== 'T') return null;
  if (!digitsAt(text, 11, 2) || text[13] !== ':' || !digitsAt(text, 14, 2) || text[16] !== ':' || !digitsAt(text, 17, 2)) {
    return null;
  }
  const time = text.slice(11, 19);
  let i = 19;
  let fraction = '';
  if (text[i] === '.') {
    i += 1;
    const start = i;
    while (isDigit(text[i])) i += 1;
    if (i === start) return null;
    fraction = text.slice(start, i);
  }
  // `Z` only on the ISO form: the driver's rendering of a zoneless value.
  if (sep === 'T' && text[i] === 'Z') i += 1;
  if (i !== text.length) return null;
  return { date, time, fraction, bareDate: false };
}

function fractionsEqual(a: string, b: string): boolean {
  const ta = a.replace(/0+$/, '');
  const tb = b.replace(/0+$/, '');
  if (ta === tb) return true;
  // Different precisions of one instant: Oracle TIMESTAMP in milliseconds
  // (`.123`) against Postgres microseconds (`.123456`). Only a side written at a
  // fixed width (three digits or more) sets the precision — Postgres trims
  // trailing zeros, so its `.5` says nothing about the digits after it.
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (shorter.length < 3) return false;
  return longer.slice(0, shorter.length) === shorter;
}

/**
 * Whether two result cells hold the same value, across dialect representations.
 *
 * {@link normalizeResultValue} plus one pairwise rule it cannot express alone:
 * zoneless temporals. Adapters return them as text, each in its own shape, so a
 * Postgres `2024-01-15` met an Oracle DATE `2024-01-15 00:00:00` or a SQL Server
 * `2024-01-15T00:00:00.000Z` as a changed cell — and with Edit on, Apply would
 * have UPDATEd every row to the value it already held. Only when **both** sides
 * parse as temporals are they compared as such, so a text column is not folded
 * unless both of its values look exactly like driver temporals. A bare date
 * equals midnight of that date; fractions compare at the precision both have.
 * Display and written values are untouched — this is comparison only.
 */
export function resultCellsEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  const na = normalizeResultValue(a);
  const nb = normalizeResultValue(b);
  if (na === nb) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ta = parseZonelessTemporal(a);
  const tb = parseZonelessTemporal(b);
  if (!ta || !tb) return false;
  return ta.date === tb.date && ta.time === tb.time && fractionsEqual(ta.fraction, tb.fraction);
}
