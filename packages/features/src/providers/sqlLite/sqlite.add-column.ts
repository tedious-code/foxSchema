/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * New columns SQLite refuses on a table that already has rows. ALTER TABLE …
 * ADD COLUMN fills existing rows from the default without evaluating it, so
 * the default must be a plain value, and NOT NULL needs one that is not NULL.
 * On an empty table the same statement works, which is why the script alone
 * looks fine and the run fails.
 */
import type { MigrationStep, ValidationIssue } from '@foxschema/sql';

/** `'text'` and `x'…'` blobs, `"text"`, and a bare word (NULL, TRUE, FALSE, or a name SQLite reads as text). */
const PLAIN_TEXT = [/^x?'(?:[^']|'')*'$/i, /^"(?:[^"]|"")*"$/, /^[a-z_]\w*$/i];

/** A value SQLite takes as it is written, with nothing to evaluate. */
function isConstant(value: string): boolean {
  if (PLAIN_TEXT.some((form) => form.test(value))) return true;
  const digits = value.replace(/^[+-]\s*/, '');
  return /^[\d.]/.test(digits) && !Number.isNaN(Number(digits));
}
const CLOCK = /^current_(?:timestamp|date|time)$/i;

/** `((1))` → `1`, but not `(1)+(2)`. */
function withoutParens(expression: string): string {
  let text = expression.trim();
  while (text.startsWith('(') && text.endsWith(')')) {
    let depth = 0;
    const closes = [...text].findIndex((ch) => (depth += ch === '(' ? 1 : ch === ')' ? -1 : 0) === 0);
    if (closes !== text.length - 1) break;
    text = text.slice(1, -1).trim();
  }
  return text;
}

/** Everything outside quotes kept, quoted text blanked to the same length. */
const maskQuoted = (sql: string) => sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/g, (m) => '_'.repeat(m.length));

function refusal(statement: string): { column: string; why: string } | null {
  const sql = statement.trim().replace(/;$/, '');
  const masked = maskQuoted(sql);
  const add = /^ALTER\s+TABLE\s+\S+\s+ADD\s+COLUMN\s+/i.exec(masked);
  if (!add) return null;
  const definition = sql.slice(add[0].length);
  const mask = masked.slice(add[0].length);
  const column = definition.slice(0, /\s|$/.exec(mask)!.index).replace(/^["`[]|["`\]]$/g, '');
  const notNull = /\sNOT\s+NULL$/i.exec(mask);
  const rule = /\sDEFAULT\s+/i.exec(mask);
  const value = rule ? withoutParens(definition.slice(rule.index + rule[0].length, notNull?.index)) : null;
  if (value !== null && (CLOCK.test(value) || !isConstant(value))) {
    return { column, why: `its default (${value}) is worked out when a row is added` };
  }
  if (notNull && (value === null || /^null$/i.test(value))) {
    return { column, why: 'it is NOT NULL and has no default to give the existing rows' };
  }
  return null;
}

/** One issue per new column in `steps` that SQLite would refuse on a table with rows. */
export function sqliteAddColumnIssues(steps: readonly MigrationStep[]): ValidationIssue[] {
  return steps.flatMap((step) =>
    step.statements.flatMap((statement): ValidationIssue[] => {
      const hit = refusal(statement);
      if (!hit) return [];
      return [
        {
          severity: 'warning',
          code: 'REVIEW_REQUIRED',
          tableName: step.objectName,
          message:
            `SQLite cannot add ${hit.column} if this table already has rows: ${hit.why}. ` +
            'Untick the column, or give it a plain default value in the source.',
        },
      ];
    })
  );
}
