/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What a comparison found, in the terms an alert needs: which objects changed,
 * what changed inside each, and a hash of each change so the next check can
 * tell news from what was already reported.
 *
 * Direction: the live schema is the source and the baseline the target, so
 * ADDED means "is there now, was not in the baseline".
 */
import { createHash } from 'node:crypto';
import { CompareModule, type TableDiff, type TableSchema } from '@foxschema/sql';
import { canonicalizeSchema, hashObject } from '@foxschema/features';
import type { DriftChange } from '@foxschema/shared';

export interface SchemaSide {
  tables: TableSchema[];
  dialect: string;
  schema: string;
}

export interface FoundChange {
  /** Which object, stable across checks: `TABLE:ORDERS`. */
  key: string;
  /** What it looks like on both sides; moves when the object changes again. */
  hash: string;
  change: Omit<DriftChange, 'isNew'>;
}

export interface DriftFindings {
  found: FoundChange[];
  tables: TableDiff[];
}

/** The comparison cannot be trusted, so it must not be read as an answer. */
export class DriftReadError extends Error {}

const MAX_DETAILS = 20;
/** Objects that are their text: one without it was not read. */
const HAS_BODY = new Set(['VIEW', 'MQT', 'FUNCTION', 'PROCEDURE', 'TRIGGER']);
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

type SubDiff = { name: string; status: string; source?: object; target?: object };
const nameOf = (side?: object): string | undefined => (side as { name?: string } | undefined)?.name;
const nativeName = (d: SubDiff): string => nameOf(d.source) ?? nameOf(d.target) ?? d.name;
const VERB: Record<string, string> = { ADDED: 'added', REMOVED: 'removed', MODIFIED: 'changed' };

function columnChange(d: TableDiff['columnDiffs'][number]): string {
  const { source: now, target: was } = d;
  if (d.status !== 'MODIFIED' || !now || !was) return `column ${nativeName(d)} ${VERB[d.status]}`;
  const parts: string[] = [];
  if (now.type.toLowerCase() !== was.type.toLowerCase()) parts.push(`${was.type} → ${now.type}`);
  if (now.nullable !== was.nullable) parts.push(now.nullable ? 'NOT NULL → NULL' : 'NULL → NOT NULL');
  if ((now.defaultValue ?? '') !== (was.defaultValue ?? '')) {
    parts.push(`default ${was.defaultValue ?? 'none'} → ${now.defaultValue ?? 'none'}`);
  }
  return `column ${nativeName(d)}${parts.length ? `: ${parts.join(', ')}` : ' changed'}`;
}

function describe(diff: TableDiff): string[] {
  if (diff.status !== 'MODIFIED') return [];
  const changed = <T extends { status: string }>(list: T[] | undefined): T[] =>
    (list ?? []).filter((d) => d.status !== 'UNCHANGED');
  const out = [
    ...changed(diff.columnDiffs).map(columnChange),
    ...changed(diff.indexDiffs).filter((d) => !d.nameOnly).map((d) => `index ${nativeName(d)} ${VERB[d.status]}`),
    ...changed(diff.foreignKeyDiffs).map((d) => `foreign key ${nativeName(d)} ${VERB[d.status]}`),
    ...changed(diff.triggerDiffs).map((d) => `trigger ${nativeName(d)} ${VERB[d.status]}`),
  ];
  const pk = (t?: TableSchema) => (t?.primaryKey?.columns ?? []).join(',').toUpperCase();
  if (pk(diff.sourceTable) !== pk(diff.targetTable)) out.push('primary key changed');
  if (out.length === 0) out.push('definition changed');
  if (out.length <= MAX_DETAILS) return out;
  return [...out.slice(0, MAX_DETAILS), `and ${out.length - MAX_DETAILS} more`];
}

/**
 * Some providers fall back to listing routines without their text when the
 * account may not read it. A body that vanished on one side only is a read
 * that failed, not an edit somebody made.
 */
function assertDefinitionsRead(diff: TableDiff): void {
  if (diff.status !== 'MODIFIED' || !HAS_BODY.has(diff.objectType)) return;
  const now = diff.sourceTable?.definition?.trim();
  const was = diff.targetTable?.definition?.trim();
  if (Boolean(now) === Boolean(was)) return;
  const name = diff.sourceTable?.name ?? diff.tableName;
  throw new DriftReadError(
    `Fox could not read the definition of ${diff.objectType.toLowerCase()} ${name}` +
      `${now ? ' in the baseline' : ''}. The account may have lost the right to see it.`
  );
}

export async function findDrift(live: SchemaSide, baseline: SchemaSide): Promise<DriftFindings> {
  // Reading nothing usually means a dropped schema, a missing file, or an
  // account that lost its rights. Two empty sides would even compare equal.
  if (live.tables.length === 0) {
    throw new DriftReadError(
      `Fox read no objects${live.schema ? ` in schema ${live.schema}` : ''}. ` +
        'The schema or file may be gone, or this account can no longer see it.'
    );
  }
  if (baseline.tables.length === 0) {
    throw new DriftReadError(
      `The baseline has no objects${baseline.schema ? ` in schema ${baseline.schema}` : ''}, so there is nothing to compare with.`
    );
  }

  // A new module each time: CompareModule keeps the dialects of its last run.
  const result = await new CompareModule().compare(
    live.tables,
    baseline.tables,
    { source: live.dialect, target: baseline.dialect },
    { source: live.schema, target: baseline.schema }
  );
  const tables = result.tables.filter((t) => t.status !== 'UNCHANGED');
  tables.forEach(assertDefinitionsRead);

  const schemas = [live.schema, baseline.schema].filter(Boolean);
  const contentHash = (table?: TableSchema): string =>
    table ? canonicalizeSchema([table]).map((o) => hashObject(o, sha256, { schemas })).join() : '';

  const found = tables.map((diff) => ({
    key: `${diff.objectType}:${diff.tableName}`,
    hash: sha256(`${diff.status}|${contentHash(diff.sourceTable)}|${contentHash(diff.targetTable)}`),
    change: {
      status: diff.status as DriftChange['status'],
      objectType: diff.objectType,
      name: diff.sourceTable?.name ?? diff.targetTable?.name ?? diff.tableName,
      details: describe(diff),
    },
  }));
  return { found, tables };
}
