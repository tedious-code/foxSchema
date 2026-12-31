/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * In-memory ephemeral session connections for Ask AI.
 *
 * Stored strictly in process memory, scoped to (userId, workspaceId),
 * auto-expiring after 2 hours, never persisted to disk, and never returned
 * with passwords or connection strings.
 */
import { randomUUID } from 'node:crypto';
import {
  assertSafeEmbeddedDatabasePath,
  buildConnectionString,
  getProviderSettings,
  isFileDialect,
  type ConnectionOptions,
} from '@foxschema/db';
import type { AssistantSessionConnectionInput, AssistantSessionConnectionSummary } from '@foxschema/shared';
import { hasSqlDialect } from '@foxschema/sql';
import { assertSafeUserDatabasePath } from '../../platform/connections/resolve';
import { ServiceError } from '../../platform/contracts/actor';
import type { WorkspaceScope } from '../../platform/http/scope';
import { hideSecrets } from './assistant-safety';

export const SESSION_CONNECTION_PREFIX = 'session:';
export const SESSION_CONNECTION_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_SESSION_CONNECTIONS_PER_USER = 5;

export function isSessionConnectionId(id: string): boolean {
  return id.startsWith(SESSION_CONNECTION_PREFIX);
}

export interface ResolvedSessionConnection {
  id: string;
  name: string;
  dialect: string;
  option: ConnectionOptions;
  schema: string;
}

interface SessionConnectionEntry {
  id: string;
  userId: string;
  workspaceId: string;
  name: string;
  dialect: string;
  schema?: string;
  option: ConnectionOptions;
  createdAt: number;
  expiresAt: number;
}

export interface SessionConnectionStoreDeps {
  testConnection: (dialect: string, option: ConnectionOptions) => Promise<{ success: boolean; version?: string }>;
  ttlMs?: number;
  maxPerUser?: number;
}

const invalid = (message: string): ServiceError => new ServiceError('invalid_input', message);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, label: string, maxLen: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw invalid(`${label} must be text.`);
  if (value.length > maxLen) throw invalid(`${label} is too long.`);
  return value;
}

function parseSslOption(raw: unknown): ConnectionOptions['ssl'] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'boolean') return { enabled: raw };
  if (!isPlainObject(raw)) throw invalid('SSL settings must be an object.');
  const enabled = raw.enabled === true;
  const rejectUnauthorized = typeof raw.rejectUnauthorized === 'boolean' ? raw.rejectUnauthorized : undefined;
  const ca = optionalString(raw.ca, 'CA certificate', 100_000);
  const cert = optionalString(raw.cert, 'Client certificate', 100_000);
  const key = optionalString(raw.key, 'Client key', 100_000);
  return {
    enabled,
    ...(rejectUnauthorized !== undefined ? { rejectUnauthorized } : {}),
    ...(ca ? { ca } : {}),
    ...(cert ? { cert } : {}),
    ...(key ? { key } : {}),
  };
}

export function parseSessionConnectionInput(body: unknown): AssistantSessionConnectionInput {
  if (!isPlainObject(body)) throw invalid('Provide connection details.');
  const rawDialect = typeof body.dialect === 'string' ? body.dialect.trim().toLowerCase() : '';
  if (!rawDialect) throw invalid('Choose a database dialect.');
  if (!hasSqlDialect(rawDialect)) throw invalid('The AI assistant works with SQL databases only.');

  if (!isPlainObject(body.option)) throw invalid('Provide connection options.');
  const rawOpt = body.option;

  const host = optionalString(rawOpt.host, 'Host', 512)?.trim();
  const database = optionalString(rawOpt.database, 'Database', 1024)?.trim();
  const username = optionalString(rawOpt.username, 'Username', 256);
  const password = optionalString(rawOpt.password, 'Password', 2048);
  const connectionString = optionalString(rawOpt.connectionString, 'Connection string', 4096)?.trim();
  const authMethod = optionalString(rawOpt.authMethod, 'Auth method', 64)?.trim();
  const domain = optionalString(rawOpt.domain, 'Domain', 256)?.trim();
  const authSource = optionalString(rawOpt.authSource, 'Auth source', 256)?.trim();
  const ssl = parseSslOption(rawOpt.ssl);

  let port: number | undefined;
  if (rawOpt.port !== undefined && rawOpt.port !== null && rawOpt.port !== '') {
    const parsed = typeof rawOpt.port === 'number' ? rawOpt.port : Number(rawOpt.port);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw invalid('Port must be a whole number between 1 and 65535.');
    }
    port = parsed;
  }

  if (isFileDialect(rawDialect)) {
    if (!database && !connectionString) {
      throw invalid('Provide a database file path.');
    }
  } else if (!connectionString && !host) {
    throw invalid('Provide a host or connection string.');
  }

  const schema = optionalString(body.schema, 'Schema', 256)?.trim();
  const name = optionalString(body.name, 'Name', 100)?.trim();

  const option: Record<string, unknown> = {
    ...(host ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(database ? { database } : {}),
    ...(username !== undefined ? { username } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(connectionString ? { connectionString } : {}),
    ...(authMethod ? { authMethod } : {}),
    ...(domain ? { domain } : {}),
    ...(authSource ? { authSource } : {}),
    ...(ssl ? { ssl } : {}),
  };

  return {
    ...(name ? { name } : {}),
    dialect: rawDialect,
    ...(schema ? { schema } : {}),
    option,
  };
}

function assertEmbeddedTargetsSafe(dialect: string, option: ConnectionOptions): void {
  const d = dialect.trim().toLowerCase();
  if (d === 'sqlite' || d === 'duckdb') {
    const rec = option as Record<string, unknown>;
    for (const raw of [rec.database, rec.connectionString, rec.filename, rec.file]) {
      if (typeof raw === 'string' && raw.trim().length > 0) {
        try {
          assertSafeEmbeddedDatabasePath(raw);
        } catch (err: unknown) {
          throw new ServiceError(
            'forbidden',
            err instanceof Error ? err.message : 'Cannot open Fox Schema internal metadata database as a user connection.'
          );
        }
      }
    }
  }
  assertSafeUserDatabasePath(dialect, option);
}

function defaultDisplayName(dialect: string, option: ConnectionOptions): string {
  const engine = getProviderSettings(dialect);
  const label = option.database?.trim() || option.host?.trim() || 'session';
  return `${engine.label} (${label})`.slice(0, 100);
}

function toSummary(entry: SessionConnectionEntry): AssistantSessionConnectionSummary {
  return {
    id: entry.id,
    name: entry.name,
    dialect: entry.dialect,
    ...(entry.schema ? { schema: entry.schema } : {}),
  };
}

export class SessionConnectionStore {
  private readonly entries = new Map<string, SessionConnectionEntry>();
  private readonly ttlMs: number;
  private readonly maxPerUser: number;

  constructor(private readonly deps: SessionConnectionStoreDeps) {
    this.ttlMs = deps.ttlMs ?? SESSION_CONNECTION_TTL_MS;
    this.maxPerUser = deps.maxPerUser ?? MAX_SESSION_CONNECTIONS_PER_USER;
  }

  private prune(now = Date.now()): void {
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(id);
      }
    }
  }

  async create(scope: WorkspaceScope, rawInput: AssistantSessionConnectionInput): Promise<AssistantSessionConnectionSummary> {
    const input = parseSessionConnectionInput(rawInput);
    const engine = getProviderSettings(input.dialect);
    const option: ConnectionOptions = { ...(input.option as ConnectionOptions) };

    assertEmbeddedTargetsSafe(input.dialect, option);

    if (!option.connectionString) {
      option.connectionString = buildConnectionString(input.dialect, option);
    }

    const schema = input.schema?.trim() || engine.defaultSchema || '';
    if (engine.schemaRequired && !schema) {
      throw invalid(`Choose a schema for this ${engine.label} connection first.`);
    }

    try {
      const result = await this.deps.testConnection(input.dialect, option);
      if (!result?.success) {
        throw invalid('Could not connect to this database. Check the host, port, and credentials.');
      }
    } catch (error: unknown) {
      if (error instanceof ServiceError) throw error;
      const rawMessage = error instanceof Error ? error.message : 'Could not connect to this database.';
      const safeMessage = hideSecrets(rawMessage).slice(0, 400);
      throw invalid(`Could not connect: ${safeMessage}`);
    }

    const now = Date.now();
    this.prune(now);

    // Enforce per-user cap by evicting the oldest active session for this user.
    const userEntries = [...this.entries.values()]
      .filter((e) => e.userId === scope.userId)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (userEntries.length >= this.maxPerUser) {
      const oldest = userEntries.shift();
      if (oldest) this.entries.delete(oldest.id);
    }

    const entry: SessionConnectionEntry = {
      id: `${SESSION_CONNECTION_PREFIX}${randomUUID()}`,
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      name: input.name || defaultDisplayName(input.dialect, option),
      dialect: input.dialect,
      ...(schema ? { schema } : {}),
      option,
      createdAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.entries.set(entry.id, entry);
    return toSummary(entry);
  }

  list(scope: WorkspaceScope): AssistantSessionConnectionSummary[] {
    this.prune();
    const result: AssistantSessionConnectionSummary[] = [];
    for (const entry of this.entries.values()) {
      if (entry.userId === scope.userId && entry.workspaceId === scope.workspaceId) {
        result.push(toSummary(entry));
      }
    }
    return result;
  }

  resolve(scope: WorkspaceScope, id: string): ResolvedSessionConnection | null {
    const now = Date.now();
    this.prune(now);
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (entry.userId !== scope.userId || entry.workspaceId !== scope.workspaceId) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(id);
      return null;
    }
    // Sliding TTL so an active chat does not expire mid-conversation.
    entry.expiresAt = now + this.ttlMs;
    return {
      id: entry.id,
      name: entry.name,
      dialect: entry.dialect,
      option: entry.option,
      schema: entry.schema ?? '',
    };
  }

  remove(scope: WorkspaceScope, id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (entry.userId !== scope.userId || entry.workspaceId !== scope.workspaceId) return false;
    return this.entries.delete(id);
  }
}
