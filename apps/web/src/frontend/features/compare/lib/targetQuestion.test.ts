/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { formatNoSelectionSql } from '../state/syncHelpers';
import { describeRun, hasStatement, otherSchema, runErrors } from './targetQuestion';

describe('what the AI is told of a migration', () => {
  it('names a schema only when it is not the saved one', () => {
    const connections = [{ id: 'c1', schema: 'public' }];
    expect(otherSchema(connections, 'c1', 'public')).toEqual({});
    expect(otherSchema(connections, 'c1', 'sales')).toEqual({ schema: 'sales' });
    expect(otherSchema(connections, null, undefined)).toEqual({});
  });
  it('is not asked about the note shown while nothing is ticked', () => {
    expect(hasStatement(formatNoSelectionSql(8))).toBe(false);
    expect(hasStatement(null)).toBe(false);
    expect(hasStatement('-- Table a\nDROP TABLE a;')).toBe(true);
  });
  it('lists every step, and keeps the errors for the box that can be edited', () => {
    const step = { action: 'ALTER', objectType: 'TABLE', objectName: 'orders', status: 'FAILED', error: 'locked' };
    expect(describeRun([step, { ...step, status: 'SUCCESS', error: undefined }], 'Rolled back')).toBe(
      'Migration run in Fox Schema\nOutcome: Rolled back\nSteps:\n- ALTER TABLE orders: FAILED\n- ALTER TABLE orders: SUCCESS'
    );
    expect(runErrors([step, { ...step, error: undefined }], 'whole run')).toBe('orders: locked');
    expect(runErrors([], 'whole run')).toBe('whole run');
    expect(runErrors([], null)).toBe('');
  });
});
