/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host bridge contract for FoxSchema-native workflow pipes (schema compare,
 * Lokee snapshot capture and the AI assistant). Injected by the FoxSchema server (directly in-process
 * or over reverse IPC in sandboxed mode); absent in standalone engine runs.
 */

export interface FoxSchemaCompareInput {
  sourceConnectionId: string;
  targetConnectionId: string;
  sourceSchema?: string;
  targetSchema?: string;
  includeStatements?: boolean;
  signal?: AbortSignal;
}

export interface FoxSchemaCompareChange {
  kind: 'added' | 'modified' | 'removed';
  objectType: string;
  objectName: string;
  destructive: boolean;
  statement?: string;
}

export interface FoxSchemaCompareResult {
  hasDrift: boolean;
  totalChanges: number;
  addedCount: number;
  modifiedCount: number;
  removedCount: number;
  destructiveCount: number;
  summary: string;
  changes: FoxSchemaCompareChange[];
  statements?: string[];
  warnings?: string[];
}

export interface FoxSchemaSnapshotInput {
  connectionId: string;
  schema?: string;
  label?: string;
  note?: string;
  signal?: AbortSignal;
}

export interface FoxSchemaSnapshotResult {
  snapshotId: string;
  databaseId?: string;
  versionNumber?: number;
  label?: string;
  connectionId: string;
  capturedAt: string;
  changed?: boolean;
  objectCount?: number;
  changeCount?: number;
}

export interface FoxSchemaAskAiInput {
  connectionId: string;
  instruction: string;
  records: Record<string, unknown>[];
  /** How many records there were, of which `records` are the first. */
  total: number;
  /** Specific model id; when omitted (or a legacy mode name), FoxSchema uses the workspace default model. */
  model?: string;
  /** @deprecated Legacy field accepted from older saved workflows; falls back to the workspace default model. */
  mode?: string;
  signal?: AbortSignal;
}

export interface FoxSchemaAskAiResult {
  answer: string;
  model: string;
  recordsSent: number;
  recordsTotal: number;
}

export interface FoxSchemaBridge {
  compareSchemas(input: FoxSchemaCompareInput): Promise<FoxSchemaCompareResult>;
  captureSnapshot(input: FoxSchemaSnapshotInput): Promise<FoxSchemaSnapshotResult>;
  askAi(input: FoxSchemaAskAiInput): Promise<FoxSchemaAskAiResult>;
}
