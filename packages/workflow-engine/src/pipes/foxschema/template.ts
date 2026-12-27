/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the text settings of FoxSchema steps may refer to: variables, the
 * workflow and the run, never a secret.
 */
import type { PipeContext } from '../../registry/index.js';
import { splitTemplate } from '../../sdk/index.js';
import { templateScope } from '../pipe-context.js';

export function hasForbiddenSecretTemplate(template: string | undefined): boolean {
  if (!template) return false;
  const { paths } = splitTemplate(template);
  return paths.some((path) => {
    const lower = path.toLowerCase();
    return lower === 'secrets' || lower.startsWith('secrets.');
  });
}

export function workflowTemplateScope(context: PipeContext): Record<string, unknown> {
  const base = templateScope(context);
  return {
    ...base,
    run: { id: context.workflowRunId },
    workflow: {
      id: context.invocation?.workflowId ?? '',
      name:
        typeof context.variables?.workflowName === 'string'
          ? context.variables.workflowName
          : (context.invocation?.workflowId ?? ''),
    },
  };
}
