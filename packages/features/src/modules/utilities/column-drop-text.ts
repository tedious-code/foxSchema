/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reading a column's name out of stored SQL, for Drop Column: a routine body,
 * a check rule, a CREATE TABLE. Built on the shared lexer, so a name in a
 * comment or a string is not a match, and `"Qty"` is not `qty` where the
 * engine tells them apart.
 */
import { dialectFamily, isTrivia, sqlReadingsFor, sqlTokens, type SqlToken, type SqlTokenOptions } from '@foxschema/sql';
import type { ColumnReferenceLine } from './column-change.types.js';

interface Tok {
  kind: SqlToken['kind'];
  start: number;
  end: number;
  upper: string;
  /** The identifier as the engine compares it, or undefined when it is not one. */
  ident?: string;
}

/** An identifier the way the engine compares names. PostgreSQL folds a bare word only. */
export function foldIdent(name: string, dialect: string, quoted = true): string {
  return dialectFamily(dialect) === 'postgres' && quoted ? name : name.toLowerCase();
}

function significant(text: string, dialect: string, reading: SqlTokenOptions): { tokens: Tok[]; closed: boolean } {
  const tokens: Tok[] = [];
  let closed = true;
  let at = false;
  for (const t of sqlTokens(text, reading)) {
    if ((t.kind === 'string' || t.kind === 'name' || t.kind === 'dollar') && !t.close) closed = false;
    if (!isTrivia(t)) {
      let ident: string | undefined;
      if (t.kind === 'name') {
        const inner = text.slice(t.start + t.open.length, t.end - t.close.length);
        const q = t.close || t.open;
        ident = foldIdent(inner.split(q + q).join(q), dialect);
      } else if (t.kind === 'word' && !at) {
        // `@qty` is a variable or a parameter, never the column.
        ident = foldIdent(text.slice(t.start, t.end), dialect, false);
      }
      tokens.push({ kind: t.kind, start: t.start, end: t.end, upper: t.upper, ident });
    }
    at = t.kind === 'punct' && t.upper === '@';
  }
  return { tokens, closed };
}

/** The first reading is the engine's default one: right for text the engine wrote itself. */
const own = (text: string, dialect: string) => significant(text, dialect, sqlReadingsFor(text, dialect)[0] ?? {}).tokens;

export interface ColumnMention {
  references: ColumnReferenceLine[];
  /** It reads or writes every column of a row (`SELECT *`, `INSERT` with no column list). */
  wholeRow: boolean;
  /** It builds SQL as text while it runs, which no reading of it can follow. */
  dynamic: boolean;
  /** The text could not be lexed to its end. */
  unreadable: boolean;
}

const isStar = (tokens: Tok[], i: number) => {
  if (tokens[i]!.upper !== '*' || tokens[i]!.kind !== 'punct') return false;
  const before = tokens[i - 1];
  const after = tokens[i + 1];
  if (!before || before.upper === '(') return false; // COUNT(*)
  if (before.upper === '.' || ['SELECT', 'DISTINCT', 'ALL'].includes(before.upper)) return true;
  return !after || [',', ')', ';', 'FROM', 'INTO'].includes(after.upper); // SELECT TOP (5) *
};

/** `INSERT INTO t VALUES …`: a row with one column fewer no longer fits. */
function insertsWholeRow(tokens: Tok[], i: number, table: string): boolean {
  if (tokens[i]!.upper !== 'INSERT' && tokens[i]!.upper !== 'REPLACE') return false;
  let j = i + 1;
  while (['INTO', 'IGNORE', 'OR', 'REPLACE'].includes(tokens[j]?.upper ?? '')) j++;
  let last = tokens[j]?.ident;
  while (tokens[j + 1]?.upper === '.') {
    j += 2;
    last = tokens[j]?.ident;
  }
  if (last !== table) return false;
  const next = tokens[j + 1]?.upper;
  return ['VALUES', 'VALUE', 'SELECT', 'WITH'].includes(next ?? '') || (next === '(' && tokens[j + 2]?.upper === 'SELECT');
}

const DYNAMIC = new Set(['SP_EXECUTESQL', 'PREPARE']);
function isDynamic(tokens: Tok[], i: number, dialect: string): boolean {
  const t = tokens[i]!;
  if (t.kind !== 'word') return false;
  if (DYNAMIC.has(t.upper)) return true;
  if (t.upper !== 'EXECUTE' && t.upper !== 'EXEC') return false;
  const next = tokens[i + 1];
  // T-SQL `EXEC proc` calls a procedure; `EXEC (@sql)` runs text.
  if (dialectFamily(dialect) === 'sqlserver') return next?.upper === '(';
  return !['FUNCTION', 'PROCEDURE', 'ON'].includes(next?.upper ?? '');
}

/**
 * Where `text` names the column, or undefined when nothing in it points there.
 *
 * With `table`, the text must name the table too, since a column name alone is
 * common. A trigger on the table is asked without it: its body says `NEW.qty`
 * and need never name the table.
 *
 * Every way the engine could lex the text is tried, and one match is enough: a
 * line shown for nothing costs a glance, a line missed costs a broken routine.
 */
export function findColumnMention(
  text: string,
  options: { dialect: string; column: string; table?: string }
): ColumnMention {
  const { dialect } = options;
  const column = foldIdent(options.column, dialect);
  const table = options.table === undefined ? undefined : foldIdent(options.table, dialect);
  const spans = new Map<number, number>();
  const stars = new Map<number, number>();
  let dynamic = false;
  let unreadable = true;
  for (const reading of sqlReadingsFor(text, dialect)) {
    const { tokens, closed } = significant(text, dialect, reading);
    if (closed) unreadable = false;
    if (tokens.some((_, i) => isDynamic(tokens, i, dialect))) dynamic = true;
    if (table !== undefined && !tokens.some((t) => t.ident === table)) continue;
    tokens.forEach((t, i) => {
      if (t.ident === column) spans.set(t.start, t.end);
      if (table !== undefined && (isStar(tokens, i) || insertsWholeRow(tokens, i, table))) stars.set(t.start, t.end);
    });
  }
  const wholeRow = spans.size === 0 && stars.size > 0;
  return { references: linesAt(text, wholeRow ? stars : spans), wholeRow, dynamic, unreadable };
}

function linesAt(text: string, spans: Map<number, number>): ColumnReferenceLine[] {
  const out: ColumnReferenceLine[] = [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let from = 0;
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\s+$/, '');
    const matches = sorted
      .filter(([s, e]) => s >= from && e <= from + line.length)
      .map(([s, e]) => ({ start: s - from, end: e - from }));
    if (matches.length > 0) out.push({ line: i + 1, text: line, matches });
    from += raw.length + 1;
  });
  return out;
}

/** Which of `columns` an expression names, in table order. */
export function columnsNamed(expression: string, columns: string[], dialect: string): string[] {
  const seen = new Set(own(expression, dialect).flatMap((t) => (t.ident === undefined ? [] : [t.ident])));
  return columns.filter((c) => seen.has(foldIdent(c, dialect)));
}

/** Whether `words` stand next to each other in the text, outside comments, strings and quoted names. */
export function hasWords(sql: string, dialect: string, ...words: string[]): boolean {
  const tokens = own(sql, dialect);
  return tokens.some((_, i) => words.every((w, k) => tokens[i + k]?.kind === 'word' && tokens[i + k]!.upper === w));
}

/** A column definition without its own NOT NULL (and that rule's name), leaving one inside a CHECK alone. */
export function withoutNotNull(sql: string, dialect: string): string {
  const tokens = own(sql, dialect);
  let depth = 0;
  const at = tokens.findIndex((t, i) => {
    if (t.upper === '(') depth++;
    if (t.upper === ')') depth--;
    return depth === 0 && t.kind === 'word' && t.upper === 'NOT' && tokens[i + 1]?.upper === 'NULL';
  });
  if (at === -1) return sql;
  const from = tokens[at - 2]?.kind === 'word' && tokens[at - 2]!.upper === 'CONSTRAINT' ? at - 2 : at;
  return `${sql.slice(0, tokens[from]!.start).trimEnd()}${sql.slice(tokens[at + 1]!.end)}`;
}

/** The text after its first token: a column definition without the column's name. */
export function afterFirst(sql: string, dialect: string): string {
  const first = own(sql, dialect)[0];
  return first ? sql.slice(first.end).trim() : '';
}

/** The text from a keyword on, so a constraint's own name is not read as part of its rule. */
export function fromWord(sql: string, word: string, dialect: string): string {
  const at = own(sql, dialect).find((t) => t.kind === 'word' && t.upper === word);
  return at ? sql.slice(at.start) : '';
}

/** A column definition without its REFERENCES target, whose names belong to the other table. */
export function withoutReferences(sql: string, dialect: string): string {
  const tokens = own(sql, dialect);
  const at = tokens.findIndex((t) => t.kind === 'word' && t.upper === 'REFERENCES');
  if (at === -1) return sql;
  let last = at + 1;
  if (tokens[last + 1]?.upper === '(') while (last < tokens.length - 1 && tokens[last]!.upper !== ')') last++;
  return sql.slice(0, tokens[at]!.start) + sql.slice(tokens[last]?.end ?? sql.length);
}

export interface TableElement {
  kind: 'column' | 'primary-key' | 'unique' | 'index' | 'check' | 'foreign-key';
  /** The column's or the constraint's name; '' when it has none. */
  name: string;
  /** As written, comments and all. */
  text: string;
  /** What the first parenthesised list holds, one entry per item: its leading name, or '' for an expression. */
  list: string[];
}

const ELEMENT_KIND: Record<string, TableElement['kind']> = {
  PRIMARY: 'primary-key',
  UNIQUE: 'unique',
  CHECK: 'check',
  FOREIGN: 'foreign-key',
};
const MYSQL_ELEMENT_KIND: Record<string, TableElement['kind']> = {
  KEY: 'index',
  INDEX: 'index',
  FULLTEXT: 'index',
  SPATIAL: 'index',
};

interface Group {
  open: number;
  close: number;
  items: Array<{ from: number; to: number }>;
}

/** The parenthesised groups at the top level, each split on its commas (token positions). */
function groups(tokens: Tok[]): Group[] {
  const out: Group[] = [];
  let depth = 0;
  let current: Group | undefined;
  let from = 0;
  tokens.forEach((t, i) => {
    if (t.kind !== 'punct') return;
    if (t.upper === '(') {
      if (depth++ === 0) {
        current = { open: i, close: -1, items: [] };
        from = i + 1;
      }
    } else if (t.upper === ')') {
      if (--depth === 0 && current) {
        if (i > from) current.items.push({ from, to: i });
        current.close = i;
        out.push(current);
        current = undefined;
      }
    } else if (t.upper === ',' && depth === 1 && current) {
      current.items.push({ from, to: i });
      from = i + 1;
    }
  });
  return out;
}

/** The bare or quoted name an item starts with, unless it goes on as a call or an expression. */
function leadingName(tokens: Tok[], item: { from: number; to: number }, text: string): string {
  const first = tokens[item.from];
  if (!first || first.ident === undefined) return '';
  const next = item.from + 1 < item.to ? tokens[item.from + 1] : undefined;
  if (next?.kind === 'punct') {
    // `name`(10) is a MySQL prefix length; `lower(x)` is an expression.
    const prefix = next.upper === '(' && tokens[item.from + 2]?.end !== undefined && /^\d+$/.test(text.slice(tokens[item.from + 2]!.start, tokens[item.from + 2]!.end));
    if (!prefix) return '';
  }
  return rawName(text, first);
}

function rawName(text: string, t: Tok): string {
  const raw = text.slice(t.start, t.end);
  if (t.kind !== 'name') return raw;
  const close = raw[raw.length - 1]!;
  return raw.slice(1, -1).split(close + close).join(close);
}

/** The columns and constraints of a CREATE TABLE, and what follows its closing parenthesis. */
export function tableElements(createSql: string, dialect: string): { elements: TableElement[]; tail: string } {
  const tokens = own(createSql, dialect);
  const body = groups(tokens)[0];
  if (!body) throw new Error('The table definition could not be read.');
  const kinds = dialectFamily(dialect) === 'mysql' ? { ...ELEMENT_KIND, ...MYSQL_ELEMENT_KIND } : ELEMENT_KIND;
  const elements = body.items.map((item): TableElement => {
    const text = createSql.slice(tokens[item.from]!.start, tokens[item.to - 1]!.end);
    let at = item.from;
    let name = '';
    if (tokens[at]!.kind === 'word' && tokens[at]!.upper === 'CONSTRAINT') {
      if (tokens[at + 1]!.kind === 'name' || !ELEMENT_KIND[tokens[at + 1]!.upper]) name = rawName(createSql, tokens[++at]!);
      at++;
    }
    const kind = tokens[at]!.kind === 'word' ? kinds[tokens[at]!.upper] : undefined;
    const inner = groups(tokens.slice(at, item.to))[0];
    const list = inner ? inner.items.map((i) => leadingName(tokens.slice(at, item.to), i, createSql)) : [];
    if (!kind) return { kind: 'column', name: rawName(createSql, tokens[item.from]!), text, list: [] };
    if (!name) {
      // MySQL: [UNIQUE|FULLTEXT] KEY `name` (…)
      const named = tokens.slice(at, inner ? at + inner.open : item.to).find((t) => t.kind === 'name');
      if (named) name = rawName(createSql, named);
    }
    return { kind, name, text, list };
  });
  return { elements, tail: createSql.slice(tokens[body.close]!.end) };
}

/**
 * An index's SQL without one of its columns, everything else as it was: order,
 * operator classes, prefix lengths, options. Undefined when no key would be left.
 */
export function withoutIndexColumn(indexSql: string, column: string, dialect: string): string | undefined {
  const tokens = own(indexSql, dialect);
  const wanted = foldIdent(column, dialect);
  const stop = tokens.findIndex((t) => t.kind === 'word' && (t.upper === 'WHERE' || t.upper === 'WITH'));
  const lists = groups(tokens).filter((g) => stop === -1 || g.open < stop);
  let out = indexSql;
  // Last to first, so an edit cannot move the text of the ones before it.
  for (let g = lists.length - 1; g >= 0; g--) {
    const list = lists[g]!;
    const keep = list.items.filter((i) => {
      const name = leadingName(tokens, i, indexSql);
      return !name || foldIdent(name, dialect, tokens[i.from]!.kind === 'name') !== wanted;
    });
    if (keep.length === list.items.length) continue;
    const includes = tokens[list.open - 1]?.upper === 'INCLUDE';
    if (keep.length === 0 && !includes) return undefined;
    const start = keep.length === 0 ? tokens[list.open - 1]!.start : tokens[list.open]!.start;
    const items = keep.map((i) => indexSql.slice(tokens[i.from]!.start, tokens[i.to - 1]!.end)).join(', ');
    const rest = out.slice(tokens[list.close]!.end);
    out = keep.length === 0 ? out.slice(0, start).trimEnd() + rest : `${out.slice(0, start)}(${items})${rest}`;
  }
  return out;
}
