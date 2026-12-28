/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the Access screens tell the assistant: Fox's own answer, already worked
 * out, so the AI explains it instead of guessing who can do what.
 */
import { privilegeTargetLabel, type AccessReport, type AccessSource, type EffectiveAccess } from '@foxschema/ui-shared';

/** Enough to explain an account; what is left out is counted, never dropped quietly. */
const MAX_LINES = 60;

function listed(lines: readonly string[], what: string): string[] {
  const rest = lines.length - MAX_LINES;
  return rest > 0 ? [...lines.slice(0, MAX_LINES), `(${rest} more ${what} not listed)`] : [...lines];
}

function source(s: AccessSource): string {
  const from = s.kind === 'role' ? `through role ${s.chain.join(' > ') || s.via}` : s.kind === 'denied' ? 'DENIED' : 'granted directly';
  return `${s.privilege} ${from}${s.grantable ? ', may pass it on' : ''}`;
}

/** One account or role: what it may do, and where each part comes from. */
export function describeEffective(effective: EffectiveAccess, engine: string): string {
  const may = effective.summary.filter((s) => s.granted).map((s) => s.permission);
  const objects = effective.objects.map((o) => {
    const label = privilegeTargetLabel({ objectType: o.objectType, objectSchema: o.schema, objectName: o.name, columnName: o.column });
    const sources = [...new Set(o.permissions.flatMap((p) => p.sources.map(source)))];
    return `- ${label}: ${sources.join('; ') || 'nothing'}`;
  });
  return [
    `Access of ${effective.principal} on ${engine}, as Fox reads it from the catalog`,
    `May: ${may.join(', ') || 'nothing'}`,
    `Roles it is in: ${effective.inheritedRoles.join(', ') || 'none'}`,
    ...(objects.length > 0 ? ['Grants:', ...listed(objects, 'objects')] : ['Grants: none']),
    ...effective.findings.map((f) => `Finding: ${f}`),
    ...effective.warnings.map((w) => `Warning: ${w}`),
  ].join('\n');
}

/** Everyone at once: who holds how much, and what Fox flagged. */
export function describeAccessReport(report: AccessReport, engine: string): string {
  return [
    `Access report on ${engine}: ${report.principals.length - report.roleCount} users, ${report.roleCount} roles, ${report.grantedPrivilegeCount} grants`,
    ...listed(
      report.findings.map((f) => `Finding (${f.severity}): ${f.message}`),
      'findings'
    ),
    'Users and roles:',
    ...listed(
      report.principals.map((p) => `- ${p.principal} (${p.kind}): ${p.accessType}, ${p.risk} risk, ${p.objectCount} objects, ${p.source}`),
      'users and roles'
    ),
  ].join('\n');
}

/** Who reaches one object. */
export function describeWhoCanAccess(
  object: string,
  who: ReadonlyArray<{ principal: string; kind: string; permissions: readonly string[] }>,
  engine: string
): string {
  return [
    `Who can access ${object} on ${engine}, counting roles, schema and database grants, PUBLIC and superusers`,
    ...(who.length > 0
      ? listed(
          who.map((w) => `- ${w.principal} (${w.kind}): ${w.permissions.join(', ')}`),
          'users and roles'
        )
      : ['Nobody, as far as the catalog shows']),
  ].join('\n');
}
