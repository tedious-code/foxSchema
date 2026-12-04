/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import * as z from 'zod';
import {
  conditionOperatorSchema,
  evaluateCondition,
  normalizeConditionOperator,
  safeGetPath,
} from '../../../common/index.js';
import type {
  PipeContext,
  RecordBatch,
  TransformPipe,
} from '../../../registry/index.js';
import { definePipeMetadata, type PipeMetadata } from '../../../sdk/index.js';

export const SWITCH_CASE_PORTS = ['case1', 'case2', 'case3', 'case4'] as const;
export type SwitchCasePort = (typeof SWITCH_CASE_PORTS)[number];

export const SWITCH_OUTPUT_PORTS = [...SWITCH_CASE_PORTS, 'default'] as const;
export type SwitchOutputPort = (typeof SWITCH_OUTPUT_PORTS)[number];

const switchCaseFieldsSchema = z.object({
  port: z.enum(SWITCH_CASE_PORTS),
  label: z.string().optional(),
  field: z.string().min(1),
  op: conditionOperatorSchema,
  value: z.unknown().optional(),
});

export const switchFieldsSchema = z.object({
  cases: z.array(switchCaseFieldsSchema).min(1).max(50),
  firstMatchOnly: z.boolean().default(true),
});

function normalizeSwitchCase(entry: unknown): unknown {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const { operator, ...rest } = entry as Record<string, unknown>;
  const rawOp = rest.op ?? operator;
  return {
    ...rest,
    ...(rawOp === undefined ? {} : { op: normalizeConditionOperator(rawOp) }),
  };
}

function normalizeSwitchConfig(config: unknown): unknown {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
  const obj = config as Record<string, unknown>;
  if (!Array.isArray(obj.cases)) return config;
  return {
    ...obj,
    cases: obj.cases.map(normalizeSwitchCase),
  };
}

export const switchConfigSchema = z.preprocess(
  normalizeSwitchConfig,
  switchFieldsSchema,
);

export type SwitchCase = z.infer<typeof switchCaseFieldsSchema>;
export type SwitchConfig = z.infer<typeof switchFieldsSchema>;

/**
 * Multi-branch switch router.
 *
 * Evaluates ordered predicate cases top-to-bottom for each record. When
 * `firstMatchOnly` is true (default), each record routes to the first matching
 * case port; when false, it routes to every matching case port (deduplicated
 * per port). Records that match no case route to `default`.
 */
export class SwitchPipe implements TransformPipe {
  readonly type = 'logic.switch';
  readonly role = 'transform' as const;

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Switch router',
      category: 'Logic',
      family: 'logic',
      tags: ['switch', 'router', 'branch', 'case', 'condition', 'flow'],
      version: '0.1.0',
      role: 'transform',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: SWITCH_OUTPUT_PORTS.map((name) => ({ name, type: 'records' })),
      configSchema: switchFieldsSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    switchConfigSchema.parse(config);
  }

  async transform(
    batch: RecordBatch,
    context: PipeContext,
  ): Promise<Map<string, RecordBatch>> {
    const config = switchConfigSchema.parse(context.pipe.config);
    const recordsByPort = new Map<SwitchOutputPort, Record<string, unknown>[]>();

    const push = (port: SwitchOutputPort, record: Record<string, unknown>): void => {
      let list = recordsByPort.get(port);
      if (!list) {
        list = [];
        recordsByPort.set(port, list);
      }
      list.push(record);
    };

    for (const record of batch.records) {
      const matchedPorts = new Set<SwitchCasePort>();
      for (const rule of config.cases) {
        const actual = safeGetPath(record, rule.field);
        if (evaluateCondition(actual, rule.op, rule.value)) {
          if (!matchedPorts.has(rule.port)) {
            matchedPorts.add(rule.port);
            push(rule.port, record);
          }
          if (config.firstMatchOnly) break;
        }
      }
      if (matchedPorts.size === 0) {
        push('default', record);
      }
    }

    return new Map(
      [...recordsByPort.entries()].map(([port, records]) => [
        port,
        {
          ...batch,
          id: `${batch.id}:${port}`,
          records,
        },
      ]),
    );
  }
}
