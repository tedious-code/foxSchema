/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Explain fills `${{name}}` as a Run does. It used to send the text as typed,
 * so any query with a variable failed with a syntax error.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqlVariable } from '@/shared/lib/sql-variables';

const resolveAppSecrets = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/appSecretsApi', () => ({ resolveAppSecrets }));

import { fillVariablesForExplain } from './explainVariables';

const min = { id: 'v', name: 'min', kind: 'scalar', value: '5', updatedAt: 0 } as unknown as SqlVariable;
const args = { connectionId: 'c1', variables: [min], canReadSecrets: true };

describe('fillVariablesForExplain', () => {
  beforeEach(() => {
    resolveAppSecrets.mockReset();
    resolveAppSecrets.mockResolvedValue({ secrets: { region: 'eu' }, errors: {} });
  });

  it('fills an editor variable without asking for secrets', async () => {
    const filled = await fillVariablesForExplain({ ...args, statement: 'SELECT * FROM t WHERE a > ${{min}}' });
    expect(filled).toHaveProperty('sql');
    expect((filled as { sql: string }).sql).not.toContain('${{');
    expect(resolveAppSecrets).not.toHaveBeenCalled();
  });

  it('looks in App Secrets for a missing name, only for a role that may read them', async () => {
    const statement = 'SELECT * FROM t WHERE r = ${{region}}';
    expect((await fillVariablesForExplain({ ...args, statement })) as { sql: string }).toEqual({
      sql: expect.stringContaining('eu'),
    });
    resolveAppSecrets.mockClear();
    expect(await fillVariablesForExplain({ ...args, statement, canReadSecrets: false })).toHaveProperty('error');
    expect(resolveAppSecrets).not.toHaveBeenCalled();
  });
});
