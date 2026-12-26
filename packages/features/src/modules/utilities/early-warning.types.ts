/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Early-warning checks: limits a database reaches without complaining first.
 * Each engine answers a check with a catalog query, or says why it cannot.
 */
export const EARLY_WARNING_CHECKS = [
  'id-capacity',
  'transaction-wraparound',
  'recent-backup',
  'invalid-objects',
  'missing-primary-key',
] as const;

export type EarlyWarningCheckId = (typeof EARLY_WARNING_CHECKS)[number];

export interface EarlyWarningQuery {
  sql: string;
  params: unknown[];
}

/** A query builder, or the reason this engine cannot answer the check. */
export type EarlyWarningProbe = ((schema: string) => EarlyWarningQuery) | string;

export type EarlyWarningDialect = Record<EarlyWarningCheckId, EarlyWarningProbe>;

/** A column or sequence that hands out numbers, and the last number it can reach. */
export interface IdCapacityRow {
  schemaName: string | null;
  /** Null for a sequence no column uses. */
  tableName: string | null;
  columnName: string | null;
  sequenceName: string | null;
  /** Set when this is a foreign key column too small for the ids it points at. */
  referencesColumn: string | null;
  /** The last number handed out; null when the server would not say. */
  currentValue: number | null;
  maxValue: number;
}

export interface TransactionAgeRow {
  databaseName: string;
  /** Transactions (or multixacts) since the oldest row version not yet frozen. */
  age: number;
  kind: 'transaction' | 'multixact';
  /** The age at which autovacuum starts freezing on its own. */
  freezeMaxAge: number | null;
}

export interface BackupAgeRow {
  /** Whole days since the last full backup; null when none is recorded. */
  ageDays: number | null;
}

export interface InvalidObjectRow {
  schemaName: string | null;
  tableName: string | null;
  objectName: string;
  objectType: string;
  problem: string;
}

export interface KeylessTableRow {
  schemaName: string | null;
  tableName: string;
}

export interface EarlyWarningRows {
  'id-capacity': IdCapacityRow[];
  'transaction-wraparound': TransactionAgeRow[];
  'recent-backup': BackupAgeRow[];
  'invalid-objects': InvalidObjectRow[];
  'missing-primary-key': KeylessTableRow[];
}

export type EarlyWarningAnswer<K extends EarlyWarningCheckId> =
  | { status: 'ok'; rows: EarlyWarningRows[K]; /** More rows exist than were read. */ truncated: boolean }
  | { status: 'skipped'; reason: string };

export type EarlyWarningReport = { [K in EarlyWarningCheckId]: EarlyWarningAnswer<K> };
