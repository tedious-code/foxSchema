/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow engine — moved from FoxAgent (packages/pipes/utility/src/index.ts).
 */
export {
  VerifyPipe,
  verifyRecord,
  type VerifyConfig,
  type VerifyRule,
  type Verdict,
} from './verify.js';
export { resolveWorkflowFile, workflowFilesRoot, FILES_DIR_ENV } from './file-root.js';
export { openWorkflowFile, type WorkflowFile } from './workflow-files.js';
export { FileSinkPipe, escapeField, toRow, type FileSinkConfig } from './file-sink.js';
export {
  JsonSinkPipe,
  jsonSinkConfigSchema,
  projectJsonRecord,
  DEFAULT_JSON_SINK_MAX_BYTES,
  MAX_JSON_SINK_MAX_BYTES,
  type JsonSinkConfig,
} from './json-sink.js';
export {
  SortPipe,
  sortConfigSchema,
  sortKeySchema,
  sortRecords,
  DEFAULT_SORT_MAX_RECORDS,
  MAX_SORT_MAX_RECORDS,
  MAX_SORT_KEYS,
  MAX_SORT_LIMIT,
  type SortConfig,
  type SortKey,
} from './sort.js';
export {
  CsvSourcePipe,
  csvConfigFields,
  parseCsvRecords,
  deriveHeaders,
} from './csv.js';
export {
  TextSourcePipe,
  readLines,
  textConfigFields,
  textFormatRefine,
} from './text.js';
export { JsonSourcePipe } from './json.js';
export {
  fieldSplitter,
  fieldName,
  lineToRecords,
  parseLine,
  parseTextRecords,
  parseTextRows,
  sliceFixedLine,
  isHeaderRecord,
  configuredNames,
  columnRules,
  applyColumnRules,
  resolveColumnChecks,
  compileColumnRules,
  describeFailures,
  invalidRecords,
  COLUMN_TYPES,
  COLUMN_CHECK_KINDS,
  columnCheckSchema,
  columnChecksSchema,
  columnRuleFieldsSchema,
  type DelimitedLineOptions,
  type TextParseOptions,
  type FixedWidthColumn,
  type ColumnRule,
  type ColumnCheck,
  type CompiledColumnCheck,
  type ColumnCheckKind,
  type ColumnType,
  type ColumnFailure,
  type HeaderMode,
  type InvalidRecord,
} from './delimited.js';
export {
  MapPipe,
  ConditionPipe,
  DedupePipe,
  AggregatePipe,
  RedactPipe,
  type AggregateMetric,
} from './transforms.js';
export { ScriptTransformPipe } from './script.js';

import { PipeRegistry } from '../../registry/index.js';
import { CsvSourcePipe } from './csv.js';
import { VerifyPipe } from './verify.js';
import { FileSinkPipe } from './file-sink.js';
import { JsonSinkPipe } from './json-sink.js';
import { SortPipe } from './sort.js';
import { TextSourcePipe } from './text.js';
import { JsonSourcePipe } from './json.js';
import {
  MapPipe,
  ConditionPipe,
  DedupePipe,
  AggregatePipe,
  RedactPipe,
} from './transforms.js';
import { ScriptTransformPipe } from './script.js';
import {
  HttpResponsePipe,
  HttpSinkPipe,
  HttpSourcePipe,
  MultiHttpSourcePipe,
  HttpTransformPipe,
} from '../http/index.js';
import {
  DbPollSourcePipe,
  MappedDbSinkPipe,
  MysqlSinkPipe,
  MysqlSourcePipe,
  PostgresSinkPipe,
  PostgresSourcePipe,
  SqlLookupTransformPipe,
  SqlSinkPipe,
  SqlSourcePipe,
} from '../db/index.js';
import {
  FoxSchemaAskAiPipe,
  FoxSchemaCompareSourcePipe,
  FoxSchemaSnapshotSinkPipe,
} from '../foxschema/index.js';
import { ChatNotifySinkPipe, EmailSinkPipe, SmsSinkPipe } from '../notify/index.js';
import {
  CronTriggerSourcePipe,
  ManualTriggerSourcePipe,
  ParentTriggerSourcePipe,
  TriggerPayloadSourcePipe,
  WebhookTriggerSourcePipe,
} from '../trigger/index.js';
import {
  LoopPipe,
  SwitchPipe,
  MergePipe,
  SplitPipe,
  SubWorkflowPipe,
  HumanGatePipe,
} from '../control/index.js';

export function createDefaultPipeRegistry(): PipeRegistry {
  return new PipeRegistry([
    new CsvSourcePipe(),
    new VerifyPipe(),
    new FileSinkPipe(),
    new JsonSinkPipe(),
    new TextSourcePipe(),
    new JsonSourcePipe(),
    new SqlSourcePipe(),
    new DbPollSourcePipe(),
    new PostgresSourcePipe(),
    new MysqlSourcePipe(),
    new FoxSchemaCompareSourcePipe(),
    new HttpSourcePipe(),
    new MultiHttpSourcePipe(),
    new HttpTransformPipe(),
    new SqlLookupTransformPipe(),
    new TriggerPayloadSourcePipe(),
    new ManualTriggerSourcePipe(),
    new CronTriggerSourcePipe(),
    new WebhookTriggerSourcePipe(),
    new ParentTriggerSourcePipe(),
    new MapPipe(),
    new ConditionPipe(),
    new DedupePipe(),
    new AggregatePipe(),
    new RedactPipe(),
    new SortPipe(),
    new ScriptTransformPipe(),
    new MergePipe(),
    new SplitPipe(),
    new LoopPipe(),
    new SwitchPipe(),
    new SqlSinkPipe(),
    new MappedDbSinkPipe(),
    new PostgresSinkPipe(),
    new MysqlSinkPipe(),
    new FoxSchemaSnapshotSinkPipe(),
    new FoxSchemaAskAiPipe(),
    new HttpSinkPipe(),
    new EmailSinkPipe(),
    new SmsSinkPipe(),
    new ChatNotifySinkPipe(),
    new HttpResponsePipe(),
    new SubWorkflowPipe(),
    new HumanGatePipe(),
  ]);
}

