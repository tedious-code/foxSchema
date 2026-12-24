/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the engines' Drop Column scans share: reading catalog rows, and
 * matching the text of views, triggers and routines.
 */
import { findColumnMention } from './column-drop-text.js';
import type { ColumnDropObject, ColumnDropObjectKind, ColumnDropQueryResult, ColumnDropRow } from './column-drop.types.js';

export const rowsOf = (results: Record<string, ColumnDropQueryResult>, id: string): ColumnDropRow[] => {
  const answer = results[id];
  return answer && 'rows' in answer ? answer.rows : [];
};

export const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
export const flag = (value: unknown): boolean =>
  value === true || value === 1 || value === 1n || ['1', 't', 'true', 'y', 'yes'].includes(text(value).toLowerCase());

/** A list a catalog query returns as JSON: already parsed by some drivers, text from others. */
export function names(value: unknown): string[] {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed.map((v) => text(v)) : [];
}

/** Everything the scans of all engines miss. Shown with every plan. */
export const COMMON_LIMITS = [
  'SQL that a routine builds as text while it runs.',
  'Application code, reports and scripts outside the database.',
  'Other databases that read this table.',
];

export interface ScannedText {
  kind: ColumnDropObjectKind;
  name: string;
  schema?: string;
  definition: string | null | undefined;
  /** It is a trigger on the table, or runs from one: the column name alone counts. */
  onTable?: boolean;
  detail?: string;
}

/** The definitions that may use the column, and what could not be told. */
export function matchTexts(
  items: ScannedText[],
  options: { dialect: string; table: string; column: string }
): { objects: ColumnDropObject[]; gaps: string[] } {
  const objects: ColumnDropObject[] = [];
  const hidden: string[] = [];
  const broken: string[] = [];
  const dynamic: string[] = [];
  for (const item of items) {
    if (!item.definition?.trim()) {
      hidden.push(item.name);
      continue;
    }
    const byTable = findColumnMention(item.definition, options);
    const found =
      byTable.references.length === 0 && item.onTable
        ? findColumnMention(item.definition, { dialect: options.dialect, column: options.column })
        : byTable;
    if (found.references.length > 0) {
      const detail = [found.wholeRow ? 'Reads or writes every column of a row.' : '', item.detail ?? ''].filter(Boolean).join(' ');
      objects.push({
        kind: item.kind,
        name: item.name,
        ...(item.schema ? { schema: item.schema } : {}),
        certain: false,
        definition: item.definition,
        references: found.references,
        ...(detail ? { detail } : {}),
      });
    } else if (found.unreadable) broken.push(item.name);
    if (found.dynamic) dynamic.push(item.name);
  }
  const gaps: string[] = [];
  if (hidden.length) gaps.push(`Definitions this login cannot read, or that are encrypted: ${hidden.join(', ')}.`);
  if (broken.length) gaps.push(`Definitions Fox could not read to the end: ${broken.join(', ')}.`);
  if (dynamic.length) gaps.push(`These build SQL as text while they run, which Fox cannot check: ${dynamic.join(', ')}.`);
  return { objects, gaps };
}
