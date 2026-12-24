/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop Column: what depends on a column, and the SQL to drop it in order.
 *
 * Three rules hold everywhere. Nothing is dropped with CASCADE. An object that
 * would change meaning without the column (a two-column unique rule, a partial
 * index, a view) stops the plan instead of being altered behind its owner's
 * back. And "nothing found" is never "safe": what could not be read, and what
 * no scan can see, is always listed.
 */
import { dialectFamily, PROVIDER_SETTINGS } from '@foxschema/sql';
import { foldIdent } from './column-drop-text.js';
import { resolveColumnDrop } from './column-drop.registry.js';
import type { ColumnChangeStep } from './column-change.types.js';
import type {
  ColumnDropAction,
  ColumnDropItem,
  ColumnDropObject,
  ColumnDropPlan,
  ColumnDropQuery,
  ColumnDropQueryResult,
  ColumnDropScan,
  ColumnDropTarget,
} from './column-drop.types.js';

const engineName = (dialect: string) => PROVIDER_SETTINGS[dialect.toLowerCase()]?.label ?? dialect;

export function dialectSupportsColumnDrop(dialect: string): boolean {
  return Boolean(resolveColumnDrop(dialect));
}

export function columnDropUnsupported(dialect: string): string {
  return `Drop Column is not available for ${engineName(dialect)} yet.`;
}

/** The read-only catalog queries of a scan, or why there are none. */
export function buildColumnDropQueries(dialect: string, target: ColumnDropTarget): ColumnDropQuery[] | { error: string } {
  const impl = resolveColumnDrop(dialect);
  if (!impl) return { error: columnDropUnsupported(dialect) };
  if (!target.table || !target.column) return { error: 'table and column are required.' };
  return impl.queries(target);
}

/** A scan from the queries' answers. Each query that failed becomes a gap. Throws when the column was not read. */
export function readColumnDropScan(
  dialect: string,
  target: ColumnDropTarget,
  results: Record<string, ColumnDropQueryResult>
): ColumnDropScan {
  const impl = resolveColumnDrop(dialect);
  if (!impl) throw new Error(columnDropUnsupported(dialect));
  const scan = impl.read(target, results);
  const failed = impl.queries(target).flatMap((q) => {
    const answer = results[q.id];
    if (answer && 'rows' in answer) return [];
    return [`${q.label} could not be read: ${answer?.error ?? 'no answer'}`];
  });
  return { dialect: dialect.toLowerCase(), ...scan, gaps: [...failed, ...scan.gaps] };
}

const list = (names: string[]) => names.join(', ');

/** What the plan does with one object, and the sentence that says so. */
function decide(o: ColumnDropObject, scan: ColumnDropScan): { action: ColumnDropAction; effect: string } {
  const column = scan.column.name;
  const same = (a: string) => foldIdent(a, scan.dialect) === foldIdent(column, scan.dialect);
  const others = (o.columns ?? []).filter((c) => c && !same(c));
  const block = (effect: string) => ({ action: 'block' as const, effect });
  const drop = (effect: string) => ({ action: 'drop' as const, effect: o.implicit ? 'Goes with the column.' : effect });

  if (o.refuse) return block(o.refuse);
  switch (o.kind) {
    case 'primary-key':
      return block('The column is in the primary key. Give the table another key first.');
    case 'inbound-foreign-key':
      return block(`${o.table ?? scan.table} points at this column. Drop or change that foreign key first.`);
    case 'generated-column':
      return block('Its value is computed from this column. Drop it or change its expression first.');
    case 'default':
    case 'sequence':
    case 'statistics':
      return drop('Dropped before the column.');
    case 'foreign-key':
      return others.length > 0
        ? block(`This key also covers ${list(others)}, so dropping it would lose a rule about them. Decide on it first.`)
        : drop('Dropped before the column.');
    case 'unique':
      return others.length > 0
        ? block(`This rule also covers ${list(others)}. Without ${column} it would mean something else. Decide on it first.`)
        : drop('Dropped before the column.');
    case 'check':
      return others.length > 0
        ? block(`This rule also names ${list(others)}. Drop it or rewrite it first.`)
        : drop('Dropped before the column.');
    case 'index': {
      if (o.partial || o.expression) {
        return block(
          `${o.partial ? 'A partial' : 'An expression'} index: without ${column} it would mean something else. Drop it or rewrite it first.`
        );
      }
      const isKey = (o.columns ?? []).some(same);
      if (o.unique && isKey && others.length > 0) {
        return block(`This unique index also covers ${list(others)}. Without ${column} it would mean something else. Decide on it first.`);
      }
      if (isKey && others.length === 0) return drop('Dropped before the column.');
      return { action: 'rebuild', effect: `Dropped, then created again on ${list(others)}.` };
    }
    default: {
      if (o.certain) return block('It uses this column. Change or drop it first.');
      return {
        action: 'review',
        effect: o.detail?.startsWith('Reads or writes every column')
          ? 'It may break or return different columns. Read it before running.'
          : 'Its text names this column. Read it before running.',
      };
    }
  }
}

export const COLUMN_DROP_DATA_WARNING =
  "The column's data is lost for good. The rollback script puts the structure back, not the values: take a backup if you may need them.";

const step = (title: string, sql: string, note?: string): ColumnChangeStep => ({
  phase: 'add',
  title,
  rerunSafe: false,
  sql,
  ...(note ? { note } : {}),
});

const KIND_NAME: Partial<Record<ColumnDropObject['kind'], string>> = {
  index: 'index',
  unique: 'unique constraint',
  check: 'check constraint',
  default: 'default',
  'foreign-key': 'foreign key',
  statistics: 'statistics',
  sequence: 'sequence',
};
const titled = (o: ColumnDropObject) => `${KIND_NAME[o.kind] ?? o.kind} ${o.name}`.trim();

function stepsFor(scan: ColumnDropScan, items: ColumnDropItem[]): { steps: ColumnChangeStep[]; rollback: string } {
  const drops = items.filter((i) => i.action === 'drop' && !i.implicit);
  const rebuilds = items.filter((i) => i.action === 'rebuild');
  // Foreign keys off first and on last: an engine may lean on an index for one.
  const order = (i: ColumnDropItem) => (i.kind === 'foreign-key' ? 0 : i.kind === 'sequence' ? 2 : 1);
  drops.sort((a, b) => order(a) - order(b));
  const restore = items.filter((i) => i.action === 'drop' && i.createSql).sort((a, b) => order(b) - order(a));
  const name = scan.column.name;
  const intro =
    `-- Rollback for: drop ${scan.table}.${name}\n` +
    '-- Puts the structure back. The values are gone: refill the column from a backup.\n' +
    '-- A key or a rule below can fail until the column holds valid values.\n';

  if (scan.style === 'one-alter') {
    const clauses = [
      ...drops.map((i) => i.dropSql!),
      ...rebuilds.map((i) => i.dropSql!),
      scan.dropColumnSql,
      ...rebuilds.map((i) => i.rebuildSql!),
    ];
    const back = [
      ...rebuilds.map((i) => i.dropSql!),
      ...scan.addColumnSql,
      ...rebuilds.map((i) => i.createSql!),
      ...restore.map((i) => i.createSql!),
    ];
    const alter = (parts: string[]) => `ALTER TABLE ${scan.target}\n  ${parts.join(',\n  ')};`;
    const extra = [
      ...drops.map((i) => `drops ${titled(i)}`),
      ...rebuilds.map((i) => `rebuilds ${titled(i)} without the column`),
    ];
    return {
      steps: [
        step(
          `Drop ${name}`,
          alter(clauses),
          `${extra.length ? `Also ${list(extra)}. ` : ''}One statement: ${engineName(scan.dialect)} commits each statement as it runs, so this way it all happens or none of it does.`
        ),
      ],
      rollback: `${intro}${alter(back)}\n`,
    };
  }

  const steps = [
    ...drops.map((i) => step(`Drop ${titled(i)}`, i.dropSql!)),
    ...rebuilds.map((i) => step(`Drop ${titled(i)}, to rebuild it`, i.dropSql!)),
    step(`Drop ${name}`, scan.dropColumnSql, 'No CASCADE: if something Fox did not see still depends on the column, the database can refuse.'),
    ...rebuilds.map((i) => step(`Create ${titled(i)} again without ${name}`, i.rebuildSql!)),
  ];
  const sequences = restore.filter((i) => i.kind === 'sequence');
  const back = [
    ...rebuilds.map((i) => i.dropSql!),
    ...sequences.map((i) => i.createSql!),
    ...scan.addColumnSql,
    ...rebuilds.map((i) => i.createSql!),
    ...restore.filter((i) => i.kind !== 'sequence').map((i) => i.createSql!),
  ];
  return { steps, rollback: `${intro}${back.join('\n')}\n` };
}

/** The steps as one script that applies whole or not at all. */
function scriptOf(scan: ColumnDropScan, steps: ColumnChangeStep[]): string {
  const body = (trim: boolean) =>
    steps.map((s, i) => `-- Step ${i + 1}: ${s.title}\n${trim ? s.sql.replace(/;\s*$/, '') : s.sql}`).join('\n');
  if (scan.style === 'one-alter') return `${body(false)}\n`;
  // SQL Server takes a transaction only as one batch, so no `;` before COMMIT.
  if (dialectFamily(scan.dialect) === 'sqlserver') {
    return `SET XACT_ABORT ON\nBEGIN TRANSACTION\n${body(true)}\nCOMMIT TRANSACTION;\n`;
  }
  return `BEGIN;\n${body(false)}\nCOMMIT;\n`;
}

export function planColumnDrop(scan: ColumnDropScan): ColumnDropPlan {
  const items = scan.objects.map((o): ColumnDropItem => ({ ...o, ...decide(o, scan) }));
  const rank: Record<ColumnDropAction, number> = { block: 0, review: 1, rebuild: 2, drop: 3 };
  items.sort((a, b) => rank[a.action] - rank[b.action]);
  const findings = { items, gaps: scan.gaps, limits: scan.limits };
  if (scan.refuse) return { ok: false, error: scan.refuse, ...findings };
  const blocking = items.filter((i) => i.action === 'block');
  if (blocking.length > 0) {
    return {
      ok: false,
      error:
        `${blocking.length === 1 ? 'One thing needs' : `${blocking.length} things need`} your decision before ` +
        `${scan.column.name} can go. Deal with ${blocking.length === 1 ? 'it' : 'them'}, then scan again.`,
      ...findings,
    };
  }
  const { steps, rollback } = stepsFor(scan, items);
  return {
    ok: true,
    steps,
    rollback,
    script: scriptOf(scan, steps),
    transaction: scan.style === 'statements',
    warnings: [COLUMN_DROP_DATA_WARNING],
    needsReview: items.some((i) => i.action === 'review'),
    ...findings,
  };
}
