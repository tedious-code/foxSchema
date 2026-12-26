/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Early-warning checks for the Health Scorecard: runs the engine's catalog
 * queries and hands back what each said. Read-only. A query that fails skips
 * its own check, with the reason; it never reads as a pass.
 */
import { ConnectionFactory, type ConnectionOptions } from '@foxschema/db';
import {
  EARLY_WARNING_CHECKS,
  EARLY_WARNING_ROW_LIMIT,
  planEarlyWarnings,
  readEarlyWarningRows,
  type EarlyWarningAnswer,
  type EarlyWarningCheckId,
  type EarlyWarningReport,
} from '@foxschema/features';
import { redactCredentials } from '../../platform/http/redact';

export async function probeEarlyWarnings(opts: {
  dialect: string;
  option: ConnectionOptions;
  schema?: string;
}): Promise<EarlyWarningReport> {
  const plan = planEarlyWarnings(opts.dialect, opts.schema);
  const report: Partial<Record<EarlyWarningCheckId, EarlyWarningAnswer<EarlyWarningCheckId>>> = {};
  // One at a time: the scorecard already runs other probes on the same pool.
  for (const id of EARLY_WARNING_CHECKS) {
    const query = plan[id];
    if ('reason' in query) {
      report[id] = { status: 'skipped', reason: query.reason };
      continue;
    }
    try {
      const raw = await ConnectionFactory.executeQuery<Record<string, unknown>>(
        opts.dialect,
        opts.option,
        query.sql,
        query.params,
      );
      report[id] = {
        status: 'ok',
        rows: readEarlyWarningRows(id, raw),
        truncated: raw.length >= EARLY_WARNING_ROW_LIMIT,
      };
    } catch (error: unknown) {
      const message = redactCredentials(error instanceof Error ? error.message : String(error));
      report[id] = { status: 'skipped', reason: `Could not be checked: ${message}` };
    }
  }
  return report as EarlyWarningReport;
}
