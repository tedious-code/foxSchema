/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * When a cron expression fires next. Shared by the engine's cron triggers and
 * the server's drift monitors, so both agree on time zones and clock changes.
 */
import { CronExpressionParser } from 'cron-parser';

/** The first occurrence strictly after `after`, as an ISO timestamp. */
export function nextCronOccurrence(cron: string, timezone: string, after: Date): string {
  return CronExpressionParser.parse(cron, { currentDate: after, tz: timezone })
    .next()
    .toDate()
    .toISOString();
}
