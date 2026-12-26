/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * When a monitor checks next. A schedule is one of a few fixed steps with a
 * time zone, turned into cron here and nowhere else.
 */
import { nextCronOccurrence } from '@foxschema/workflow-engine/definitions';
import { driftFrequencyHasTime, type DriftSchedule } from '@foxschema/shared';

function cronOf(schedule: DriftSchedule): string {
  const [hour, minute] = (schedule.time ?? '00:00').split(':').map(Number);
  switch (schedule.every) {
    case '15min':
      return '*/15 * * * *';
    case 'hourly':
      return '0 * * * *';
    case '6hours':
      return '0 */6 * * *';
    case 'daily':
      return `${minute} ${hour} * * *`;
    case 'weekdays':
      return `${minute} ${hour} * * 1-5`;
    case 'weekly':
      return `${minute} ${hour} * * ${schedule.weekday ?? 1}`;
  }
}

/** The next check strictly after `after`, as an ISO timestamp. */
export function nextDriftRun(schedule: DriftSchedule, after: Date): string {
  return nextCronOccurrence(cronOf(schedule), schedule.timezone, after);
}

/** Why a schedule cannot be used, or null. */
export function scheduleProblem(schedule: DriftSchedule): string | null {
  if (driftFrequencyHasTime(schedule.every) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time ?? '')) {
    return 'Choose a time of day, as HH:MM.';
  }
  if (schedule.every === 'weekly' && !(Number.isInteger(schedule.weekday) && schedule.weekday! >= 0 && schedule.weekday! <= 6)) {
    return 'Choose a day of the week.';
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: schedule.timezone });
  } catch {
    return `Unknown time zone "${schedule.timezone}".`;
  }
  return null;
}
