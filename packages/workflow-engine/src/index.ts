/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow engine: definitions, compiler, runtime, stores and the built-in pipes.
 */
export { Engine, type EngineOptions } from './engine.js';

export * from './common/index.js';
export * from './compiler/index.js';
export * from './registry/index.js';
export * from './runtime/index.js';
export * from './sdk/index.js';
export {
  CsvSourcePipe,
  TextSourcePipe,
  JsonSourcePipe,
  parseCsvRecords,
  parseTextRecords,
  parseTextRows,
  applyColumnRules,
  resolveColumnChecks,
  compileColumnRules,
  invalidRecords,
  COLUMN_TYPES,
  COLUMN_CHECK_KINDS,
  columnRuleFieldsSchema,
  csvConfigFields,
  textConfigFields,
  textFormatRefine,
  MapPipe,
  ConditionPipe,
  DedupePipe,
  AggregatePipe,
  RedactPipe,
  SortPipe,
  sortConfigSchema,
  sortKeySchema,
  sortRecords,
  type SortConfig,
  type SortKey,
  JsonSinkPipe,
  jsonSinkConfigSchema,
  projectJsonRecord,
  type JsonSinkConfig,
  type AggregateMetric,
  createDefaultPipeRegistry,
  resolveWorkflowFile,
  openWorkflowFile,
  type WorkflowFile,
  workflowFilesRoot,
  FILES_DIR_ENV,
} from './pipes/utility/index.js';
export {
  HttpSourcePipe,
  MultiHttpSourcePipe,
  HttpSinkPipe,
  HttpResponsePipe,
  shapeRunOutput,
} from './pipes/http/index.js';
export {
  TriggerPayloadSourcePipe,
  ManualTriggerSourcePipe,
  CronTriggerSourcePipe,
  WebhookTriggerSourcePipe,
  ParentTriggerSourcePipe,
} from './pipes/trigger/index.js';
export {
  NATIVE_ADDON_SQL_DIALECTS,
  DbPollSourcePipe,
  MappedDbSinkPipe,
  PostgresSinkPipe,
  PostgresSourcePipe,
  SharedHandleGate,
  SqlLookupTransformPipe,
  SqlSinkPipe,
  SqlSourcePipe,
  assertReadOnlyLookupSql,
  dbPollConfigSchema,
  parseLookupSqlTemplate,
  sqlLookupConfigSchema,
  applyColumnMapping,
  gateForHandle,
  gateForTarget,
  LENT_SQL_CATEGORIES_FIELD,
  sessionGateFor,
  sqlConditionProbe,
  columnMappingItemSchema,
  resolveUpsertKeys,
  setSqlRunnerDelegate,
  upsertSql,
  type ColumnMappingItem,
  type DbPollConfig,
  type GateSession,
  type LookupSqlToken,
  type ParsedLookupSql,
  type PostgresClient,
  type PostgresClientFactory,
  type SqlConnection,
  type SqlLookupConfig,
  type SqlRunner,
  type SqlSession,
} from './pipes/db/index.js';
export {
  FoxSchemaCompareSourcePipe,
  FoxSchemaSnapshotSinkPipe,
  foxSchemaCompareConfigSchema,
  foxSchemaSnapshotConfigSchema,
  type FoxSchemaCompareConfig,
  type FoxSchemaSnapshotConfig,
} from './pipes/foxschema/index.js';
export {
  mergeBatches,
  splitBatch,
  goto,
  runLoop,
  MergePipe,
  SplitPipe,
  LoopPipe,
  SwitchPipe,
  switchConfigSchema,
  switchFieldsSchema,
  SWITCH_CASE_PORTS,
  SWITCH_OUTPUT_PORTS,
  type SwitchCase,
  type SwitchCasePort,
  type SwitchConfig,
  type SwitchOutputPort,
  SubWorkflowPipe,
  HumanGatePipe,
} from './pipes/control/index.js';
export * from './storage/index.js';
export {
  ChatNotifySinkPipe,
  EmailSinkPipe,
  SmsSinkPipe,
  buildChatPayload,
  chatNotifyConfigSchema,
  scrubWebhookUrl,
  type ChatNotifyConfig,
  type ChatPayloadInput,
  type ChatProvider,
  type ChatSeverity,
} from './pipes/notify/index.js';
