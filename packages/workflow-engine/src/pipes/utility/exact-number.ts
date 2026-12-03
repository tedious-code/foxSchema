/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Exact arithmetic on the numbers databases hand back as text.
 *
 * PostgreSQL `numeric`, MySQL `decimal` and every 64-bit integer past 2^53
 * arrive as strings, because a JavaScript number cannot hold them. Summing
 * them as numbers rounds (`461188.2134999999`), and comparing them as strings
 * puts `"997.4760"` above `"12345678901235.8023"`. These helpers keep such a
 * value as an integer of digits and a scale, so a sum is exact and a
 * comparison is numeric.
 */

/** A plain-digit decimal held exactly: `digits / 10^scale`. */
export interface Decimal {
  digits: bigint;
  scale: number;
}

const DIGITS = /^\d+$/;

/**
 * The value as an exact decimal, when it is one: a finite number, a bigint,
 * or a string of plain digits. Anything else — exponent notation, `NaN`,
 * text, a boolean — is `undefined`.
 */
export function toDecimal(value: unknown): Decimal | undefined {
  if (typeof value === 'bigint') return { digits: value, scale: 0 };
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return undefined;
  }
  const sign = text[0] === '-' || text[0] === '+' ? text[0] : '';
  const parts = text.slice(sign.length).split('.');
  if (parts.length > 2 || !DIGITS.test(parts[0]!)) return undefined;
  const fraction = parts[1] ?? '';
  if (parts.length === 2 && !DIGITS.test(fraction)) return undefined;
  const digits = BigInt(`${parts[0]}${fraction}`);
  return { digits: sign === '-' ? -digits : digits, scale: fraction.length };
}

function aligned(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [
    a.digits * 10n ** BigInt(scale - a.scale),
    b.digits * 10n ** BigInt(scale - b.scale),
    scale,
  ];
}

export function addDecimal(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = aligned(a, b);
  return { digits: x + y, scale };
}

export function compareDecimal(a: Decimal, b: Decimal): number {
  const [x, y] = aligned(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Plain digits, with no trailing fractional zeros: `1285423.125`. */
export function decimalToString(value: Decimal): string {
  const negative = value.digits < 0n;
  const raw = (negative ? -value.digits : value.digits).toString().padStart(value.scale + 1, '0');
  const whole = raw.slice(0, raw.length - value.scale);
  const fraction = raw.slice(raw.length - value.scale).replace(/0+$/, '');
  const text = fraction ? `${whole}.${fraction}` : whole;
  return negative && text !== '0' ? `-${text}` : text;
}

/**
 * A number when a JavaScript number holds this value exactly, otherwise the
 * exact digits as a string — the way the database would have handed it over.
 */
export function decimalValue(value: Decimal): number | string {
  const text = decimalToString(value);
  const asNumber = Number(text);
  return String(asNumber) === text ? asNumber : text;
}

/**
 * Order two values the way a database would: numerically when both are
 * numbers (in whatever form they arrived), by instant when both are dates,
 * and as text otherwise.
 */
export function compareValues(a: unknown, b: unknown): number {
  const x = toDecimal(a);
  const y = toDecimal(b);
  if (x && y) return compareDecimal(x, y);
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  const left = a instanceof Date ? a.toISOString() : String(a);
  const right = b instanceof Date ? b.toISOString() : String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}
