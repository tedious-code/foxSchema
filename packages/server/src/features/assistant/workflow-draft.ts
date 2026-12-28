/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A workflow drafted by the AI, turned into one the designer can open.
 *
 * Built from an allow-list, not cleaned up: Fox writes the id, the manual
 * trigger and the connections itself, and takes only named steps and fields.
 * No step here can send data out of Fox or read a secret, and the only code is
 * a column's expression, which the engine runs in its sandbox. Whoever wants
 * more adds it in the designer.
 */
import { randomUUID } from 'node:crypto';
import { connectionCredentialId, type AssistantItem, type AssistantWorkflowStep } from '@foxschema/shared';
import { sqlStatementCategories } from '@foxschema/sql';
import { ServiceError } from '../../platform/contracts/actor';
import { runsPrograms } from './assistant-safety';
import { hidesText } from './safe-select';

/** A connection the AI may put in a workflow, by the name it was given. */
export interface DraftConnection {
  id: string;
  name: string;
  dialect: string;
  engine: string;
}

type Role = 'source' | 'transform' | 'sink';
type Json = Record<string, unknown>;

interface Step {
  role: Role;
  database?: true;
  /** The settings the AI may use, as it is told them. */
  config: Record<string, string>;
  /** Settings Fox writes itself. */
  fixed?: Json;
  note: string;
}

const STEPS: Record<string, Step> = {
  'source.db.sql': {
    role: 'source',
    database: true,
    config: { sql: 'one SELECT, or a script whose last statement returns rows' },
    note: 'Reads rows. The whole result is held in memory, so limit a big table with WHERE. Also runs plain SQL, such as a check after a load.',
  },
  'sink.db.mapped-insert': {
    role: 'sink',
    database: true,
    config: {
      table: 'target table',
      mode: '"mapped"',
      columnMapping:
        'list of {targetColumn, sourcePath, expression?, defaultValue?}; expression is one JavaScript expression of `value`, such as "Number(value) / 100"',
      upsertKeys: 'key columns, so running it again updates rows instead of repeating them; PostgreSQL and SQLite only',
    },
    note: 'Writes records into a table, with types and names converted. On PostgreSQL and SQLite it creates a missing table with simple types.',
  },
  'sink.db.sql': {
    role: 'sink',
    database: true,
    config: { mode: '"statement"', sql: 'one statement, run once for each record; {{record.field}} binds a value' },
    note: 'For an UPDATE, or an insert only the engine itself can say.',
  },
  'transform.map': { role: 'transform', config: { mappings: 'object of newField: "old.path"', includeOriginal: 'boolean, true by default' }, note: 'Renames or picks fields.' },
  'transform.condition': {
    role: 'transform',
    config: { field: 'path', operator: 'equals | notEquals | greaterThan | greaterThanOrEqual | lessThan | lessThanOrEqual | contains | exists', value: 'any' },
    note: 'Two outputs: "true" and "false".',
  },
  'transform.dedupe': { role: 'transform', config: { keys: 'list of fields', keep: '"first" | "last"' }, note: 'Outputs "out" and "rejects" (the repeated records).' },
  'transform.verify': {
    role: 'transform',
    config: {
      rules: 'list of {field, op, value?, message?}; op: exists, notEmpty, equals, notEquals, gt, gte, lt, lte, matches, oneOf, minLength, maxLength',
      onInvalid: '"reject" (to the output "rejects") | "fail" (stops the run) | "annotate"',
    },
    note: 'Outputs "out" and "rejects".',
  },
  'transform.db.lookup': {
    role: 'transform',
    database: true,
    config: { sql: 'one SELECT that returns at least one column, run once for each record; {{record.field}} binds a value' },
    // Merged into the record, a column named like one of its own would hide a miss.
    fixed: { targetField: 'match' },
    note: 'Looks each record up in any connection. The first row found goes in the field "match"; with no row there is no "match".',
  },
  'transform.redact': { role: 'transform', config: { fields: 'list', strategy: '"mask" | "hash" | "null" | "drop"' }, note: 'Hides personal data.' },
  'transform.aggregate': { role: 'transform', config: { groupBy: 'list of fields', metrics: 'list of {fn: count|sum|avg|min|max, field?, as}' }, note: 'Counts and totals.' },
  'transform.sort': { role: 'transform', config: { keys: 'list of {field, direction}', limit: 'number' }, note: 'Sorts, keeps the first ones.' },
  'sink.file.delimited': {
    role: 'sink',
    config: { path: 'file name', columns: 'list', header: 'boolean', mode: '"overwrite" | "append"' },
    note: 'A CSV file in the workflow file folder of the Fox server. Good for rejected records.',
  },
};

const MAX_STEPS = 40;

/** What the AI is told, once it is asked for a workflow. */
export function workflowGuide(connections: readonly DraftConnection[]): string {
  return JSON.stringify({
    connections: connections.map(({ name, engine }) => ({ name, engine })),
    format: {
      name: 'short name',
      description: 'what it does, in one or two sentences',
      pipelines: [
        {
          id: 'load_customers',
          name: 'Copy customers',
          steps: [
            { id: 'read', type: 'source.db.sql', what: 'Read customers', connection: 'a name from connections', config: { sql: 'SELECT …' } },
            { id: 'write', type: 'sink.db.mapped-insert', what: 'Write them to the new table', connection: 'another name', config: { mode: 'mapped', table: '…', columnMapping: [] } },
          ],
          links: [{ from: 'read', to: 'write', output: 'only for a step with more than one output' }],
        },
      ],
      dependencies: [{ from: 'load_customers', to: 'another pipeline', on: 'success | failure | always' }],
    },
    steps: Object.entries(STEPS).map(([type, { role, config, note }]) => ({ type, role, config, note })),
    rules: [
      'Every pipeline starts with a source.db.sql step, and pipelines run in the order of dependencies: parents before children.',
      'Look up the structure of every database it uses first, with read_structure.',
      'Make it safe to run twice.',
      'End a data move with a pipeline that fails the run when something is missing; reading two counts checks nothing. Read the keys from the origin, look each one up in the target with transform.db.lookup, then transform.verify with the rule {field: "match", op: "exists", message: what is missing} and onInvalid "fail".',
      'That lookup is one query for each record. For a big table compare counts instead: read SELECT COUNT(*) AS n from the origin, look up SELECT COUNT(*) AS n FROM target HAVING COUNT(*) >= {{record.n}}, then the same transform.verify. Rows that were in the target before can hide a missing one, so say that.',
      'It starts by hand. The person can add a schedule, messages, web requests and scripts in the designer; you cannot.',
    ],
  });
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const refuse = (message: string): never => {
  throw new ServiceError('invalid_input', message);
};
const list = (value: unknown, what: string): unknown[] => (value === undefined ? [] : Array.isArray(value) ? value : refuse(`${what} must be a list.`));
const text = (value: unknown, what: string, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) refuse(`${what} must be text of at most ${max} characters.`);
  return (value as string).trim();
};
const idOf = (value: unknown, what: string): string => {
  const id = text(value, what, 60);
  return /^[a-z0-9_-]+$/i.test(id) ? id : refuse(`${what} may hold letters, digits, - and _ only.`);
};

const changesData = (sql: string, dialect: string): boolean => sqlStatementCategories(sql, dialect).some((category) => category !== 'read');

/** Check raw string keys and leaves before JSON escaping can mask `\r`, `\b`, or `\f`. */
function hasHiddenText(value: unknown): boolean {
  if (typeof value === 'string') return hidesText(value);
  if (Array.isArray(value)) return value.some(hasHiddenText);
  if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (hidesText(k) || hasHiddenText(v)) return true;
    }
  }
  return false;
}

/** The checked draft, or a `ServiceError` that tells the AI what to put right. */
export async function buildWorkflow(input: unknown, connections: readonly DraftConnection[]): Promise<Extract<AssistantItem, { kind: 'workflow' }>> {
  if (!isObject(input)) return refuse('Send the workflow as an object.');
  const whole = JSON.stringify(input);
  // Check raw string leaves as well as the JSON form so `\r`, `\b`, `\f` cannot slip past JSON.stringify.
  if (hasHiddenText(input) || hidesText(whole) || /\\u00[01]/.test(whole)) refuse('The workflow holds hidden characters.');
  if (/\{\{\s*secrets\b/i.test(whole)) refuse('A drafted workflow may not use secrets.');
  const name = text(input.name, 'name', 100);
  const steps: AssistantWorkflowStep[] = [];
  const used = new Map<string, DraftConnection>();

  const pipelines = list(input.pipelines, 'pipelines').map((raw) => {
    if (!isObject(raw)) return refuse('Each pipeline must be an object.');
    const id = idOf(raw.id, 'The pipeline id');
    const pipes = list(raw.steps, `The steps of ${id}`).map((step) => {
      if (!isObject(step)) return refuse(`Each step of ${id} must be an object.`);
      const stepId = idOf(step.id, 'The step id');
      const at = `${id}, step ${stepId}`;
      const type = String(step.type);
      const known = Object.hasOwn(STEPS, type) ? STEPS[type]! : refuse(`${at}: there is no step type "${type.slice(0, 60)}" for a draft.`);
      const config = isObject(step.config) ? step.config : {};
      const extra = Object.keys(config).filter((key) => !Object.hasOwn(known.config, key));
      if (extra.length > 0) refuse(`${at}: ${extra.slice(0, 5).join(', ')} cannot be set in a draft.`);
      const what = text(step.what, `${at}: what`, 200);
      let connection: DraftConnection | undefined;
      if (known.database) {
        connection = connections.find((c) => c.name === step.connection) ?? refuse(`${at}: "connection" must be one of the names in connections.`);
        used.set(connection.id, connection);
      }
      const sql = typeof config.sql === 'string' ? config.sql : undefined;
      if (sql !== undefined && runsPrograms(sql)) refuse(`${at}: SQL in a draft may not run programs on the server.`);
      const changes = connection !== undefined && (known.role === 'sink' || (sql !== undefined && changesData(sql, connection.dialect)));
      const code = (Array.isArray(config.columnMapping) ? config.columnMapping : []).flatMap((c: unknown) =>
        isObject(c) && c.expression !== undefined ? [`${String(c.targetColumn)} = ${String(c.expression)}`] : []
      );
      const into = known.role === 'sink' ? (config.table ?? config.path) : undefined;
      steps.push({
        what,
        type,
        changes,
        ...(connection ? { connection: connection.name } : {}),
        ...(typeof into === 'string' ? { into } : {}),
        ...(sql ? { sql } : {}),
        ...(code.length > 0 ? { code } : {}),
      });
      return {
        dialect: connection?.dialect,
        pipe: { id: stepId, role: known.role, type, intent: what, config: { ...config, ...known.fixed }, ...(connection ? { credentialId: connectionCredentialId(connection.id) } : {}) },
      };
    });
    const edges = list(raw.links, `The links of ${id}`).map((link) => {
      if (!isObject(link)) return refuse(`Each link of ${id} must be an object.`);
      return { from: idOf(link.from, 'from'), to: idOf(link.to, 'to'), ...(link.output === undefined ? {} : { fromPort: text(link.output, 'output', 60) }) };
    });
    for (const { pipe } of pipes) {
      const stops = 'onInvalid' in pipe.config && pipe.config.onInvalid !== 'reject';
      // The engine drops records sent to an output that leads nowhere, and the run succeeds.
      if (pipe.type === 'transform.verify' && !stops && !edges.some((e) => e.from === pipe.id && e.fromPort === 'rejects')) {
        refuse(`${id}, step ${pipe.id}: records that fail this check would be lost without a word. Set onInvalid to "fail", or link its output "rejects" to a step.`);
      }
    }
    return { id, name: raw.name === undefined ? id : text(raw.name, `The name of ${id}`, 100), pipes, edges };
  });
  if (steps.length === 0) refuse('The workflow has no steps.');
  if (steps.length > MAX_STEPS) refuse(`A draft can have at most ${MAX_STEPS} steps.`);

  const dependencies = list(input.dependencies, 'dependencies').map((d) =>
    isObject(d) ? { from: idOf(d.from, 'from'), to: idOf(d.to, 'to'), ...(d.on === undefined ? {} : { on: d.on }) } : refuse('Each dependency must be an object.')
  );
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'workflow';
  const document = {
    // Never the id of a saved workflow: Save would replace that one.
    id: `${slug}-${randomUUID().slice(0, 8)}`,
    name,
    ...(input.description === undefined ? {} : { description: text(input.description, 'description', 1_000) }),
    triggers: [{ id: 'manual', kind: 'manual', enabled: true }],
    pipelines: pipelines.map(({ pipes, ...pipeline }) => ({ ...pipeline, pipes: pipes.map((p) => p.pipe) })),
    dependencies,
  };
  await checkWithEngine(document, new Map(pipelines.flatMap((p) => p.pipes.map((s) => [`${p.id}/${s.pipe.id}`, s.dialect] as const))));
  return { kind: 'workflow', name, document, steps, connections: [...used.values()].map((c) => ({ id: c.id, name: c.name })) };
}

/** The checks the engine makes when a workflow is saved. */
async function checkWithEngine(document: object, dialects: ReadonlyMap<string, string | undefined>): Promise<void> {
  // The engine is large, and most chats never draft a workflow.
  const engine = await import('@foxschema/workflow-engine');
  const registry = engine.createDefaultPipeRegistry();
  try {
    const workflow = engine.parseWorkflow(document);
    engine.planWorkflow(workflow);
    for (const pipeline of workflow.pipelines) {
      engine.assertRunnableRoots(pipeline);
      engine.planExecution(pipeline);
      for (const pipe of pipeline.pipes) {
        const dialect = dialects.get(`${pipeline.id}/${pipe.id}`);
        try {
          // With the engine named: some settings work on a few of them only.
          registry.get({ ...pipe, config: { ...pipe.config, ...(dialect ? { dialect } : {}) } });
        } catch (error: unknown) {
          throw new Error(`${pipeline.id}, step ${pipe.id}: ${messageOf(error)}`, { cause: error });
        }
      }
      engine.assertKnownFromPorts(registry, new Map(pipeline.pipes.map((p) => [p.id, p])), pipeline.edges);
    }
  } catch (error: unknown) {
    refuse(messageOf(error).slice(0, 1_500));
  }
}

function messageOf(error: unknown): string {
  const issues = (error as { issues?: Array<{ path: PropertyKey[]; message: string }> }).issues;
  if (Array.isArray(issues)) return issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join('; ');
  return error instanceof Error ? error.message : 'It is not a workflow.';
}
