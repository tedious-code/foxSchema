/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which in-process engine paths the designer may reach, and what it takes.
 * Anything not listed — public trigger ingress above all — is not mounted
 * behind a FoxSchema session.
 */
import type { Permission } from '@foxschema/shared';
import { linkedConnectionId } from '@foxschema/shared';
import { sqlConditionProbe } from '@foxschema/workflow-engine';

export interface EngineRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  /** Path under `/api/workflow/engine`, in Fastify `:param` syntax. */
  path: string;
  permission: Permission;
  /** Starts engine work, so it is refused while the engine is not accepting runs. */
  startsRun?: true;
  /**
   * The workflow whose saved connections the caller must be able to use:
   * the request body, the stored workflow `:id`, both (a save must not drop a
   * connection the caller cannot use), or the snapshot of run `:id`.
   */
  connections?: 'body' | 'workflow' | 'body-and-stored' | 'run' | 'run-list';
  /**
   * Saves or starts work, which will then use what the workflow names: the
   * caller must be allowed to run its SQL through each saved connection
   * themselves (`sqlUseIn`, WorkflowConnectionGrants.sqlNotAllowedFor), and
   * to use each engine credential (`credentialIdsIn`,
   * WorkflowCredentialOwners.notUsableBy). Reading does not take it — a
   * member may still open the workflow.
   */
  savesOrStarts?: true;
  /** An engine credential route: listed, stored and deleted only within the caller's workspaces. */
  credentials?: 'list' | 'create' | 'delete';
}

/**
 * Every engine route the designer may reach, and what it takes to reach it.
 *
 * Deliberately absent — and not registered on the FoxSchema mount: public
 * trigger ingress, `/setup/credentials`, dry runs, agent propose, pipeline
 * mutate, run snapshots, and the extra variable endpoints the designer does
 * not call. Add a route here only when a screen needs it, then mount it.
 *
 * Reading follows `workflow.access`. Anything that changes a definition, or
 * touches environments and variables, is `workflow.design`. Starting and
 * steering runs is `workflow.run`. Creating or deleting an engine credential
 * stores a secret, so it is `workflow.admin`; listing them returns names and
 * kinds only, which authoring needs.
 */
export const ENGINE_ROUTES: readonly EngineRoute[] = [
  { method: 'GET', path: '/pipes', permission: 'workflow.access' },
  { method: 'GET', path: '/middleware', permission: 'workflow.access' },
  { method: 'GET', path: '/workflows', permission: 'workflow.access' },
  { method: 'GET', path: '/workflows/:id', permission: 'workflow.access', connections: 'workflow' },
  { method: 'GET', path: '/workflows/:id/export', permission: 'workflow.access', connections: 'workflow' },
  { method: 'GET', path: '/runs', permission: 'workflow.access', connections: 'run-list' },
  // A run's detail and events carry what its connections returned (debug
  // samples are rows), so they follow the same rule as running it.
  { method: 'GET', path: '/runs/:id', permission: 'workflow.access', connections: 'run' },
  { method: 'GET', path: '/runs/:id/failure', permission: 'workflow.access', connections: 'run' },
  { method: 'GET', path: '/runs/:id/events', permission: 'workflow.access', connections: 'run' },
  { method: 'GET', path: '/runs/:id/events/stream', permission: 'workflow.access', connections: 'run' },

  { method: 'POST', path: '/workflows/validate', permission: 'workflow.design' },
  { method: 'POST', path: '/workflows/import', permission: 'workflow.design', connections: 'body', savesOrStarts: true },
  { method: 'PUT', path: '/workflows/:id', permission: 'workflow.design', connections: 'body-and-stored', savesOrStarts: true },
  { method: 'DELETE', path: '/workflows/:id', permission: 'workflow.design', connections: 'workflow' },
  { method: 'POST', path: '/workflows/:id/duplicate', permission: 'workflow.design', connections: 'workflow', savesOrStarts: true },
  { method: 'POST', path: '/workflows/:id/extract-pipeline', permission: 'workflow.design', connections: 'workflow', savesOrStarts: true },
  { method: 'POST', path: '/preview/parse', permission: 'workflow.design' },
  { method: 'GET', path: '/environments', permission: 'workflow.design' },
  { method: 'POST', path: '/environments', permission: 'workflow.design' },
  { method: 'POST', path: '/environments/:id/activate', permission: 'workflow.design' },
  { method: 'DELETE', path: '/environments/:id', permission: 'workflow.design' },
  { method: 'GET', path: '/environments/:id/variables', permission: 'workflow.design' },
  { method: 'PUT', path: '/environments/:id/variables', permission: 'workflow.design' },
  { method: 'DELETE', path: '/variables/:id', permission: 'workflow.design' },
  { method: 'POST', path: '/variables/clone', permission: 'workflow.design' },
  { method: 'GET', path: '/credentials', permission: 'workflow.design', credentials: 'list' },

  { method: 'POST', path: '/credentials', permission: 'workflow.admin', credentials: 'create' },
  { method: 'DELETE', path: '/credentials/:id', permission: 'workflow.admin', credentials: 'delete' },

  { method: 'POST', path: '/workflows/:id/run', permission: 'workflow.run', startsRun: true, connections: 'workflow', savesOrStarts: true },
  // Steering a run that is already going. The Runs panel calls these.
  { method: 'POST', path: '/runs/:id/cancel', permission: 'workflow.run', connections: 'run' },
  { method: 'POST', path: '/runs/:id/resume', permission: 'workflow.run', connections: 'run', savesOrStarts: true },
  { method: 'GET', path: '/runs/:id/inputs', permission: 'workflow.run', connections: 'run' },
  { method: 'POST', path: '/runs/:id/inputs', permission: 'workflow.run', connections: 'run', savesOrStarts: true },
];

/** A request that would start a run arrived while the engine is not `enabled`. */
export const ENGINE_NOT_ACCEPTING_MESSAGE =
  'The workflow engine is not accepting new runs. A workflow admin can enable it in the control panel.';

const CONNECTION_ID_KEYS = new Set([
  'connectionId',
  'sourceConnectionId',
  'targetConnectionId',
]);

/** The saved connections a workflow document reaches: each linked credential or connectionId it names. */
export function linkedConnectionsIn(document: unknown): string[] {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      const id = linkedConnectionId(value);
      if (id) found.add(id);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (CONNECTION_ID_KEYS.has(key) && typeof item === 'string' && item.trim()) {
          const trimmed = item.trim();
          found.add(linkedConnectionId(trimmed) ?? trimmed);
        } else {
          visit(item);
        }
      }
    }
  };
  visit(document);
  return [...found];
}

/**
 * The engine credentials a workflow document names: every id a step may
 * reveal (the engine's `credentialIdsFor` reads the same keys — a step's own
 * credential, `credentialId` anywhere in its config, and the connection
 * fields, which the SQL steps resolve as credential ids), plus webhook and
 * schedule credentials. Linked saved connections are left out: the
 * connection grants decide those.
 */
export function credentialIdsIn(document: unknown): string[] {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if ((key === 'credentialId' || CONNECTION_ID_KEYS.has(key)) && typeof item === 'string') {
          const id = item.trim();
          if (id && !linkedConnectionId(id)) found.add(id);
        } else {
          visit(item);
        }
      }
    }
  };
  visit(document);
  return [...found];
}

/** The SQL a workflow runs through one saved connection. */
export interface SqlUse {
  /** Statement text the steps send (templates included: `{{…}}` binds values, never SQL). */
  statements: string[];
  /** Kinds a step needs whatever its text: an insert sink changes data. */
  kinds: Array<'dml' | 'ddl'>;
  /** An insert sink that creates its table first where the dialect lets it (SQLite, PostgreSQL). */
  autoTable: boolean;
}

/** Sinks that insert into a table rather than run their own statement. */
const INSERT_SINKS = new Set(['sink.db.sql', 'sink.db.mapped-insert']);
/** Sinks with their own client, which create their tables and insert. */
const TABLE_SINKS = new Set(['sink.postgres', 'sink.mysql']);
/** Sources with their own client, which read a table and AND a raw `where` into the query. */
const TABLE_SOURCES = new Set(['source.db.postgres', 'source.db.mysql']);

/** A non-empty string config value, trimmed. */
function sqlText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function savedConnectionOf(credentialId: unknown, connectionId: unknown): string | undefined {
  if (typeof connectionId === 'string' && connectionId.trim()) {
    const trimmed = connectionId.trim();
    return linkedConnectionId(trimmed) ?? trimmed;
  }
  return typeof credentialId === 'string' ? linkedConnectionId(credentialId.trim()) : undefined;
}

/**
 * Per saved connection, the SQL a workflow document runs through it: each
 * SQL step's statements, what an insert sink implies, a SQL schedule's
 * script, and the raw SQL conditions a step's config adds to its query (an
 * upsert's `upsertCondition`, a table source's `where`), each read on its own
 * (`sqlConditionProbe`). Everything else in a config reaches SQL as a quoted
 * identifier, an allowlisted type or a bound value. A step reaches the connection its `config.connectionId` names, else
 * its credential — as the engine resolves it (`connectionFor`).
 *
 * Read with the connection's dialect and the editor's classifier
 * (WorkflowConnectionGrants.sqlNotAllowedFor), so whoever saves or starts the
 * workflow must be allowed to run that SQL themselves.
 */
export function sqlUseIn(document: unknown): Map<string, SqlUse> {
  const uses = new Map<string, SqlUse>();
  const useOf = (connectionId: string): SqlUse => {
    let use = uses.get(connectionId);
    if (!use) uses.set(connectionId, (use = { statements: [], kinds: [], autoTable: false }));
    return use;
  };
  // An import wraps the workflow in a package, so look for workflow-shaped
  // objects anywhere in the body, as linkedConnectionsIn does for ids.
  const documents: Array<{ pipelines?: unknown; triggers?: unknown }> = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.pipelines) || Array.isArray(record.triggers)) documents.push(record);
    for (const [key, item] of Object.entries(record)) {
      if (key !== 'pipelines' && key !== 'triggers') visit(item);
    }
  };
  visit(document);
  for (const doc of documents) scanWorkflow(doc, useOf);
  return uses;
}

function scanWorkflow(
  doc: { pipelines?: unknown; triggers?: unknown },
  useOf: (connectionId: string) => SqlUse,
): void {
  const pipelines = Array.isArray(doc.pipelines) ? doc.pipelines : [];
  for (const pipeline of pipelines) {
    const pipes = (pipeline as { pipes?: unknown })?.pipes;
    if (!Array.isArray(pipes)) continue;
    for (const raw of pipes) {
      if (!raw || typeof raw !== 'object') continue;
      const pipe = raw as { type?: unknown; credentialId?: unknown; config?: unknown };
      const type = typeof pipe.type === 'string' ? pipe.type : '';
      const config = (pipe.config && typeof pipe.config === 'object' ? pipe.config : {}) as Record<string, unknown>;
      const connectionId = savedConnectionOf(pipe.credentialId, config.connectionId);
      if (!connectionId) continue;
      const sql = typeof config.sql === 'string' && config.sql.trim() ? config.sql : undefined;
      const mode = typeof config.mode === 'string' ? config.mode : 'insert';
      if (INSERT_SINKS.has(type) && mode !== 'statement') {
        const use = useOf(connectionId);
        if (!use.kinds.includes('dml')) use.kinds.push('dml');
        use.autoTable = true;
        // Raw SQL the upsert carries: read on its own, as the engine does.
        const condition = sqlText(config.upsertCondition);
        if (condition) use.statements.push(sqlConditionProbe(condition));
      } else if (TABLE_SOURCES.has(type)) {
        const where = sqlText(config.where);
        useOf(connectionId).statements.push(where ? sqlConditionProbe(where) : 'SELECT 1');
      } else if (TABLE_SINKS.has(type)) {
        const use = useOf(connectionId);
        for (const kind of ['dml', 'ddl'] as const) if (!use.kinds.includes(kind)) use.kinds.push(kind);
      } else if (sql) {
        useOf(connectionId).statements.push(sql);
      }
    }
  }
  const triggers = Array.isArray(doc.triggers) ? doc.triggers : [];
  for (const raw of triggers) {
    const trigger = (raw ?? {}) as { kind?: unknown; executionType?: unknown; sql?: unknown };
    if (trigger.kind !== 'cron' || trigger.executionType !== 'sql') continue;
    const sql = (trigger.sql ?? {}) as { credentialId?: unknown; script?: unknown };
    const connectionId = savedConnectionOf(sql.credentialId, undefined);
    if (connectionId && typeof sql.script === 'string' && sql.script.trim()) {
      useOf(connectionId).statements.push(sql.script);
    }
  }
}
