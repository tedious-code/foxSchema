/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host-side implementation of `FoxSchemaBridge` for FoxSchema-native workflow
 * pipes (`source.foxschema.compare`, `sink.foxschema.snapshot` and
 * `transform.foxschema.ai`).
 *
 * Every connection lookup goes through `WorkflowConnectionGrants.resolveForEngineWithScope`,
 * enforcing grant ownership and strict workspace isolation (cross-workspace
 * schema comparisons are refused).
 */
import { CompareModule, type ConnectionOptions, type DbObjectType } from '@foxschema/db';
import { schemaCompareBlocker } from '@foxschema/features';
import { linkedConnectionId } from '@foxschema/shared';
import { SqlGeneratorModule, type TableDiff } from '@foxschema/sql';
import type {
  FoxSchemaAskAiInput,
  FoxSchemaAskAiResult,
  FoxSchemaBridge,
  FoxSchemaCompareChange,
  FoxSchemaCompareInput,
  FoxSchemaCompareResult,
  FoxSchemaSnapshotInput,
  FoxSchemaSnapshotResult,
} from '@foxschema/workflow-engine';
import {
  assertSafeUserDatabasePath,
  type ConnectionResolver,
} from '../../platform/connections/resolve';
import type { FeatureContext } from '../../platform/feature-module';
import { redactCredentials } from '../../platform/http/redact';
import { assistantFor, type AssistantService } from '../assistant';
import { captureLiveSchemaFor, LokeeWeaveStore, type CaptureLiveSchema } from '../history';
import type { WorkflowConnectionGrants } from './workflow-connection-grants.service';

const DEFAULT_COMPARE_SCOPE: DbObjectType[] = [
  'TABLE',
  'MQT',
  'VIEW',
  'FUNCTION',
  'PROCEDURE',
  'TRIGGER',
  'SEQUENCE',
  'TYPE',
];

function isDestructiveDiff(table: TableDiff): boolean {
  if (table.status === 'REMOVED') return true;
  if (table.columnDiffs.some((col) => col.status === 'REMOVED')) return true;
  if (table.indexDiffs.some((idx) => idx.status === 'REMOVED')) return true;
  if (table.foreignKeyDiffs.some((fk) => fk.status === 'REMOVED')) return true;
  if (table.triggerDiffs?.some((trg) => trg.status === 'REMOVED')) return true;
  return false;
}

function diffKind(status: TableDiff['status']): 'added' | 'modified' | 'removed' | undefined {
  if (status === 'ADDED') return 'added';
  if (status === 'MODIFIED') return 'modified';
  if (status === 'REMOVED') return 'removed';
  return undefined;
}

function formatSummary(
  total: number,
  added: number,
  modified: number,
  removed: number,
  destructive: number,
): string {
  if (total === 0) return 'No schema drift detected';
  const base = `${total} schema ${total === 1 ? 'change' : 'changes'} detected (${added} added, ${modified} modified, ${removed} removed)`;
  return destructive > 0 ? `${base}; ${destructive} destructive` : base;
}

function createAbortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function sanitizeBridgeError(error: unknown): Error {
  if (error instanceof Error && error.name === 'AbortError') {
    return error;
  }
  const raw = error instanceof Error ? error.message : String(error);
  return new Error(redactCredentials(raw));
}

export interface FoxSchemaBridgeDeps {
  grants: Pick<WorkflowConnectionGrants, 'resolveForEngineWithScope'>;
  resolver: Pick<ConnectionResolver, 'loadScopedTables'>;
  captureLiveSchema: CaptureLiveSchema;
  lokee: Pick<LokeeWeaveStore, 'updateVersionMeta'>;
  assistant: Pick<AssistantService, 'askForWorkflow'>;
  compareModule?: CompareModule;
  sqlGenerator?: SqlGeneratorModule;
}

export function createFoxSchemaBridge(deps: FoxSchemaBridgeDeps): FoxSchemaBridge {
  const compareModule = deps.compareModule ?? new CompareModule();
  const sqlGenerator = deps.sqlGenerator ?? new SqlGeneratorModule();

  return {
    async compareSchemas(input: FoxSchemaCompareInput): Promise<FoxSchemaCompareResult> {
      if (input.signal?.aborted) {
        throw createAbortError('Schema compare aborted');
      }

      try {
        const [src, tgt] = await Promise.all([
          deps.grants.resolveForEngineWithScope(input.sourceConnectionId),
          deps.grants.resolveForEngineWithScope(input.targetConnectionId),
        ]);

        if (!src) {
          throw new Error(
            `Source connection "${input.sourceConnectionId}" is not granted to workflows or was not found`,
          );
        }
        if (!tgt) {
          throw new Error(
            `Target connection "${input.targetConnectionId}" is not granted to workflows or was not found`,
          );
        }
        if (src.scope.workspaceId !== tgt.scope.workspaceId) {
          throw new Error('Cannot compare connections from different workspaces');
        }

        const blocked = schemaCompareBlocker(src.dialect, tgt.dialect);
        if (blocked) {
          throw new Error(blocked);
        }

        assertSafeUserDatabasePath(src.dialect, src.option as ConnectionOptions);
        assertSafeUserDatabasePath(tgt.dialect, tgt.option as ConnectionOptions);

        const sourceSchema = input.sourceSchema ?? src.schema ?? '';
        const targetSchema = input.targetSchema ?? tgt.schema ?? '';

        const [srcLoad, tgtLoad] = await Promise.all([
          deps.resolver.loadScopedTables(
            src.dialect,
            src.option as ConnectionOptions,
            sourceSchema,
            DEFAULT_COMPARE_SCOPE,
          ),
          deps.resolver.loadScopedTables(
            tgt.dialect,
            tgt.option as ConnectionOptions,
            targetSchema,
            DEFAULT_COMPARE_SCOPE,
          ),
        ]);

        if (input.signal?.aborted) {
          throw createAbortError('Schema compare aborted');
        }

        const compared = await compareModule.compare(
          srcLoad.tables,
          tgtLoad.tables,
          { source: src.dialect, target: tgt.dialect },
          { source: sourceSchema, target: targetSchema },
        );

        const changedTables = compared.tables.filter((t) => t.status !== 'UNCHANGED');
        let statements: string[] | undefined;
        const statementByObject = new Map<string, string>();

        if (input.includeStatements && changedTables.length > 0) {
          const plan = sqlGenerator.generateMigrationPlan(
            changedTables,
            tgt.dialect,
            // Both dialects: the generator translates types across engines
            // and decides identifier case from them (a PostgreSQL `orders`
            // must not become Oracle's quoted "orders").
            { sourceSchema, targetSchema, sourceDialect: src.dialect, targetDialect: tgt.dialect },
            compared.tables,
          );
          statements = [];
          for (const step of plan) {
            if (step.statements.length === 0) continue;
            statements.push(...step.statements);
            const key = `${step.objectType}:${step.objectName.toUpperCase()}`;
            const prev = statementByObject.get(key);
            const joined = step.statements.join('\n');
            statementByObject.set(key, prev ? `${prev}\n${joined}` : joined);
          }
        }

        const changes: FoxSchemaCompareChange[] = [];
        let destructiveCount = 0;
        for (const table of changedTables) {
          const kind = diffKind(table.status);
          if (!kind) continue;
          const destructive = isDestructiveDiff(table);
          if (destructive) destructiveCount += 1;
          const nativeName = table.sourceTable?.name ?? table.targetTable?.name ?? table.tableName;
          const key = `${table.objectType}:${table.tableName.toUpperCase()}`;
          const statement =
            statementByObject.get(key) ??
            statementByObject.get(`${table.objectType}:${nativeName.toUpperCase()}`);
          changes.push({
            kind,
            objectType: table.objectType,
            objectName: nativeName,
            destructive,
            ...(input.includeStatements && statement !== undefined ? { statement } : {}),
          });
        }

        const addedCount = compared.summary.added;
        const modifiedCount = compared.summary.modified;
        const removedCount = compared.summary.removed;
        const totalChanges = addedCount + modifiedCount + removedCount;
        const warnings = [
          ...srcLoad.warnings.map((w) => `Source — ${w}`),
          ...tgtLoad.warnings.map((w) => `Target — ${w}`),
          ...(compared.warnings ?? []),
        ];

        return {
          hasDrift: totalChanges > 0,
          totalChanges,
          addedCount,
          modifiedCount,
          removedCount,
          destructiveCount,
          summary: formatSummary(
            totalChanges,
            addedCount,
            modifiedCount,
            removedCount,
            destructiveCount,
          ),
          changes,
          ...(input.includeStatements ? { statements: statements ?? [] } : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      } catch (error) {
        throw sanitizeBridgeError(error);
      }
    },

    async captureSnapshot(input: FoxSchemaSnapshotInput): Promise<FoxSchemaSnapshotResult> {
      if (input.signal?.aborted) {
        throw createAbortError('Snapshot capture aborted');
      }

      try {
        const resolved = await deps.grants.resolveForEngineWithScope(input.connectionId);
        if (!resolved) {
          throw new Error(
            `Connection "${input.connectionId}" is not granted to workflows or was not found`,
          );
        }

        assertSafeUserDatabasePath(resolved.dialect, resolved.option as ConnectionOptions);

        const schema = input.schema ?? resolved.schema ?? '';
        const captured = await deps.captureLiveSchema(
          resolved.scope,
          {
            dialect: resolved.dialect,
            option: resolved.option as ConnectionOptions,
            schema,
          },
          'scan',
        );

        if (input.signal?.aborted) {
          throw createAbortError('Snapshot capture aborted');
        }

        if (input.label !== undefined || input.note !== undefined) {
          await deps.lokee.updateVersionMeta(
            resolved.scope,
            captured.databaseId,
            captured.versionId,
            {
              ...(input.label !== undefined ? { name: input.label } : {}),
              ...(input.note !== undefined ? { description: input.note } : {}),
            },
          );
        }

        return {
          snapshotId: captured.versionId,
          databaseId: captured.databaseId,
          versionNumber: captured.versionNumber,
          ...(input.label ? { label: input.label } : {}),
          connectionId: input.connectionId,
          capturedAt: new Date().toISOString(),
          changed: captured.changed,
          objectCount: captured.objectCount,
          changeCount: captured.changeCount,
        };
      } catch (error) {
        throw sanitizeBridgeError(error);
      }
    },

    async askAi({ connectionId, ...question }: FoxSchemaAskAiInput): Promise<FoxSchemaAskAiResult> {
      try {
        const lent = await deps.grants.resolveForEngineWithScope(connectionId);
        // Someone demoted or deactivated since lending it lends no question either.
        if (!lent || !lent.sqlCategories.includes('read')) {
          throw new Error(`Connection "${connectionId}" is not granted to workflows or was not found`);
        }
        return await deps.assistant.askForWorkflow(lent.scope, {
          connectionId: linkedConnectionId(connectionId) ?? connectionId,
          ...question,
        });
      } catch (error) {
        throw sanitizeBridgeError(error);
      }
    },
  };
}

/** Build the production bridge from the server's `FeatureContext` and `WorkflowConnectionGrants`. */
export function createProductionFoxSchemaBridge(
  featureContext: FeatureContext,
  grants: WorkflowConnectionGrants,
): FoxSchemaBridge {
  const lokee = new LokeeWeaveStore();
  return createFoxSchemaBridge({
    grants,
    resolver: featureContext.resolver,
    captureLiveSchema: captureLiveSchemaFor(featureContext, lokee),
    lokee,
    assistant: assistantFor(featureContext).service,
  });
}
