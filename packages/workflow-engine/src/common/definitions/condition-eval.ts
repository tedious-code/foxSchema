/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import * as z from 'zod';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** True for property names that walk or pollute the prototype chain. */
export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

/**
 * Prototype-safe nested field lookup by dot path (`a.b.c`).
 *
 * Blocks `__proto__`, `constructor`, and `prototype` at every segment and only
 * reads own properties (`Object.hasOwn`). Prefers an own literal dotted key
 * when present.
 */
export function safeGetPath(source: unknown, path: string): unknown {
  if (!source || typeof source !== 'object' || !path) return undefined;
  const segments = path.split('.');
  if (segments.some(isForbiddenKey)) return undefined;
  if (Object.hasOwn(source, path)) {
    return (source as Record<string, unknown>)[path];
  }
  let current: unknown = source;
  for (const key of segments) {
    if (!current || typeof current !== 'object') return undefined;
    if (!Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export const CONDITION_OPERATORS = [
  'equals',
  'notEquals',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
  'contains',
  'exists',
] as const;

export const conditionOperatorSchema = z.enum(CONDITION_OPERATORS);
export type ConditionOperator = z.infer<typeof conditionOperatorSchema>;

/**
 * Verify rules and trigger conditions spell comparisons `gt`/`gte`/`lt`/`lte`;
 * condition and switch pipes accept both spellings.
 */
export const CONDITION_OPERATOR_ALIASES: Record<string, ConditionOperator> = {
  gt: 'greaterThan',
  gte: 'greaterThanOrEqual',
  lt: 'lessThan',
  lte: 'lessThanOrEqual',
};

export function normalizeConditionOperator(operator: unknown): unknown {
  if (typeof operator !== 'string') return operator;
  return Object.hasOwn(CONDITION_OPERATOR_ALIASES, operator)
    ? CONDITION_OPERATOR_ALIASES[operator]
    : operator;
}

function comparable(value: unknown): number | string {
  if (typeof value === 'number' || typeof value === 'string') return value;
  return String(value);
}

/** Pure predicate evaluator shared by `transform.condition` and `logic.switch`. */
export function evaluateCondition(
  actual: unknown,
  operator: ConditionOperator,
  expected: unknown,
): boolean {
  switch (operator) {
    case 'equals':
      return actual === expected;
    case 'notEquals':
      return actual !== expected;
    case 'greaterThan':
      if (actual === null || actual === undefined || expected === null || expected === undefined) {
        return false;
      }
      return comparable(actual) > comparable(expected);
    case 'greaterThanOrEqual':
      if (actual === null || actual === undefined || expected === null || expected === undefined) {
        return false;
      }
      return comparable(actual) >= comparable(expected);
    case 'lessThan':
      if (actual === null || actual === undefined || expected === null || expected === undefined) {
        return false;
      }
      return comparable(actual) < comparable(expected);
    case 'lessThanOrEqual':
      if (actual === null || actual === undefined || expected === null || expected === undefined) {
        return false;
      }
      return comparable(actual) <= comparable(expected);
    case 'contains':
      return typeof actual === 'string'
        ? actual.includes(String(expected))
        : Array.isArray(actual) && actual.includes(expected);
    case 'exists':
      return actual !== undefined && actual !== null;
  }
}
