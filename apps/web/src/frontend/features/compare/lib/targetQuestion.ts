/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the AI is told of the target when it is asked about a migration.
 */
/** The compared schema, when it is not the one the connection was saved with. */
export function otherSchema(
  connections: ReadonlyArray<{ id: string; schema?: string }>,
  connectionId: string | null | undefined,
  schema: string | undefined,
): { schema?: string } {
  const saved = connections.find((c) => c.id === connectionId)?.schema;
  return schema && schema !== saved ? { schema } : {};
}

/** False for the note shown in place of a script while nothing is ticked. */
export const hasStatement = (sql: string | null | undefined): sql is string =>
  !!sql && sql.split('\n').some((line) => line.trim() !== '' && !line.trim().startsWith('--'));

interface RunStep {
  action: string;
  objectType: string;
  objectName: string;
  status: string;
  error?: string;
}

/** The errors of a run, for the box the person can edit: one can quote a value from the data. */
export const runErrors = (items: readonly RunStep[], otherwise: string | null | undefined): string =>
  items.flatMap((i) => (i.error ? [`${i.objectName}: ${i.error}`] : [])).join('\n') || (otherwise ?? '');

/** Each step of a run and how it ended, and what it left behind. Without the errors: nobody can edit this one. */
export function describeRun(items: readonly RunStep[], outcome: string): string {
  return [
    'Migration run in Fox Schema',
    `Outcome: ${outcome}`,
    'Steps:',
    ...items.map((i) => `- ${i.action} ${i.objectType} ${i.objectName}: ${i.status}`),
  ].join('\n');
}

export const EXPLAIN_MIGRATION =
  'Explain what this migration changes, and what could go wrong: lost data, long locks, statements that can fail. If something should change before it runs, draft it.';
export const EXPLAIN_ROLLBACK = 'This is the rollback of a migration. Explain what it brings back, and what it cannot.';
export const FIX_MIGRATION = 'This migration did not go through. Say why, how to check what was already applied, and draft what to run next.';
