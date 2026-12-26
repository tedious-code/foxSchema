/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { MigrationStep } from '@foxschema/ui-shared';
import { objectsToSkip } from './skipPlan';

const step = (action: string, objectType: string, objectName: string, sql: string) =>
  ({ action, objectType, objectName, statements: [sql] }) as MigrationStep;

const plan = [
  step('CREATE', 'TABLE', 'NOTES', 'CREATE TABLE notes (id INTEGER, customer_id INTEGER REFERENCES customers (id));'),
  step('CREATE', 'FUNCTION', 'TIER_OF', 'CREATE FUNCTION tier_of() AS SELECT tier FROM customers'),
  step('ALTER', 'TABLE', 'CUSTOMERS', 'ALTER TABLE customers ADD COLUMN tier TEXT NOT NULL;'),
  step('ALTER', 'TABLE', 'ORDERS', '-- review: customers\nALTER TABLE orders ADD COLUMN note TEXT;'),
  step('CREATE', 'VIEW', 'V_TIERS', 'CREATE VIEW v_tiers AS SELECT tier FROM "customers"'),
  step('CREATE', 'VIEW', 'V_TOP', 'CREATE VIEW v_top AS SELECT * FROM main.v_tiers'),
  step('CREATE', 'VIEW', 'V_OTHER', 'CREATE VIEW v_other AS SELECT * FROM customers_old'),
];

describe('what Skip & retry leaves out', () => {
  it('takes views over the skipped table with it, through other views', () => {
    const skipped = objectsToSkip(plan, 'CUSTOMERS');
    expect(skipped.map((s) => s.objectName)).toEqual(['CUSTOMERS', 'TIER_OF', 'V_TIERS', 'V_TOP']);
    expect(skipped[2]!.reason).toContain('CUSTOMERS');
    expect(skipped[3]!.reason).toContain('V_TIERS');
  });

  it('leaves everything else in the plan', () => {
    expect(objectsToSkip(plan, 'V_OTHER').map((s) => s.objectName)).toEqual(['V_OTHER']);
    expect(objectsToSkip(plan, 'GONE')).toEqual([]);
  });
});
