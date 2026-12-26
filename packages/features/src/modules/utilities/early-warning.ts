/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Early-warning checks for the Health Scorecard: which catalog queries to run on
 * an engine, and how to read what comes back. Read-only, and browser-safe.
 */
import { resolveEarlyWarning } from './early-warning.registry.js';
import {
  EARLY_WARNING_CHECKS,
  type EarlyWarningCheckId,
  type EarlyWarningQuery,
  type EarlyWarningRows,
} from './early-warning.types.js';

/** The query for each check this engine can answer, and the reason for each it cannot. */
export function planEarlyWarnings(
  dialect: string,
  schema?: string,
): Record<EarlyWarningCheckId, EarlyWarningQuery | { reason: string }> {
  const engine = resolveEarlyWarning(dialect);
  const scope = (schema || '').trim();
  return Object.fromEntries(
    EARLY_WARNING_CHECKS.map((id) => {
      const probe = engine?.[id] ?? 'Fox does not check this on this engine yet.';
      return [id, typeof probe === 'string' ? { reason: probe } : probe(scope)];
    }),
  ) as Record<EarlyWarningCheckId, EarlyWarningQuery | { reason: string }>;
}

type Raw = Record<string, unknown>;

/** Column names in lower case: Oracle and Db2 return them in upper case. */
function lowerKeys(row: Raw): Raw {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]));
}

function text(value: unknown): string | null {
  const s = value == null ? '' : String(value).trim();
  return s || null;
}

/** Drivers return 64-bit numbers as strings or bigints; a ratio survives the rounding. */
function num(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const READERS: { [K in EarlyWarningCheckId]: (r: Raw) => EarlyWarningRows[K][number] | null } = {
  'id-capacity': (r) => {
    const maxValue = num(r.max_value);
    if (maxValue == null || maxValue <= 0) return null;
    return {
      schemaName: text(r.schema_name),
      tableName: text(r.table_name),
      columnName: text(r.column_name),
      sequenceName: text(r.sequence_name),
      referencesColumn: text(r.references_column),
      currentValue: num(r.current_value),
      maxValue,
    };
  },
  'transaction-wraparound': (r) => {
    const age = num(r.age);
    const databaseName = text(r.database_name);
    if (age == null || !databaseName) return null;
    return {
      databaseName,
      age,
      kind: r.kind === 'multixact' ? 'multixact' : 'transaction',
      freezeMaxAge: num(r.freeze_max_age),
    };
  },
  'recent-backup': (r) => ({ ageDays: num(r.age_days) }),
  'invalid-objects': (r) => {
    const objectName = text(r.object_name);
    if (!objectName) return null;
    return {
      schemaName: text(r.schema_name),
      tableName: text(r.table_name),
      objectName,
      objectType: text(r.object_type) ?? 'object',
      problem: text(r.problem) ?? 'invalid',
    };
  },
  'missing-primary-key': (r) => {
    const tableName = text(r.table_name);
    return tableName ? { schemaName: text(r.schema_name), tableName } : null;
  },
};

export function readEarlyWarningRows<K extends EarlyWarningCheckId>(id: K, raw: ReadonlyArray<Raw>): EarlyWarningRows[K] {
  const read = READERS[id] as (r: Raw) => EarlyWarningRows[K][number] | null;
  return raw.map((r) => read(lowerKeys(r))).filter((r) => r !== null) as EarlyWarningRows[K];
}
