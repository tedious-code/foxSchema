/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The queries themselves are proven on real servers by
 * packages/server/src/features/access/early-warning-live.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { planEarlyWarnings, readEarlyWarningRows } from './early-warning.js';
import { EARLY_WARNING_MAP } from './early-warning.registry.js';
import { EARLY_WARNING_CHECKS } from './early-warning.types.js';

describe('planEarlyWarnings', () => {
  it.each(Object.keys(EARLY_WARNING_MAP))('%s answers every check with one read or a reason', (dialect) => {
    for (const schema of ['app', '']) {
      const plan = planEarlyWarnings(dialect, schema);
      for (const id of EARLY_WARNING_CHECKS) {
        const probe = plan[id];
        if ('reason' in probe) {
          expect(probe.reason.length).toBeGreaterThan(10);
          continue;
        }
        expect(probe.sql).toMatch(/^(SELECT|WITH)\b/);
        expect(probe.sql).not.toContain(';');
        // The schema is a bound value, never text in the statement.
        expect(probe.sql).not.toMatch(/'app'/i);
        const expectedSchema = dialect === 'oracle' || dialect === 'db2' ? 'APP' : 'app';
        expect(probe.params.every((p) => p === expectedSchema)).toBe(true);
        if (!schema) expect(probe.params).toEqual([]);
        // Reserved in MySQL 8 and TiDB: as an alias it breaks the query there.
        if (['mysql', 'mariadb', 'tidb'].includes(dialect)) expect(probe.sql).not.toMatch(/\blast_value\b/i);
      }
    }
  });

  it('gives a reason for every check on an engine it does not know', () => {
    expect(Object.values(planEarlyWarnings('redis')).every((p) => 'reason' in p)).toBe(true);
  });

  it.each(['oracle', 'db2'])('normalizes unquoted schema names to uppercase for %s while preserving quoted schemas', (dialect) => {
    const unquoted = planEarlyWarnings(dialect, 'demo_b');
    for (const id of ['id-capacity', 'invalid-objects', 'missing-primary-key'] as const) {
      const probe = unquoted[id];
      expect('sql' in probe).toBe(true);
      if ('sql' in probe) expect(probe.params).toEqual(['DEMO_B']);
    }

    const quoted = planEarlyWarnings(dialect, '"demo_b"');
    for (const id of ['id-capacity', 'invalid-objects', 'missing-primary-key'] as const) {
      const probe = quoted[id];
      expect('sql' in probe).toBe(true);
      if ('sql' in probe) expect(probe.params).toEqual(['demo_b']);
    }
  });
});

describe('readEarlyWarningRows', () => {
  it('reads upper-case columns and 64-bit numbers sent as text', () => {
    const [row] = readEarlyWarningRows('id-capacity', [
      { SCHEMA_NAME: 'APP ', TABLE_NAME: 'T', COLUMN_NAME: 'ID', CURRENT_VALUE: '9007199254740993', MAX_VALUE: 9223372036854775807n },
    ]);
    expect(row).toMatchObject({ schemaName: 'APP', tableName: 'T', sequenceName: null });
    expect(row!.currentValue! / row!.maxValue).toBeCloseTo(0.000977, 5);
  });

  it('keeps an unknown counter unknown instead of zero, and a missing backup missing', () => {
    expect(readEarlyWarningRows('id-capacity', [{ max_value: 10, current_value: null }])[0]!.currentValue).toBeNull();
    expect(readEarlyWarningRows('recent-backup', [{ AGE_DAYS: null }])).toEqual([{ ageDays: null }]);
  });
});
