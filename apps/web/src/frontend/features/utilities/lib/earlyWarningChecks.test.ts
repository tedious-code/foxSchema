/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { EarlyWarningReport, IdCapacityRow } from '@foxschema/ui-shared';
import { evaluateEarlyWarnings } from './earlyWarningChecks';
import { computeDbaHealthScorecard, exportScorecardMarkdown } from './dbaHealthScorecard';

const skipped = { status: 'skipped', reason: 'n/a' } as const;
const ok = <T,>(rows: T[], truncated = false) => ({ status: 'ok' as const, rows, truncated });
const report = (over: Partial<EarlyWarningReport>): EarlyWarningReport => ({
  'id-capacity': skipped,
  'transaction-wraparound': skipped,
  'recent-backup': skipped,
  'invalid-objects': skipped,
  'missing-primary-key': skipped,
  ...over,
});
const only = (id: keyof EarlyWarningReport, over: Partial<EarlyWarningReport>) =>
  evaluateEarlyWarnings(report(over), 'not run').find((c) => c.id === id)!;

const INT = 2147483647;
const id = (pct: number | null, over: Partial<IdCapacityRow> = {}): IdCapacityRow => ({
  schemaName: 'app', tableName: 'orders', columnName: 'id', sequenceName: null, referencesColumn: null,
  currentValue: pct == null ? null : Math.ceil((INT * pct) / 100), maxValue: INT, ...over,
});

describe('IDs running out', () => {
  const check = (rows: IdCapacityRow[]) => only('id-capacity', { 'id-capacity': ok(rows) });

  it.each([
    [69, 'healthy', 0],
    [70, 'warning', 10],
    [89, 'warning', 10],
    [90, 'critical', 25],
    [140, 'critical', 25],
  ])('%i%% used is %s', (pct, severity, deduction) => {
    expect(check([id(1), id(pct)])).toMatchObject({ severity, deduction });
  });

  it('never rounds a nearly full counter up to 100%', () => {
    expect(check([id(null, { currentValue: INT - 1 })]).summary).toContain('at 99.9%');
  });

  it('names the key a too-small foreign key points at', () => {
    const { details } = check([id(95, { tableName: 'lines', columnName: 'order_id', referencesColumn: 'app.orders.id' })]);
    expect(details[0]).toMatch(/^app\.lines\.order_id: too small for app\.orders\.id/);
  });

  it('is skipped, not passed, when nothing was measured', () => {
    expect(check([]).severity).toBe('skipped');
    expect(check([id(null)]).severity).toBe('skipped');
  });

  it('names a sequence no column uses, and does not advise changing a column', () => {
    const found = check([id(95, { tableName: null, columnName: null, sequenceName: 'ticket_no' })]);
    expect(found.details[0]).toContain('app.ticket_no');
    expect(found.recommendation).toMatch(/^Raise the maximum/);
  });
});

describe('transaction ID limit', () => {
  const check = (age: number, freezeMaxAge = 200_000_000) =>
    only('transaction-wraparound', { 'transaction-wraparound': ok([{ databaseName: 'shop', age, kind: 'transaction' as const, freezeMaxAge }]) });

  it.each([
    [190_000_000, 200_000_000, 'healthy'],
    [900_000_000, 200_000_000, 'warning'],
    // Set to freeze late on purpose: the same age is expected there.
    [900_000_000, 1_000_000_000, 'healthy'],
    [1_700_000_000, 2_000_000_000, 'critical'],
  ])('age %i with freezing at %i is %s', (age, freeze, severity) => {
    expect(check(age, freeze).severity).toBe(severity);
  });
});

describe('recent backup', () => {
  it.each([
    [0, 'healthy'], [7, 'healthy'], [8, 'warning'], [30, 'warning'], [31, 'critical'], [null, 'critical'],
  ])('%s days old is %s', (ageDays, severity) => {
    expect(only('recent-backup', { 'recent-backup': ok([{ ageDays }]) }).severity).toBe(severity);
  });
});

describe('unfinished objects and missing keys', () => {
  const tables = (n: number) => Array.from({ length: n }, (_, i) => ({ schemaName: 'app', tableName: `t${i}` }));

  it('says what is wrong with each object', () => {
    const found = only('invalid-objects', {
      'invalid-objects': ok([
        { schemaName: 'app', tableName: 'orders', objectName: 'ix', objectType: 'index', problem: 'invalid' },
        { schemaName: 'APP', tableName: 'LOADED', objectName: 'LOADED', objectType: 'table', problem: 'waiting for an integrity check' },
      ]),
    });
    expect(found.details).toEqual(['app.orders: index ix is invalid', 'APP.LOADED: waiting for an integrity check']);
  });

  it('lists ten tables, then says how many are left', () => {
    const { details, summary } = only('missing-primary-key', { 'missing-primary-key': ok(tables(501), true) });
    expect(details).toHaveLength(11);
    expect(details[10]).toBe('… and 491 or more');
    expect(summary).toContain('501 or more');
  });
});

describe('in the scorecard', () => {
  const score = (over: Partial<EarlyWarningReport> | null, extra = {}) =>
    computeDbaHealthScorecard({ connectionLabel: 'x', dialect: 'postgres', earlyWarnings: over && report(over), ...extra });

  it('keeps a warning-only run out of the critical grade, however few checks ran', () => {
    const result = score({ 'missing-primary-key': ok([{ schemaName: 'a', tableName: 'b' }, ...Array(5).fill({ schemaName: 'a', tableName: 'c' })]) });
    expect(result).toMatchObject({ score: 50, grade: 'warning', scoredChecks: 1, totalChecks: 10 });
  });

  it('never grades a critical early warning as healthy', () => {
    const full = score({
      'id-capacity': ok([id(95)]),
      'transaction-wraparound': ok([{ databaseName: 'd', age: 5, kind: 'transaction' as const, freezeMaxAge: null }]),
      'recent-backup': ok([{ ageDays: 0 }]),
      'invalid-objects': ok([]),
      'missing-primary-key': ok([]),
    });
    expect(full).toMatchObject({ score: 75, grade: 'warning' });
    expect(exportScorecardMarkdown(full)).toContain('IDs Running Out (-25 pts)');
  });

  it('skips all five with the reason, credentials removed, when the request failed', () => {
    const result = score(null, { earlyWarningsError: 'no route to postgres://u:secret@h/db' });
    expect(result.score).toBeNull();
    expect(JSON.stringify(result)).toContain('no route to [redacted-uri]');
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
