/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Index changes a deploy leaves out. They are opt-in, so ticking a table does
 * not bring them along; this is what lets the screen say so. A new table is
 * not listed: its indexes are created with it.
 */
import type { TableDiff } from '@/shared/lib/types';

export function omittedIndexChanges(
  tables: readonly TableDiff[],
  selection: Record<string, boolean>,
  indexSelection: Record<string, Record<string, boolean>>
): { tableName: string; indexes: string[] }[] {
  return tables.flatMap((t) => {
    if (!selection[t.tableName] || t.status !== 'MODIFIED') return [];
    const picked = indexSelection[t.tableName] ?? {};
    // A renamed index with the same columns is optional, not missing.
    const indexes = t.indexDiffs
      .filter((i) => i.status !== 'UNCHANGED' && !i.nameOnly && picked[i.name] !== true)
      .map((i) => i.source?.name ?? i.target?.name ?? i.name);
    return indexes.length ? [{ tableName: t.tableName, indexes }] : [];
  });
}
