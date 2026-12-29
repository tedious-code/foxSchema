/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Where a SELECT ends and which clauses its top level has, read with the
 * dialect's own lexer. Paging adds text to the reader's statement, so it has to
 * know what is a clause and what only looks like one in a string, a comment or
 * a subquery.
 */
import { isTrivia, sqlReadingsFor, sqlTokens, type SqlToken, type SqlTokenOptions } from '@foxschema/sql';

export interface StatementClauses {
  /** The statement without the `;`, spaces and comments that trail it. */
  body: string;
  /** Its tokens outside every parenthesis, without spaces and comments. The outer parentheses are included. */
  top: SqlToken[];
}

/** The end of an executable comment (MySQL) reads as a space, but the comment needs it. */
const trails = (text: string, token: SqlToken) =>
  token.upper === ';' || (isTrivia(token) && !text.startsWith('*/', token.start));

function read(text: string, reading: SqlTokenOptions): StatementClauses | null {
  const tokens = [...sqlTokens(text, reading)];
  while (tokens.length > 0 && trails(text, tokens.at(-1)!)) tokens.pop();
  const top: SqlToken[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (isTrivia(token)) continue;
    const quoted = token.kind === 'string' || token.kind === 'name' || token.kind === 'dollar';
    // The server would refuse an unclosed one, so this is not how it reads the text.
    if (quoted && !token.close) return null;
    if (token.upper === ')') depth -= 1;
    if (depth === 0) top.push(token);
    if (token.upper === '(') depth += 1;
    if (depth < 0) return null;
  }
  return { body: text.slice(0, tokens.at(-1)?.end ?? 0), top };
}

/**
 * The statement as each lexing the dialect allows reads it, one of each. A
 * MySQL server's settings decide whether a backslash escapes, so a text can
 * have two; most have one. Empty when no reading makes sense of it.
 */
export function statementReadings(sql: string, dialect: string): StatementClauses[] {
  const text = sql.trim();
  return sqlReadingsFor(text, dialect).flatMap((reading) => read(text, reading) ?? []);
}

/** The statement without what trails it. Where readings differ, the one that keeps the most. */
export function statementBody(sql: string, dialect: string): string {
  const bodies = statementReadings(sql, dialect).map((reading) => reading.body);
  return bodies.reduce((longest, body) => (body.length > longest.length ? body : longest), '') || sql.trim();
}

/** The index in `top` of the first of `words` that is a word of its own, not the `x` of `t.x`; -1 when none is there. */
export function clauseAt(top: readonly SqlToken[], ...words: string[]): number {
  return top.findIndex((token, i) => token.kind === 'word' && words.includes(token.upper) && top[i - 1]?.upper !== '.');
}

/** The index in `top` of a statement's own ORDER BY; -1 when it has none. */
export function orderByAt(top: readonly SqlToken[]): number {
  return top.findIndex((token, i) => token.kind === 'word' && token.upper === 'ORDER' && top[i + 1]?.upper === 'BY');
}

const VALUE_WORD = /^(\d.*|NULL|USER|(CURRENT|SESSION|SYSTEM)_\w+)$/;

const isOperandEnd = (token: SqlToken | undefined) =>
  token !== undefined && (token.kind !== 'punct' || token.upper === ')');

/** Whether a SELECT list item has a name already: a column, `*`, `x AS y`, `x y`, or T-SQL's `y = x`. */
function isNamed(item: readonly SqlToken[]): boolean {
  const last = item.at(-1)!;
  if (last.upper === '*') return true;
  if (item.some((token) => token.kind === 'word' && token.upper === 'AS')) return true;
  if (item[1]?.upper === '=' && item[0]!.kind !== 'punct') return true;
  // A word alone is a column, unless it is a number, NULL or a function called without parentheses.
  if (item.length === 1) return last.kind === 'name' || (last.kind === 'word' && !VALUE_WORD.test(last.upper));
  if (item.at(-2)!.upper === '.') return !/^\d/.test(last.upper);
  if (last.kind === 'punct') return false;
  const before = item.at(-2);
  if (last.upper === 'END' && item.some((token) => token.upper === 'CASE')) return false;
  return isOperandEnd(before) && before?.upper !== 'COLLATE';
}

/** What a column the engine left unnamed is called: its place in the list. */
export const unnamedColumn = (index: number) => `col_${index + 1}`;

/**
 * T-SQL with each unnamed expression in its SELECT list named by its place.
 * SQL Server refuses a derived table with an unnamed column. Text goes in only
 * between tokens, never inside one, and an item this cannot place is left as
 * it is, for the server to refuse.
 */
export function nameSelectColumns({ body, top }: StatementClauses): string {
  let from = clauseAt(top, 'SELECT') + 1;
  if (from === 0) return body;
  if (['DISTINCT', 'ALL'].includes(top[from]?.upper ?? '')) from += 1;
  if (top[from]?.upper === 'TOP') {
    from += top[from + 1]?.upper === '(' ? 3 : 2;
    if (top[from]?.upper === 'PERCENT') from += 1;
    if (top[from]?.upper === 'WITH') from += 2;
  }
  const list = top.slice(from);
  const end = clauseAt(list, 'FROM', 'WHERE', 'GROUP', 'HAVING', 'ORDER', 'UNION', 'EXCEPT', 'INTERSECT', 'OPTION');
  const items: SqlToken[][] = [[]];
  for (const token of end === -1 ? list : list.slice(0, end)) {
    if (token.upper === ',') items.push([]);
    else items.at(-1)!.push(token);
  }
  let out = body;
  for (const [i, item] of [...items.entries()].reverse()) {
    if (item.length === 0 || isNamed(item)) continue;
    const at = item.at(-1)!.end;
    out = `${out.slice(0, at)} AS ${unnamedColumn(i)}${out.slice(at)}`;
  }
  return out;
}
