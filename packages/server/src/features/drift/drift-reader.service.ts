/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reading the two sides of a monitor and comparing them.
 *
 * It runs with no one signed in: the scope is the monitor's own workspace, and
 * it never carries `inlineConnections`, so only saved connections resolve.
 */
import { existsSync } from 'node:fs';
import { resolveAuthMethod } from '@foxschema/db';
import { namedSchema, schemaCompareBlocker } from '@foxschema/features';
import type { DriftBaseline } from '@foxschema/shared';
import { publicThrownMessage, ServiceError } from '../../platform/contracts/actor';
import { embeddedFilePath, type ConnectionResolver, type ResolvedConnection } from '../../platform/connections/resolve';
import { redactCredentials } from '../../platform/http/redact';
import type { WorkspaceScope } from '../../platform/http/scope';
import { comparableWithVersion, LOKEE_FULL_SCOPE, type CaptureLiveSchema, type LokeeWeaveStore } from '../history';
import { DriftReadError, findDrift, type DriftFindings, type SchemaSide } from './drift-changes';

const EMBEDDED = new Set(['sqlite', 'duckdb']);

export interface Watched {
  connectionId: string;
  schema?: string;
}

export interface Comparison extends DriftFindings {
  liveDialect: string;
  baselineDialect: string;
}

export interface CapturedVersion {
  databaseId: string;
  versionId: string;
  label: string;
}

/** An error as a person may read it, on screen and in an email. */
export function checkErrorMessage(error: unknown): string {
  return redactCredentials(publicThrownMessage(error, 'The check failed.')).slice(0, 2000);
}

export class DriftReader {
  constructor(
    private readonly deps: {
      resolver: ConnectionResolver;
      lokee: Pick<LokeeWeaveStore, 'tablesAtVersion'>;
      capture: CaptureLiveSchema;
    }
  ) {}

  private resolve(scope: WorkspaceScope, watched: Watched): Promise<ResolvedConnection> {
    return this.deps.resolver.resolveRef(scope, {
      connectionId: watched.connectionId,
      ...(watched.schema ? { schema: watched.schema } : {}),
    });
  }

  private async read(resolved: ResolvedConnection): Promise<SchemaSide> {
    const { dialect, option, schema } = resolved;
    if (EMBEDDED.has(dialect)) {
      // Fox keeps the file open, and an open file that was deleted still reads
      // as it was: it would look unchanged for as long as the server runs.
      const file = embeddedFilePath(option.database || option.connectionString || '');
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the saved connection's own file, already past the guard in resolveRef
      if (file && !/^md:/i.test(option.database ?? '') && !existsSync(file)) {
        throw new DriftReadError('The database file no longer exists.');
      }
    }
    try {
      const { tables } = await this.deps.resolver.loadScopedTables(dialect, option, schema, LOKEE_FULL_SCOPE);
      return { tables, dialect, schema };
    } catch (error: unknown) {
      const needsPassword = !EMBEDDED.has(dialect) && resolveAuthMethod(dialect, option.authMethod, option.username) !== 'none';
      if (needsPassword && !option.password) {
        throw new DriftReadError(
          `${checkErrorMessage(error)} This connection has no saved password, and a scheduled check has no one to ask. Save the password to use it here.`
        );
      }
      throw error;
    }
  }

  private async version(scope: WorkspaceScope, ref: { databaseId: string; versionId: string }) {
    const stored = await this.deps.lokee.tablesAtVersion(scope, ref.databaseId, ref.versionId);
    if (!stored) throw new ServiceError('not_found', 'The baseline snapshot no longer exists. Choose another baseline.');
    return stored;
  }

  private assertComparable(live: string, baseline: string): void {
    const blocked = schemaCompareBlocker(live, baseline);
    if (blocked) throw new ServiceError('invalid_input', blocked);
  }

  /** Compare the live schema with its baseline. Throws when either cannot be read. */
  async compare(scope: WorkspaceScope, watched: Watched, baseline: DriftBaseline): Promise<Comparison> {
    const target = await this.resolve(scope, watched);
    if (baseline.kind === 'snapshot') {
      const stored = await this.version(scope, baseline);
      this.assertComparable(target.dialect, stored.dialect);
      const live = await this.read(target);
      return this.diff({ ...live, tables: comparableWithVersion(live.tables) }, stored);
    }
    const other = await this.resolve(scope, baseline);
    this.assertComparable(target.dialect, other.dialect);
    const [live, reference] = await Promise.all([this.read(target), this.read(other)]);
    return this.diff(live, reference);
  }

  /** Compare a stored version of the watched schema with a stored baseline. */
  async compareVersions(scope: WorkspaceScope, live: CapturedVersion, baseline: { databaseId: string; versionId: string }): Promise<Comparison> {
    return this.diff(await this.version(scope, live), await this.version(scope, baseline));
  }

  private async diff(live: SchemaSide, baseline: SchemaSide): Promise<Comparison> {
    return { ...(await findDrift(live, baseline)), liveDialect: live.dialect, baselineDialect: baseline.dialect };
  }

  /** Snapshot the watched schema as it is now. */
  async captureNow(scope: WorkspaceScope, watched: Watched): Promise<CapturedVersion> {
    const resolved = await this.resolve(scope, watched);
    const captured = await this.deps.capture(scope, resolved, 'manual');
    const stored = await this.version(scope, captured);
    if (stored.tables.length === 0) {
      throw new ServiceError(
        'invalid_input',
        `Fox found no objects${resolved.schema ? ` in schema ${resolved.schema}` : ''}, so there is nothing to use as a baseline. Check the connection and schema.`
      );
    }
    return { databaseId: captured.databaseId, versionId: captured.versionId, label: stored.label };
  }

  /** Check that a baseline can be used with this connection, and name it. */
  async describeBaseline(scope: WorkspaceScope, watched: Watched, baseline: DriftBaseline): Promise<string> {
    const target = await this.resolve(scope, watched);
    if (baseline.kind === 'snapshot') {
      const stored = await this.version(scope, baseline);
      this.assertComparable(target.dialect, stored.dialect);
      if (stored.tables.length === 0) throw new ServiceError('invalid_input', 'That snapshot has no objects, so it cannot be a baseline.');
      return stored.label;
    }
    const other = await this.resolve(scope, baseline);
    this.assertComparable(target.dialect, other.dialect);
    // It would always match, and look like a working monitor.
    const sameSchema = namedSchema(other.dialect, other.schema) === namedSchema(target.dialect, target.schema);
    if (baseline.connectionId === watched.connectionId && sameSchema) {
      throw new ServiceError('invalid_input', 'The baseline is the same connection and schema as the one being watched. Choose another.');
    }
    return other.schema;
  }
}
