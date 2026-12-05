/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure environment configuration drift diffing and secret-free export helpers.
 */
import type { ServerConfigCategory, ServerConfigParameter } from '../api/serverConfigApi';

export type ServerConfigDiffStatus = 'different' | 'same' | 'only-a' | 'only-b';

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
    const isSame = redacted ? true : valA === valB && (unitA ?? '') === (unitB ?? '');

    if (isSame) {
      same += 1;
    } else {
      different += 1;
    }

    rows.push({
      name,
      category,
      status: isSame ? 'same' : 'different',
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
    `- **Summary:** ${report.summary.total} total · ${report.summary.different} different · ${report.summary.onlyInA} only in A · ${report.summary.onlyInB} only in B · ${report.summary.same} identical`,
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
