/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the AI is told about a database: table, view and column names, types,
 * keys and indexes.
 *
 * Built from an allow-list. Defaults, index filters, view and routine bodies
 * and comments can hold values from the data, so they never leave Fox.
 */
import type { TableSchema } from '@foxschema/db';

/** About 15,000 tokens: enough for some hundred tables. */
export const SCHEMA_BUDGET = 60_000;

export interface SchemaText {
  text: string;
  tables: string[];
  leftOut: number;
}

function describe(table: TableSchema): string {
  const keys = new Set((table.primaryKey?.columns ?? []).map((c) => c.toLowerCase()));
  const kind = table.objectType === 'VIEW' || table.objectType === 'MQT' ? 'view' : 'table';
  const lines = [`${kind} ${table.name}`];
  for (const c of table.columns ?? []) {
    const marks = [c.nullable ? '' : 'not null', c.primaryKey || keys.has(c.name.toLowerCase()) ? 'primary key' : '', c.identity ? 'identity' : ''];
    lines.push(`  ${[c.name, c.type, ...marks].filter(Boolean).join(' ')}`);
  }
  for (const fk of table.foreignKeys ?? []) {
    const parent = fk.referencedSchema ? `${fk.referencedSchema}.${fk.referencedTable}` : fk.referencedTable;
    lines.push(`  foreign key (${fk.columns.join(', ')}) references ${parent} (${(fk.referencedColumns ?? []).join(', ')})`);
  }
  for (const ix of table.indices ?? []) {
    lines.push(`  ${ix.unique ? 'unique index' : 'index'} ${ix.name} (${ix.columns.join(', ')})`);
  }
  return lines.join('\n');
}

/** `order_items` and "Order items" name the same thing; so do "customers" and `customer`. */
const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const singular = (word: string): string => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word);

/**
 * The tables most likely meant come first: those the text names, then those
 * a foreign key ties to them. The rest follow while there is room.
 */
export function describeSchema(tables: readonly TableSchema[], about: string, budget = SCHEMA_BUDGET): SchemaText {
  const said = new Set(words(about).map(singular));
  const isNamed = (t: TableSchema) => {
    const parts = words(t.name).map(singular);
    return parts.length > 0 && parts.every((p) => said.has(p));
  };
  const key = (name: string) => name.toLowerCase();
  const named = new Set(tables.filter(isNamed).map((t) => key(t.name)));
  const near = new Set<string>();
  for (const t of tables) {
    for (const fk of t.foreignKeys ?? []) {
      if (named.has(key(t.name))) near.add(key(fk.referencedTable));
      if (named.has(key(fk.referencedTable))) near.add(key(t.name));
    }
  }
  const rank = (t: TableSchema) => (named.has(key(t.name)) ? 0 : near.has(key(t.name)) ? 1 : 2);
  const ordered = [...tables].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

  const parts: string[] = [];
  const sent: string[] = [];
  let used = 0;
  for (const t of ordered) {
    const part = describe(t);
    if (used + part.length > budget) continue;
    used += part.length + 2;
    parts.push(part);
    sent.push(t.name);
  }
  return { text: parts.join('\n\n'), tables: sent, leftOut: tables.length - sent.length };
}
