/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * "Skip & retry": what else has to stay out once one object is skipped.
 *
 * A view over a table whose new columns were skipped is created broken on an
 * engine that does not check (SQLite), and fails on one that does. The same
 * rule as the server's "Skip failures" run: a later step whose SQL names an
 * object that was left out is left out too.
 */
import type { MigrationStep } from '@foxschema/ui-shared';

export interface SkippedObject {
  objectName: string;
  objectType: string;
  action: string;
  reason: string;
}

const withoutComments = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

function names(step: MigrationStep, objectName: string): boolean {
  const bare = (objectName.split('.').at(-1) ?? objectName).replace(/^["`[]|["`\]]$/g, '');
  if (!bare) return false;
  const escaped = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|[^\\w$#])["\`[]?${escaped}["\`\\]]?(?![\\w$#])`, 'i');
  return step.statements.some((sql) => pattern.test(withoutComments(sql)));
}

/** Routines are created before tables are altered, and still use what the ALTER adds. */
const RUNS_EARLY: ReadonlySet<string> = new Set(['FUNCTION', 'PROCEDURE']);

/** The skipped object and everything in the plan that cannot run without it, in plan order. */
export function objectsToSkip(plan: readonly MigrationStep[], objectName: string): SkippedObject[] {
  const first = plan.findIndex((s) => s.objectName === objectName);
  if (first < 0) return [];
  const asSkipped = (s: MigrationStep, reason: string): SkippedObject => ({
    objectName: s.objectName,
    objectType: s.objectType,
    action: s.action,
    reason,
  });
  const out = [asSkipped(plan[first]!, 'Skipped by you after it failed. Not applied to the target.')];
  for (let i = 0; i < out.length; i++) {
    const missing = out[i]!.objectName;
    const at = plan.findIndex((s) => s.objectName === missing);
    plan.forEach((step, index) => {
      if (step.action === 'DROP' || out.some((o) => o.objectName === step.objectName)) return;
      if (index < at && !RUNS_EARLY.has(step.objectType)) return;
      if (names(step, missing)) out.push(asSkipped(step, `Not run: it uses ${missing}, which was skipped.`));
    });
  }
  return out;
}
