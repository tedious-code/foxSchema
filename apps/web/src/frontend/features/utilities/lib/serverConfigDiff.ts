/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure environment configuration drift diffing and secret-free export helpers.
 */
import type { ServerConfigCategory, ServerConfigParameter } from '../api/serverConfigApi';

/**
 * `connection`: the values differ but say nothing about the servers — the
 * setting belongs to the connection Fox opened (search_path, the CockroachDB
 * session id) or changes by itself (a GTID set, a timestamp). Shown, not
 * counted as drift.
 */
export type ServerConfigDiffStatus = 'different' | 'same' | 'only-a' | 'only-b' | 'connection';

export interface ServerConfigDiffRow {
  name: string;
  category: ServerConfigCategory;
  status: ServerConfigDiffStatus;
  valueA: string | null;
  valueB: string | null;
  unitA: string | null;
  unitB: string | null;
  redacted: boolean;
}

export interface ServerConfigDiffSummary {
  total: number;
  different: number;
  same: number;
  onlyInA: number;
  onlyInB: number;
  /** Rows that differ only because they describe the connection, not the server. */
  connection: number;
}

export interface ServerConfigDiffResult {
  rows: ServerConfigDiffRow[];
  summary: ServerConfigDiffSummary;
}

export interface ServerConfigDiffReport {
  generatedAt: string;
  labelA: string;
  labelB: string;
  dialectA: string;
  dialectB: string;
  summary: ServerConfigDiffSummary;
  rows: ServerConfigDiffRow[];
}

const REDACTED = '[REDACTED]';

function formatValueWithUnit(value: string | null, unit: string | null, redacted: boolean): string {
  if (value === null) return '—';
  if (redacted) return REDACTED;
  return unit ? `${value} ${unit}` : value;
}

/**
 * Settings whose value is per connection or moves on its own. Two connections
 * to the very same server disagree on these, so a difference is not drift.
 */
const CONNECTION_SCOPED_PARAMS = new Set([
  // PostgreSQL family: set by the connection (schema, client) or the session itself.
  'search_path',
  'application_name',
  'client_encoding',
  'session_authorization',
  'session_id',
  'session_user',
  'database',
  'node_id',
  // MySQL family: per-host identity and counters that change by themselves.
  'timestamp',
  'gtid_executed',
  'gtid_purged',
  'server_uuid',
  'hostname',
  'pseudo_thread_id',
  'last_insert_id',
  'insert_id',
  'identity',
  'rand_seed1',
  'rand_seed2',
  'warning_count',
  'error_count',
  'tidb_last_query_info',
  'tidb_last_ddl_info',
  'tidb_last_txn_info',
  'tidb_current_ts',
  'tidb_config',
]);

/** PostgreSQL `source` values that mean the connection set it, not the server. */
const CONNECTION_SOURCES = new Set(['client', 'session']);

function isConnectionScoped(a: ServerConfigParameter, b: ServerConfigParameter): boolean {
  if (CONNECTION_SCOPED_PARAMS.has(a.name.toLowerCase())) return true;
  const sa = (a.source ?? '').toLowerCase();
  const sb = (b.source ?? '').toLowerCase();
  return CONNECTION_SOURCES.has(sa) || CONNECTION_SOURCES.has(sb);
}

const UNIT_FACTORS: Record<string, { dim: 'time' | 'bytes'; factor: number }> = {
  us: { dim: 'time', factor: 1 },
  ms: { dim: 'time', factor: 1_000 },
  s: { dim: 'time', factor: 1_000_000 },
  min: { dim: 'time', factor: 60_000_000 },
  h: { dim: 'time', factor: 3_600_000_000 },
  d: { dim: 'time', factor: 86_400_000_000 },
  b: { dim: 'bytes', factor: 1 },
  kb: { dim: 'bytes', factor: 1024 },
  mb: { dim: 'bytes', factor: 1024 ** 2 },
  gb: { dim: 'bytes', factor: 1024 ** 3 },
  tb: { dim: 'bytes', factor: 1024 ** 4 },
};

/**
 * Split `"-12.5 ms"` into `["-12.5", "ms"]` by scanning, not by a regex (the
 * security lint rejects the nested-quantifier pattern this needs). Null when
 * the text is not a number optionally followed by letters.
 */
function splitNumberAndUnit(text: string): [string, string] | null {
  const t = text.trim();
  let i = 0;
  if (t[i] === '-') i += 1;
  const digitsStart = i;
  while (i < t.length && t[i]! >= '0' && t[i]! <= '9') i += 1;
  if (i === digitsStart) return null;
  if (t[i] === '.') {
    const fracStart = ++i;
    while (i < t.length && t[i]! >= '0' && t[i]! <= '9') i += 1;
    if (i === fracStart) return null;
  }
  const num = t.slice(0, i);
  const rest = t.slice(i).trim();
  for (const ch of rest) {
    const c = ch.toLowerCase();
    if (c < 'a' || c > 'z') return null;
  }
  return [num, rest];
}

function parseUnit(unit: string | null | undefined): { dim: 'time' | 'bytes'; factor: number } | null {
  if (!unit) return null;
  // `8kB`: an optional whole multiplier, then the unit name.
  const parts = /^\d/.test(unit.trim()) ? splitNumberAndUnit(unit) : [null, unit.trim()];
  if (!parts || !parts[1] || (parts[0] !== null && parts[0].includes('.'))) return null;
  const base = UNIT_FACTORS[parts[1].toLowerCase()];
  if (!base) return null;
  return { dim: base.dim, factor: base.factor * (parts[0] ? Number(parts[0]) : 1) };
}

function quantity(value: string, unit: string | null): { dim: string; amount: number } | null {
  const m = splitNumberAndUnit(value);
  if (!m) return null;
  const own = m[1] ? parseUnit(m[1]) : null;
  if (m[1] && !own) return null;
  const u = own ?? parseUnit(unit);
  const n = Number(m[0]);
  return u ? { dim: u.dim, amount: n * u.factor } : { dim: 'none', amount: n };
}

/**
 * Equal values in different spellings: `0 ms` and `0s`, `16384 × 8kB` and
 * `128MB`, `ON` and `on`. A string compare reported each of these as drift.
 */
export function configValuesMatch(
  valueA: string,
  unitA: string | null,
  valueB: string,
  unitB: string | null,
): boolean {
  if (valueA === valueB && (unitA ?? '') === (unitB ?? '')) return true;
  const a = quantity(valueA, unitA);
  const b = quantity(valueB, unitB);
  if (a && b) return a.dim === b.dim && a.amount === b.amount;
  return (unitA ?? '') === (unitB ?? '') && valueA.trim().toLowerCase() === valueB.trim().toLowerCase();
}

function escapeMdCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Compute a deterministic side-by-side parameter diff between Environment A and Environment B. */
export function diffServerConfigs(
  paramsA: readonly ServerConfigParameter[],
  paramsB: readonly ServerConfigParameter[],
): ServerConfigDiffResult {
  const mapA = new Map<string, ServerConfigParameter>();
  const mapB = new Map<string, ServerConfigParameter>();

  for (const p of paramsA) {
    mapA.set(p.name.toLowerCase(), p);
  }
  for (const p of paramsB) {
    mapB.set(p.name.toLowerCase(), p);
  }

  const allKeys = new Set<string>([...mapA.keys(), ...mapB.keys()]);
  const rows: ServerConfigDiffRow[] = [];

  let different = 0;
  let same = 0;
  let onlyInA = 0;
  let onlyInB = 0;
  let connection = 0;

  for (const key of allKeys) {
    const a = mapA.get(key);
    const b = mapB.get(key);
    const name = a?.name ?? b!.name;
    const category = a?.category ?? b!.category;
    const redacted = Boolean(a?.redacted || b?.redacted);

    if (a && !b) {
      onlyInA += 1;
      rows.push({
        name,
        category,
        status: 'only-a',
        valueA: redacted ? REDACTED : a.value,
        valueB: null,
        unitA: redacted ? null : a.unit,
        unitB: null,
        redacted,
      });
      continue;
    }

    if (!a && b) {
      onlyInB += 1;
      rows.push({
        name,
        category,
        status: 'only-b',
        valueA: null,
        valueB: redacted ? REDACTED : b.value,
        unitA: null,
        unitB: redacted ? null : b.unit,
        redacted,
      });
      continue;
    }

    // Both A and B exist. If redacted, never leak whether hidden secrets differ.
    const valA = redacted ? REDACTED : a!.value;
    const valB = redacted ? REDACTED : b!.value;
    const unitA = redacted ? null : a!.unit;
    const unitB = redacted ? null : b!.unit;
    const isSame = redacted ? true : configValuesMatch(valA, unitA, valB, unitB);
    const status: ServerConfigDiffStatus = isSame
      ? 'same'
      : isConnectionScoped(a!, b!)
        ? 'connection'
        : 'different';

    if (status === 'same') same += 1;
    else if (status === 'connection') connection += 1;
    else different += 1;

    rows.push({
      name,
      category,
      status,
      valueA: valA,
      valueB: valB,
      unitA,
      unitB,
      redacted,
    });
  }

  rows.sort((x, y) => x.name.localeCompare(y.name));

  return {
    rows,
    summary: {
      total: rows.length,
      different,
      same,
      onlyInA,
      onlyInB,
      connection,
    },
  };
}

/** Export a secret-free Markdown drift report (never includes hosts, URLs, or passwords). */
export function exportConfigDiffMarkdown(report: ServerConfigDiffReport): string {
  const lines: string[] = [
    '# Server Configuration Drift Report',
    '',
    `- **Generated:** ${report.generatedAt}`,
    `- **Environment A:** ${escapeMdCell(report.labelA)} (\`${escapeMdCell(report.dialectA)}\`)`,
    `- **Environment B:** ${escapeMdCell(report.labelB)} (\`${escapeMdCell(report.dialectB)}\`)`,
    `- **Summary:** ${report.summary.total} total · ${report.summary.different} different · ${report.summary.onlyInA} only in A · ${report.summary.onlyInB} only in B · ${report.summary.same} identical${report.summary.connection ? ` · ${report.summary.connection} connection-specific (not drift)` : ''}`,
    '',
  ];

  if (report.rows.length === 0) {
    lines.push('_No configuration parameters in this view._');
    return lines.join('\n');
  }

  lines.push(
    `| Parameter | Category | Status | ${escapeMdCell(report.labelA)} | ${escapeMdCell(report.labelB)} |`,
    '| --- | --- | --- | --- | --- |',
  );

  for (const row of report.rows) {
    const valA = formatValueWithUnit(row.valueA, row.unitA, row.redacted);
    const valB = formatValueWithUnit(row.valueB, row.unitB, row.redacted);
    lines.push(
      `| \`${escapeMdCell(row.name)}\` | ${escapeMdCell(row.category)} | ${row.status} | \`${escapeMdCell(valA)}\` | \`${escapeMdCell(valB)}\` |`,
    );
  }

  return lines.join('\n');
}

/** Export a secret-free JSON drift report, enforcing [REDACTED] on any redacted parameter. */
export function exportConfigDiffJson(report: ServerConfigDiffReport): string {
  const safeReport: ServerConfigDiffReport = {
    generatedAt: report.generatedAt,
    labelA: report.labelA,
    labelB: report.labelB,
    dialectA: report.dialectA,
    dialectB: report.dialectB,
    summary: { ...report.summary },
    rows: report.rows.map((row) => ({
      name: row.name,
      category: row.category,
      status: row.status,
      valueA: row.redacted && row.valueA !== null ? REDACTED : row.valueA,
      valueB: row.redacted && row.valueB !== null ? REDACTED : row.valueB,
      unitA: row.redacted ? null : row.unitA,
      unitB: row.redacted ? null : row.unitB,
      redacted: row.redacted,
    })),
  };
  return JSON.stringify(safeReport, null, 2);
}
