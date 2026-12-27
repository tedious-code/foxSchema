/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the AIs used, summed by day, person and model, with the cost by the
 * prices an admin typed in.
 */
import { costOf, type Price } from '@foxschema/ai';
import type { AssistantUsage, AssistantUsageLine } from '@foxschema/shared';
import type { Spending } from './assistant-activity.store';

/** `prices` by the model's name on record, such as `small (Local AI)`. */
export function summarise(days: number, rows: readonly Spending[], prices: ReadonlyMap<string, Price>): AssistantUsage {
  const sum = (key: (row: Spending) => string): AssistantUsageLine[] => {
    const lines = new Map<string, AssistantUsageLine>();
    for (const row of rows) {
      const name = key(row);
      const line = lines.get(name) ?? { name, messages: 0, input: 0, cached: 0, output: 0, cost: null };
      lines.set(name, line);
      line.messages += row.messages;
      line.input += row.input;
      line.cached += row.cached;
      line.output += row.output;
      const price = prices.get(row.model);
      if (price) line.cost = (line.cost ?? 0) + costOf(row, price);
    }
    return [...lines.values()];
  };
  const most = (a: AssistantUsageLine, b: AssistantUsageLine) => b.input + b.output - (a.input + a.output);
  return {
    days,
    total: sum(() => 'Total')[0] ?? null,
    byDay: sum((r) => r.day).sort((a, b) => b.name.localeCompare(a.name)),
    byPerson: sum((r) => r.person ?? 'Removed account').sort(most),
    byModel: sum((r) => r.model).sort(most),
    unpriced: [...new Set(rows.map((r) => r.model))].filter((m) => !prices.has(m)).sort(),
  };
}
