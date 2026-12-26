/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The table blueprint's pending changes as plain data: what a new draft starts
 * as, how a form edits it, and what it must satisfy before it is kept.
 * `tableBlueprintSql.ts` turns the result into SQL.
 */
import type { ColumnInfo, IndexInfo, TableSchema } from '@/shared/lib/types';
import { dialectFamily } from '@foxschema/ui-shared';
import {
  defaultDialectColumnType,
  dialectBooleanDefaultOptions,
  dialectTriggerForm,
  isBooleanBitType,
  isIntegerAutoIncrementType,
  matchFkReferencedColumns,
  normalizeIndexOrders,
  pkColumnsFromTable,
  suggestFkName,
  suggestIndexName,
  suggestTriggerName,
  withAutoIncrement,
  type BlueprintFkDraft,
  type BlueprintIndexDraft,
  type BlueprintTriggerDraft,
  type IndexColumnOrder,
  type dialectIndexSupport,
} from './tableBlueprintSql';

export type BlueprintColumn = ColumnInfo & { unique?: boolean };

/** A draft that may be kept, or the reason it may not. */
export type DraftResult<T> = { draft: T } | { error: string };

export function emptyColumn(dialect: string): BlueprintColumn {
  return {
    name: '',
    type: defaultDialectColumnType(dialect),
    nullable: true,
    primaryKey: false,
    unique: false,
  };
}

export function cloneColumns(cols: ColumnInfo[]): BlueprintColumn[] {
  return cols.map((c) => ({ ...c, unique: false }));
}

/** Give a column a new type, dropping what the new type cannot carry. */
export function columnWithType(
  value: BlueprintColumn,
  type: string,
  dialect: string
): BlueprintColumn {
  let next: BlueprintColumn = { ...value, type };
  if (value.identity && !isIntegerAutoIncrementType(type)) {
    next = withAutoIncrement(next, false);
  }
  // Clear incompatible boolean defaults when leaving boolean
  if (!isBooleanBitType(type) && value.defaultValue) {
    const allowed = new Set(dialectBooleanDefaultOptions(dialect).map((d) => d.value));
    if (allowed.has(value.defaultValue) && /^(TRUE|FALSE|1|0|NULL)$/i.test(value.defaultValue)) {
      // keep numeric defaults for ints; only clear TRUE/FALSE when leaving bool
      if (/^(TRUE|FALSE)$/i.test(value.defaultValue) && !isBooleanBitType(type)) {
        next = { ...next, defaultValue: undefined };
      }
    }
  }
  return next;
}

/** The identity clause shown after a column's type in its row. */
export function resolveDialectIdentityPreview(col: ColumnInfo, dialect: string): string {
  if (!col.identity || !isIntegerAutoIncrementType(col.type)) return '';
  const d = dialect.toLowerCase();
  if (dialectFamily(d) === 'mysql') return ' AUTO_INCREMENT';
  if (dialectFamily(d) === 'sqlserver') return ' IDENTITY(1,1)';
  if (d === 'redshift') return ' IDENTITY(0,1)';
  if (d === 'sqlite') return ' AUTOINCREMENT';
  const gen = col.identityGeneration ?? 'ALWAYS';
  return ` GENERATED ${gen} AS IDENTITY`;
}

/** Match a cached table by exact, case-insensitive, or bare (schema-stripped) name. */
export function findTableByName(
  tables: TableSchema[],
  name: string
): TableSchema | undefined {
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const bare = trimmed.replace(/^.*\./, '').toLowerCase();
  return (
    tables.find((t) => t.name === trimmed) ??
    tables.find((t) => t.name.toLowerCase() === lower) ??
    tables.find((t) => t.name.toLowerCase() === bare)
  );
}

/** Toggle a name in an ordered list; `multi` false replaces with a single selection. */
export function toggleOrderedName(list: string[], name: string, multi: boolean): string[] {
  if (list.includes(name)) return list.filter((c) => c !== name);
  return multi ? [...list, name] : [name];
}

export function emptyFkDraft(): BlueprintFkDraft {
  return {
    name: '',
    columns: [],
    referencedTable: '',
    referencedColumns: [],
    onDelete: 'NO ACTION',
    onUpdate: 'NO ACTION',
  };
}

/**
 * Auto-align referenced columns to local FK columns via name matching
 * (e.g. `test1_id2` → `id2`), preferring the parent PK pool.
 */
export function syncFkRefColumns(
  localCols: string[],
  table: TableSchema | undefined
): string[] {
  if (!table) return [];
  return matchFkReferencedColumns(
    localCols,
    pkColumnsFromTable(table),
    table.columns.map((c) => c.name)
  );
}

export function resolveFkDraft(
  form: BlueprintFkDraft,
  tableName: string,
  refTable: TableSchema | undefined
): DraftResult<BlueprintFkDraft> {
  const name = form.name.trim() || suggestFkName(tableName || 'table', form.columns);
  if (form.columns.length === 0) {
    return { error: 'Pick at least one local column for the foreign key' };
  }
  if (!form.referencedTable.trim()) {
    return { error: 'Pick a referenced table' };
  }
  const refPk = refTable ? pkColumnsFromTable(refTable) : [];
  const aligned =
    form.referencedColumns.length === form.columns.length
      ? form.referencedColumns
      : syncFkRefColumns(form.columns, refTable);
  // No last-ditch guess here. Falling back to the parent's *first* column
  // satisfies the arity check below for a single-column FK and silently
  // builds a constraint against a column that is almost never a key.
  const refCols = aligned.length > 0 ? aligned : refPk.length === form.columns.length ? refPk : [];
  if (refCols.length === 0) {
    return { error: 'Pick referenced column(s)' };
  }
  if (refCols.length !== form.columns.length) {
    return { error: 'Local and referenced column counts must match' };
  }
  return {
    draft: {
      ...form,
      name,
      // Keep schema.table when the user typed a qualified ref; bare names
      // are qualified later via connectionSchema in SQL generation.
      referencedTable: form.referencedTable.trim(),
      referencedColumns: refCols,
    },
  };
}

export function emptyIndexDraft(): BlueprintIndexDraft {
  return {
    name: '',
    columns: [],
    orders: [],
    unique: false,
    filter: '',
  };
}

export function indexInfoToDraft(idx: IndexInfo): BlueprintIndexDraft {
  return {
    name: idx.name,
    columns: [...idx.columns],
    orders: idx.columns.map(() => 'ASC' as IndexColumnOrder),
    unique: !!idx.unique,
    filter: idx.filter ?? '',
    constraint: idx.constraint,
  };
}

export function formatIndexCols(idx: { columns: string[]; orders?: IndexColumnOrder[] }): string {
  const orders = normalizeIndexOrders(idx.columns, idx.orders);
  return idx.columns
    .map((c, i) => `${c} ${orders[i] ?? 'ASC'}`)
    .join(', ');
}

/** Add or remove a column, naming the index after its columns while unnamed. */
export function toggleIndexDraftColumn(
  prev: BlueprintIndexDraft,
  colName: string,
  tableName: string
): BlueprintIndexDraft {
  if (prev.columns.includes(colName)) {
    const i = prev.columns.indexOf(colName);
    const columns = prev.columns.filter((c) => c !== colName);
    return {
      ...prev,
      columns,
      orders: prev.orders.filter((_, j) => j !== i),
      name: prev.name.trim() || suggestIndexName(tableName || 'table', columns, prev.unique),
    };
  }
  const columns = [...prev.columns, colName];
  return {
    ...prev,
    columns,
    orders: [...normalizeIndexOrders(prev.columns, prev.orders), 'ASC'],
    name: prev.name.trim() || suggestIndexName(tableName || 'table', columns, prev.unique),
  };
}

/** Move a column one place earlier or later, its sort order with it. */
export function moveIndexDraftColumn(
  prev: BlueprintIndexDraft,
  colName: string,
  dir: -1 | 1
): BlueprintIndexDraft {
  const i = prev.columns.indexOf(colName);
  if (i < 0) return prev;
  const j = i + dir;
  if (j < 0 || j >= prev.columns.length) return prev;
  const columns = [...prev.columns];
  const orders = normalizeIndexOrders(prev.columns, prev.orders);
  [columns[i], columns[j]] = [columns[j]!, columns[i]!];
  [orders[i], orders[j]] = [orders[j]!, orders[i]!];
  return { ...prev, columns, orders };
}

export function setIndexDraftColumnOrder(
  prev: BlueprintIndexDraft,
  colName: string,
  order: IndexColumnOrder
): BlueprintIndexDraft {
  const i = prev.columns.indexOf(colName);
  if (i < 0) return prev;
  const orders = normalizeIndexOrders(prev.columns, prev.orders);
  orders[i] = order;
  return { ...prev, orders };
}

export function resolveIndexDraft(
  form: BlueprintIndexDraft,
  options: {
    tableName: string;
    support: ReturnType<typeof dialectIndexSupport>;
    /** The live index's WHERE is unknown and nobody has said it has none. */
    filterUnconfirmed: boolean;
    /** The live index this draft stands in for. */
    replaces: string | undefined;
  }
): DraftResult<BlueprintIndexDraft> {
  const { tableName, support, filterUnconfirmed, replaces } = options;
  if (form.columns.length === 0) {
    return { error: 'Pick at least one column for the index' };
  }
  if (form.unique && !support.unique) {
    return { error: support.hint || 'This dialect does not support UNIQUE indexes' };
  }
  if (!form.unique && !support.acceptDuplicates) {
    return { error: support.hint || 'This dialect does not support non-unique indexes' };
  }
  const filter = form.filter?.trim() || '';
  if (filter && !support.filter) {
    return { error: 'This dialect does not support filtered/partial indexes' };
  }
  if (filterUnconfirmed && !filter) {
    return {
      error:
        'Original WHERE filter is unknown from catalog. Enter the predicate, or confirm this index has no filter.',
    };
  }
  const name =
    form.name.trim() || suggestIndexName(tableName || 'table', form.columns, form.unique);
  return {
    draft: {
      ...form,
      name,
      orders: normalizeIndexOrders(form.columns, form.orders),
      filter: filter || undefined,
      constraint: form.unique ? form.constraint : undefined,
      replaces,
    },
  };
}

export function emptyTriggerDraft(dialect: string): BlueprintTriggerDraft {
  const meta = dialectTriggerForm(dialect);
  return {
    name: '',
    timing: meta.timings[0] ?? 'AFTER',
    event: meta.events[0] ?? 'INSERT',
    definition: '',
  };
}

export function resolveTriggerDraft(
  form: BlueprintTriggerDraft,
  tableName: string,
  bodyPlaceholder: string
): DraftResult<BlueprintTriggerDraft> {
  const name =
    form.name.trim() || suggestTriggerName(tableName || 'table', form.timing, form.event);
  const body = form.definition.trim();
  if (!body) {
    return { error: 'Trigger body is required' };
  }
  if (body === bodyPlaceholder.trim()) {
    return { error: 'Replace the trigger body placeholder with real SQL' };
  }
  return { draft: { ...form, name, definition: body } };
}
