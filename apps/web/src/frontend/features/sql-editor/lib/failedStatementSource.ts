/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The results show a statement with its variables filled in. For a fix, the
 * text in the tab is better: its `${{name}}` placeholders stay, and no value
 * a variable holds leaves Fox.
 */
import { resolveVariablesForConnection, sqlForDisplay, type SqlVariable } from '@/shared/lib/sql-variables';

/** The tab's own text for the statement shown as `shown`, or `shown` when it has changed since. */
export function failedStatementSource(
  shown: string,
  inTab: readonly string[],
  variables: SqlVariable[],
  connectionId: string
): string {
  const resolved = resolveVariablesForConnection(variables, connectionId);
  return inTab.find((sql) => sql.includes('${{') && sqlForDisplay(sql, resolved) === shown) ?? shown;
}

/**
 * `tabSql` with `original` swapped for `fixed`, or null when it is not there
 * exactly once. A closing `;` the fix left out is put back, so the statement
 * does not run into the next one.
 */
export function replaceStatement(tabSql: string, original: string, fixed: string): string | null {
  if (!original || tabSql.split(original).length !== 2) return null;
  const lastLine = fixed.slice(fixed.lastIndexOf('\n') + 1);
  const end = !original.endsWith(';') || fixed.endsWith(';') ? '' : lastLine.includes('--') ? '\n;' : ';';
  return tabSql.replace(original, () => fixed + end);
}
