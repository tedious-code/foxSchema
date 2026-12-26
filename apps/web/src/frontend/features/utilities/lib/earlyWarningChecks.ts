/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Scores the early-warning checks of the Health Scorecard: limits a database
 * reaches without complaining first. The server reads the catalog; this decides
 * how serious each answer is and what to say about it.
 */
import type {
  EarlyWarningAnswer,
  EarlyWarningCheckId,
  EarlyWarningReport,
  EarlyWarningRows,
  IdCapacityRow,
} from '@foxschema/ui-shared';
import type { ScorecardCheckItem } from './dbaHealthScorecard';

export const EARLY_WARNING_TITLES: Record<EarlyWarningCheckId, string> = {
  'id-capacity': 'IDs Running Out',
  'transaction-wraparound': 'Transaction ID Limit',
  'recent-backup': 'Recent Full Backup',
  'invalid-objects': 'Unfinished Indexes and Constraints',
  'missing-primary-key': 'Tables Without a Primary Key',
};

/** The most each check can take off the score. */
export const EARLY_WARNING_WEIGHT: Record<EarlyWarningCheckId, number> = {
  'id-capacity': 25,
  'transaction-wraparound': 25,
  'recent-backup': 25,
  'invalid-objects': 10,
  'missing-primary-key': 8,
};

const ID_WARNING_PCT = 70;
const ID_CRITICAL_PCT = 90;
/** Transaction IDs are 32-bit and compared in a circle: only half are usable. */
const TRANSACTION_LIMIT = 2 ** 31;
const AGE_WARNING_PCT = 40;
const AGE_CRITICAL_PCT = 75;
const BACKUP_WARNING_DAYS = 7;
const BACKUP_CRITICAL_DAYS = 30;
const MAX_DETAILS = 10;

type Finding = Omit<ScorecardCheckItem, 'id' | 'title'>;

const healthy = (summary: string): Finding => ({ severity: 'healthy', deduction: 0, summary, details: [] });
const skipped = (summary: string): Finding => ({ severity: 'skipped', deduction: 0, summary, details: [] });
const count = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
/** Rounded down: 99.97% must not read as 100%, which would mean already full. */
const percent = (value: number) => `${(Math.floor(value * 10) / 10).toFixed(1)}%`;

/** The first few, and how many are not shown. */
function listed(items: string[], truncated = false): string[] {
  const rest = items.length - MAX_DETAILS;
  if (rest <= 0) return items;
  return [...items.slice(0, MAX_DETAILS), `… and ${count(rest)}${truncated ? ' or' : ''} more`];
}

function idName(row: IdCapacityRow): string {
  const parts = row.tableName ? [row.schemaName, row.tableName, row.columnName] : [row.schemaName, row.sequenceName];
  return parts.filter(Boolean).join('.');
}

function idCapacity(rows: IdCapacityRow[]): Finding {
  if (rows.length === 0) return skipped('No auto-numbered columns or sequences to measure.');
  const measured = rows
    .filter((r) => r.currentValue != null)
    .map((row) => ({ row, pct: (Math.max(0, row.currentValue!) / row.maxValue) * 100 }))
    .sort((a, b) => b.pct - a.pct);
  if (measured.length === 0) {
    return skipped('No counter reported a number: they are unused, or this account may not read them.');
  }
  const full = measured.filter((m) => m.pct >= ID_WARNING_PCT);
  const worst = measured[0]!;
  if (full.length === 0) {
    return healthy(
      `The fullest of ${plural(measured.length, 'ID counter')} is ${idName(worst.row)}, at ${percent(worst.pct)} of its limit.`,
    );
  }
  const critical = worst.pct >= ID_CRITICAL_PCT;
  return {
    severity: critical ? 'critical' : 'warning',
    deduction: critical ? 25 : 10,
    summary: `${plural(full.length, 'ID is', 'IDs are')} at least ${ID_WARNING_PCT}% used up (worst: ${idName(worst.row)} at ${percent(worst.pct)}). Inserts fail when an ID runs out.`,
    details: listed(
      full.map(({ row, pct }) => {
        const used = `${count(row.currentValue!)} of ${count(row.maxValue)} used (${percent(pct)})`;
        return row.referencesColumn
          ? `${idName(row)}: too small for ${row.referencesColumn}, which it points at — ${used}`
          : `${idName(row)}: ${used}`;
      }),
    ),
    recommendation: full.some((f) => f.row.tableName)
      ? 'Change these columns, and every column that points at them, to a 64-bit type (BIGINT) before they fill up. On a large table this takes time, so plan it now.'
      : 'Raise the maximum of these sequences, after checking that the columns they fill can hold larger numbers.',
  };
}

function transactionWraparound(rows: EarlyWarningRows['transaction-wraparound']): Finding {
  if (rows.length === 0) return skipped('The server did not report transaction ages.');
  const aged = rows.map((row) => ({ row, pct: (row.age / TRANSACTION_LIMIT) * 100 })).sort((a, b) => b.pct - a.pct);
  // Some servers are set to let the age grow on purpose: until autovacuum's own
  // starting point is well passed, a high age is that setting and not a problem.
  const overdue = aged.filter(
    ({ row, pct }) => pct >= AGE_CRITICAL_PCT || (pct >= AGE_WARNING_PCT && row.age > (row.freezeMaxAge ?? 0) * 1.2),
  );
  const worst = overdue[0] ?? aged[0]!;
  const label = ({ row }: { row: (typeof rows)[number] }) =>
    row.kind === 'multixact' ? `${row.databaseName} (shared row locks)` : row.databaseName;
  if (overdue.length === 0) {
    return healthy(`The oldest database, ${label(worst)}, is at ${percent(worst.pct)} of the limit.`);
  }
  const critical = worst.pct >= AGE_CRITICAL_PCT;
  return {
    severity: critical ? 'critical' : 'warning',
    deduction: critical ? 25 : 10,
    summary: `${label(worst)} is at ${percent(worst.pct)} of the transaction ID limit. At the limit PostgreSQL refuses every write until it is vacuumed.`,
    details: listed(overdue.map((a) => `${label(a)}: age ${count(a.row.age)} (${percent(a.pct)})`)),
    recommendation:
      'Autovacuum is not keeping up. End long-running transactions, drop unused replication slots and abandoned prepared transactions, then run VACUUM FREEZE in these databases.',
  };
}

function recentBackup(rows: EarlyWarningRows['recent-backup']): Finding {
  const days = rows[0]?.ageDays ?? null;
  const recommendation =
    'Take a full backup and check its schedule. Backups made by storage snapshots, a cloud service or another replica may not be recorded here: if you use one, check it there.';
  if (days == null) {
    return {
      severity: 'critical',
      deduction: 25,
      summary: 'The server has no record of a full backup of this database.',
      details: [],
      recommendation,
    };
  }
  const age = days < 1 ? 'less than a day ago' : `${plural(Math.floor(days), 'day')} ago`;
  if (days <= BACKUP_WARNING_DAYS) return healthy(`The last recorded full backup was ${age}.`);
  const critical = days > BACKUP_CRITICAL_DAYS;
  return {
    severity: critical ? 'critical' : 'warning',
    deduction: critical ? 25 : 10,
    summary: `The last recorded full backup was ${age}.`,
    details: [],
    recommendation,
  };
}

function invalidObjects(rows: EarlyWarningRows['invalid-objects'], truncated: boolean): Finding {
  if (rows.length === 0) return healthy('Every index and constraint is complete and in use.');
  return {
    severity: 'warning',
    deduction: rows.length >= 5 ? 10 : 5,
    summary: `${count(rows.length)}${truncated ? ' or more' : ''} ${rows.length === 1 ? 'index or constraint is' : 'indexes or constraints are'} switched off or never finished, so the database cannot fully rely on ${rows.length === 1 ? 'it' : 'them'}.`,
    details: listed(
      rows.map((r) => {
        const where = [r.schemaName, r.tableName].filter(Boolean).join('.');
        return r.objectType === 'table' ? `${where}: ${r.problem}` : `${where}: ${r.objectType} ${r.objectName} is ${r.problem}`;
      }),
      truncated,
    ),
    recommendation:
      'Rebuild the indexes. For the constraints, fix the rows that break them, then validate or enable each one; drop any that were switched off on purpose.',
  };
}

function missingPrimaryKey(rows: EarlyWarningRows['missing-primary-key'], truncated: boolean): Finding {
  if (rows.length === 0) return healthy('Every table has a primary key.');
  return {
    severity: 'warning',
    deduction: rows.length >= 5 ? 8 : 3,
    summary: `${count(rows.length)}${truncated ? ' or more' : ''} ${rows.length === 1 ? 'table has' : 'tables have'} no primary key.`,
    details: listed(rows.map((r) => [r.schemaName, r.tableName].filter(Boolean).join('.')), truncated),
    recommendation:
      'Add a primary key. Without one, duplicate rows cannot be told apart, replication can be slow or refused, and Fox cannot match rows when it compares data.',
  };
}

/** One scorecard row per check, in the order they are shown. */
export function evaluateEarlyWarnings(
  report: EarlyWarningReport | null | undefined,
  unavailable: string,
): ScorecardCheckItem[] {
  const check = <K extends EarlyWarningCheckId>(
    id: K,
    evaluate: (rows: EarlyWarningRows[K], truncated: boolean) => Finding,
  ): ScorecardCheckItem => {
    const answer = report?.[id] as EarlyWarningAnswer<K> | undefined;
    const finding = answer?.status === 'ok' ? evaluate(answer.rows, answer.truncated) : skipped(answer?.reason || unavailable);
    return { id, title: EARLY_WARNING_TITLES[id], ...finding };
  };
  return [
    check('id-capacity', idCapacity),
    check('transaction-wraparound', transactionWraparound),
    check('recent-backup', recentBackup),
    check('invalid-objects', invalidObjects),
    check('missing-primary-key', missingPrimaryKey),
  ];
}
