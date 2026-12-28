/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which queries the AI may propose to run: a plain SELECT, on tables of
 * the connection's schema, with functions known to be harmless. Everything else is refused.
 *
 * An allow-list on purpose. The classifier behind the SQL Editor looks for
 * writes it knows; here a person approves SQL that a machine wrote, perhaps
 * after reading hostile text, so what is not known to be safe does not run.
 * A refusal costs little: the AI can still draft the SQL for the editor.
 *
 * Text that databases read in different ways (comments, backslashes, dollar
 * quotes) is refused, so this file reads a statement as they all would.
 */

export const MAX_PROPOSED_SQL = 4_000;

type Token = { kind: 'name' | 'quoted' | 'string' | 'number' | 'mark'; text: string; tight: boolean };

/** Anything that makes the statement on screen differ from the one that runs. */
const HIDDEN = /[^\P{C}\n\t]|[\u115f\u1160\u2028\u2029\u3164\uffa0]|\p{Default_Ignorable_Code_Point}/u;

export const hidesText = (text: string): boolean => HIDDEN.test(text);

const list = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));

/** Words that may stand before a parenthesis without calling anything. */
const KEYWORDS = list(`
  in exists any all some not and or on as over values when then else by where having select from join using filter
  group union except intersect distinct between like top interval sets rollup cube is materialized
  case partition escape order rows range preceding following ilike
  varchar char nvarchar nchar varchar2 nvarchar2 character varying decimal numeric number float
`);

const FUNCTIONS = list(`
  count sum avg min max total stddev stddev_pop stddev_samp stdev variance var_pop var_samp median mode
  string_agg group_concat listagg percentile_cont percentile_disc grouping
  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value
  abs ceil ceiling floor round trunc truncate mod power pow sqrt exp ln log log10 log2 sign greatest least
  lower upper length len char_length character_length octet_length trim ltrim rtrim btrim substr substring left right
  replace concat concat_ws lpad rpad instr position strpos locate charindex reverse initcap translate split_part
  coalesce nullif ifnull isnull nvl nvl2 iif if decode cast convert try_cast to_char to_date to_number to_timestamp
  date time datetime timestamp strftime julianday unixepoch date_trunc date_part datepart datename datediff dateadd
  date_add date_sub date_format extract year quarter month week day hour minute second dayofweek dayofmonth dayofyear
  weekday last_day add_months months_between now curdate current_date current_timestamp getdate sysdate getutcdate age
  make_date eomonth str_to_date from_unixtime unix_timestamp timestampdiff timestampadd
  json_extract json_value json_array_length
`);

/** Never part of a plain read, wherever they stand. */
const REFUSED = list(`
  insert update delete merge truncate drop alter create grant revoke call exec execute into lock share nextval currval
  recursive openrowset openquery opendatasource outfile dumpfile copy unload attach detach pragma set use
  final old new procedure prior connect table describe summarize settings
`);

/**
 * Ends the list of tables a FROM opened. Only words no database takes as a
 * name: `FROM t qualify, secret` reads two tables where `qualify` is an alias.
 */
const AFTER_FROM = list('where group order having union select for');

/** Functions whose arguments may hold a FROM or an IN that is not a clause. */
const TAKES_FROM = list('extract substring substr trim position');

function tokenize(sql: string): Token[] | string {
  const tokens: Token[] = [];
  let at = 0;
  while (at < sql.length) {
    const space = /^\s+/.exec(sql.slice(at));
    if (space) at += space[0].length;
    if (at >= sql.length) break;
    const rest = sql.slice(at);
    const tight = !space && at > 0;
    if (rest.startsWith('--') || rest.startsWith('/*') || rest.startsWith('#')) return 'Leave out comments.';
    if (rest.startsWith('$')) return 'Leave out dollar signs, dollar quotes and variables.';
    if (rest.startsWith('@')) return 'Leave out "@": variables and database links are not allowed.';
    const quote = rest[0]!;
    if (quote === "'" || quote === '"' || quote === '`') {
      let end = 1;
      while (end < rest.length && !(rest[end] === quote && rest[end + 1] !== quote)) end += rest[end] === quote ? 2 : 1;
      if (end >= rest.length) return 'A quote is not closed.';
      const text = rest.slice(1, end).replaceAll(quote + quote, quote);
      if (text.includes('\\')) return 'Leave out backslashes: databases read them differently.';
      const before = tokens.at(-1);
      // E'…', q'[…]' and friends change how the string is read.
      if (quote === "'" && tight && before?.kind === 'name' && !/^(n|date|time|timestamp|interval|in|like|then|else|when|and|or|not)$/i.test(before.text)) {
        return 'Leave out string prefixes.';
      }
      tokens.push({ kind: quote === "'" ? 'string' : 'quoted', text, tight });
      at += end + 1;
      continue;
    }
    const digit = /^\d/.test(rest);
    // `1FROM t` and `1.FROM t` are two words to some databases.
    const word = (digit ? /^[\d.]+e?\d*(?![\p{L}\p{N}_.])/iu : /^[\p{L}_][\p{L}\p{N}_]*/u).exec(rest);
    if (digit && !word) return 'Put a space after each number.';
    if (word) {
      tokens.push({ kind: digit ? 'number' : 'name', text: word[0], tight });
      at += word[0].length;
      continue;
    }
    if (rest.startsWith(':=')) return 'Leave out assignments.';
    if (!/^[(),.;*+\-/%<>=!|:&^~]/.test(rest)) return `Leave out "${quote}".`;
    tokens.push({ kind: 'mark', text: quote, tight });
    at += 1;
  }
  return tokens;
}

/** A quoted name keeps its case, so `"PAY"` does not stand for the table `pay`. */
const nameKey = (t: Token): string => (t.kind === 'quoted' ? `"${t.text}"` : t.text.toLowerCase());

/** `name [(columns)] AS [[NOT] MATERIALIZED] ( body )`, with where each body starts and ends. */
function commonTables(tokens: readonly Token[], close: ReadonlyMap<number, number>): Array<{ name: string; at: number; to: number }> {
  const found: Array<{ name: string; at: number; to: number }> = [];
  if (tokens[0]?.text.toLowerCase() !== 'with') return found;
  let i = 1;
  for (;;) {
    const at = i;
    const name = tokens[i];
    if (!name || (name.kind !== 'name' && name.kind !== 'quoted')) return found;
    i += 1;
    if (tokens[i]?.text === '(' && tokens[i]?.kind === 'mark') i = (close.get(i) ?? tokens.length) + 1;
    if (tokens[i]?.text.toLowerCase() !== 'as') return found;
    i += 1;
    while (/^(not|materialized)$/i.test(tokens[i]?.text ?? '')) i += 1;
    const end = close.get(i);
    if (end === undefined) return found;
    found.push({ name: nameKey(name), at, to: end });
    if (tokens[end + 1]?.text !== ',') return found;
    i = end + 2;
  }
}

/**
 * Why the AI may not propose `sql`, or null when it may. `tables` are the
 * schema's tables and views; `schemas` the names they may be qualified with.
 */
export function unsafeSelectReason(sql: string, tables: ReadonlySet<string>, schemas: ReadonlySet<string>): string | null {
  if (sql.length > MAX_PROPOSED_SQL) return `Keep the query under ${MAX_PROPOSED_SQL.toLocaleString('en-US')} characters.`;
  if (hidesText(sql)) return 'The query holds characters a person cannot see.';
  const all = tokenize(sql);
  if (typeof all === 'string') return all;
  while (all.at(-1)?.kind === 'mark' && all.at(-1)?.text === ';') all.pop();
  const tokens = all;
  const first = tokens[0]?.text.toLowerCase();
  if (tokens[0]?.kind !== 'name' || (first !== 'select' && first !== 'with')) return 'Only a SELECT may run.';

  const close = new Map<number, number>();
  const open: number[] = [];
  for (const [i, t] of tokens.entries()) {
    if (t.kind !== 'mark') continue;
    if (t.text === ';') return 'Send one statement.';
    if (t.text === '(') open.push(i);
    if (t.text === ')') {
      const start = open.pop();
      if (start === undefined) return 'The parentheses do not match.';
      close.set(start, i);
    }
  }
  if (open.length) return 'The parentheses do not match.';

  const ctes = commonTables(tokens, close);
  const cteAt = new Set(ctes.map((c) => c.at));
  const mark = (i: number, text: string) => tokens[i]?.kind === 'mark' && tokens[i]?.text === text;
  /** A name after a dot is a column, whatever it is called. */
  const word = (i: number) => (tokens[i]?.kind === 'name' && !mark(i - 1, '.') ? tokens[i]!.text.toLowerCase() : '');
  /** One per open parenthesis: what stands before it, is a table expected next, and are we inside a FROM? */
  const scopes = [{ before: '', select: false, from: false, expecting: false }];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const scope = scopes.at(-1)!;
    const lower = word(i);

    if (lower && REFUSED.has(lower)) return `"${token.text}" is not allowed in a query you propose.`;
    // Oracle and Db2 sequences are read as columns: s.nextval, s.currval.
    if (/^(nextval|currval)$/.test(token.text.toLowerCase()) && token.kind !== 'string') return 'Sequences may not be used.';
    if (lower === 'for' && word(i - 1) === 'value') return 'Sequences may not be used.';

    if (scope.expecting && !(lower === 'lateral' || lower === 'only')) {
      scope.expecting = false;
      if (mark(i, '(')) {
        const nested = !/^(select|with|values)$/.test(word(i + 1));
        scopes.push({ before: '', select: false, from: nested, expecting: nested });
        continue;
      }
      if (token.kind !== 'name' && token.kind !== 'quoted') return 'Read from tables only.';
      const key = nameKey(token);
      const path = [token.text.toLowerCase()];
      while (mark(i + 1, '.') && (tokens[i + 2]?.kind === 'name' || tokens[i + 2]?.kind === 'quoted')) {
        path.push(tokens[i + 2]!.text.toLowerCase());
        i += 2;
      }
      if (mark(i + 1, '.')) return 'Read from tables only.';
      if (mark(i + 1, '(')) return 'Read from tables, not from functions.';
      const name = path.at(-1)!;
      // One defined later, or being defined, is not this name: that would be the real table.
      const cte = path.length === 1 && ctes.some((c) => c.name === key && i > c.to);
      if (!cte && path.length === 1 && ctes.some((c) => c.name === key && i > c.at && i < c.to)) return 'Recursive queries are not allowed.';
      if (cte || (path.length === 1 && name === 'dual')) continue;
      if (path.length > 2 || (path.length === 2 && !schemas.has(path[0]!))) return `"${path.join('.')}" is outside this connection's schema.`;
      if (!tables.has(name)) return `"${name}" is not a table or view in this schema. Use find_tables.`;
      continue;
    }

    if (token.kind === 'mark') {
      if (token.text === '(') scopes.push({ before: word(i - 1), select: false, from: false, expecting: false });
      else if (token.text === ')') scopes.pop();
      else if (token.text === ',' && scope.from) scope.expecting = true;
      continue;
    }

    if (mark(i + 1, '(') && token.kind !== 'string' && token.kind !== 'number' && !cteAt.has(i)) {
      if (token.kind === 'quoted' || mark(i - 1, '.') || !(KEYWORDS.has(lower) || FUNCTIONS.has(lower))) {
        return `"${token.text}" is not on the list of functions known to be harmless.`;
      }
    }
    if (lower === 'select') {
      scope.select = true;
      scope.from = false;
    } else if (lower === 'from') {
      // EXTRACT(year FROM d) and a IS DISTINCT FROM b name no table.
      if (!scope.select && !TAKES_FROM.has(scope.before)) return 'Write SELECT before FROM.';
      if (scope.select && !(word(i - 1) === 'distinct' && /^(is|not)$/.test(word(i - 2)))) {
        scope.from = true;
        scope.expecting = true;
      }
    } else if (lower === 'in' && !mark(i + 1, '(') && !TAKES_FROM.has(scope.before)) {
      return 'Put a list or a SELECT in parentheses after IN.';
    } else if (/^(join|apply|straight_join)$/.test(lower) && scope.from) {
      scope.expecting = true;
    } else if (scope.from && AFTER_FROM.has(lower)) {
      scope.from = false;
    }
  }
  return null;
}
