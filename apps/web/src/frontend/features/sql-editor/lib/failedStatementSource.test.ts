/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { sqlForDisplay, type SqlVariable } from '@/shared/lib/sql-variables';
import { failedStatementSource, replaceStatement } from './failedStatementSource';

const variables = [{ id: 'v', name: 'email', kind: 'scalar', value: 'ann@example.com' }] as unknown as SqlVariable[];
const typed = 'SELEC * FROM users WHERE email = ${{email}}';

describe('failedStatementSource', () => {
  it('gives the text with its placeholder, not the value that ran', () => {
    const shown = sqlForDisplay(typed, variables);
    expect(shown).toContain('ann@example.com');
    expect(failedStatementSource(shown, ['SELECT 1', typed], variables, 'c1')).toBe(typed);
  });

  it('gives what ran when the tab no longer holds it', () => {
    expect(failedStatementSource('SELEC 1', ['SELECT 1', typed], variables, 'c1')).toBe('SELEC 1');
  });
});

describe('replaceStatement', () => {
  it('keeps the statement apart from the next one', () => {
    expect(replaceStatement('SELEC 1;\nSELECT 2;', 'SELEC 1;', 'SELECT 1')).toBe('SELECT 1;\nSELECT 2;');
    expect(replaceStatement('SELEC 1;\nSELECT 2;', 'SELEC 1;', 'SELECT 1 -- one')).toBe('SELECT 1 -- one\n;\nSELECT 2;');
  });

  it('puts the fix in as it is written, and only where the statement is certain', () => {
    expect(replaceStatement('SELEC 1', 'SELEC 1', "SELECT '$&'")).toBe("SELECT '$&'");
    expect(replaceStatement('SELEC 1; SELEC 1;', 'SELEC 1;', 'SELECT 1')).toBeNull();
    expect(replaceStatement('SELECT 3', 'SELEC 1', 'SELECT 1')).toBeNull();
  });
});
