/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the drift routes accept, who may call them, when a schedule runs next,
 * the scheduler's own rules, and the email.
 */
import { describe, expect, it, vi } from 'vitest';
import type { DriftSchedule, Permission } from '@foxschema/shared';
import { fakeReply } from '../../platform/http/route-doubles';
import type { MonitorRecord } from './drift-store.service';
import { alertMessage, type AlertMessageInput } from './drift-mail';
import { nextDriftRun } from './drift-schedule';
import { DriftScheduler } from './drift-scheduler.service';
import { parseMonitorInput } from './drift.schema';
import { createDriftRoutes } from './drift.routes';

const valid = {
  name: 'Shop',
  connectionId: 'c1',
  baseline: { kind: 'now' },
  schedule: { every: 'daily', time: '07:30', timezone: 'America/Edmonton' },
  recipients: ['dba@example.com'],
};

describe('monitor input', () => {
  it('accepts a full monitor, on by default', () => {
    expect(parseMonitorInput(valid)).toEqual({ ...valid, enabled: true });
  });

  it('keeps a name on one line, since it becomes an email subject', () => {
    expect(parseMonitorInput({ ...valid, name: 'Shop\r\nBcc: x@example.com' }).name).toBe('Shop Bcc: x@example.com');
  });

  it('drops blank and repeated recipients', () => {
    expect(parseMonitorInput({ ...valid, recipients: ['a@example.com', ' ', 'A@example.com'] }).recipients).toEqual(['A@example.com']);
  });

  it.each([
    ['nothing', undefined],
    ['no name', { ...valid, name: '  ' }],
    ['no connection', { ...valid, connectionId: 7 }],
    ['an unknown baseline', { ...valid, baseline: { kind: 'guess' } }],
    ['half a snapshot', { ...valid, baseline: { kind: 'snapshot', databaseId: 'd' } }],
    ['an unknown frequency', { ...valid, schedule: { every: 'minutely', timezone: 'UTC' } }],
    ['no time of day', { ...valid, schedule: { every: 'daily', timezone: 'UTC' } }],
    ['no such time', { ...valid, schedule: { every: 'daily', time: '25:00', timezone: 'UTC' } }],
    ['no weekday', { ...valid, schedule: { every: 'weekly', time: '08:00', timezone: 'UTC' } }],
    ['no such time zone', { ...valid, schedule: { every: 'hourly', timezone: 'Mars/Base' } }],
    ['recipients that are not a list', { ...valid, recipients: 'a@example.com' }],
    ['two addresses in one', { ...valid, recipients: ['a@example.com,b@example.com'] }],
    ['a header in an address', { ...valid, recipients: ['a@example.com\r\nBcc:b@example.com'] }],
    ['too many recipients', { ...valid, recipients: Array.from({ length: 11 }, (_, i) => `u${i}@example.com`) }],
  ])('refuses %s with a 400, not a crash', (_what, body) => {
    expect(() => parseMonitorInput(body)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
  });
});

describe('when a schedule runs next', () => {
  const after = new Date('2026-12-04T15:07:00Z'); // a Friday
  it.each<[DriftSchedule, string]>([
    [{ every: '15min', timezone: 'UTC' }, '2026-12-04T15:15:00.000Z'],
    [{ every: 'hourly', timezone: 'UTC' }, '2026-12-04T16:00:00.000Z'],
    [{ every: '6hours', timezone: 'UTC' }, '2026-12-04T18:00:00.000Z'],
    // A zone without daylight saving: its rules are the same in every Node version.
    [{ every: 'daily', time: '07:30', timezone: 'Asia/Kolkata' }, '2026-12-05T02:00:00.000Z'],
    [{ every: 'weekdays', time: '09:00', timezone: 'UTC' }, '2026-12-07T09:00:00.000Z'],
    [{ every: 'weekly', weekday: 0, time: '00:00', timezone: 'UTC' }, '2026-12-06T00:00:00.000Z'],
  ])('%j', (schedule, expected) => {
    expect(nextDriftRun(schedule, after)).toBe(expected);
  });
});

describe('who may do what', () => {
  const router = createDriftRoutes({} as never);
  const allowed = (path: string, method: string, permissions: Permission[]): boolean => {
    const route = router.flatten().find((r) => r.path === path && r.method === method)!;
    const req = { userId: 'u', appRole: 'viewer', permissions: new Set(permissions), workspaceId: 'w', workspaceRole: 'viewer', headers: {}, ip: '127.0.0.1' };
    return route.middlewares.every((middleware) => {
      const next = vi.fn();
      middleware(req as never, fakeReply().reply, next);
      return next.mock.calls.length === 1;
    });
  };
  const all = router.flatten().map((r): [string, string] => [r.method.toUpperCase(), r.path]);

  it.each(all)('%s %s', (_method, path) => {
    const route = router.flatten().find((r) => r.path === path && r.method.toUpperCase() === _method)!;
    const reading = _method === 'GET';
    expect(allowed(path, route.method, [])).toBe(false);
    expect(allowed(path, route.method, ['schema.compare'])).toBe(reading);
    expect(allowed(path, route.method, ['schema.compare', 'schema.monitor'])).toBe(true);
  });
});

describe('the scheduler', () => {
  const monitor = (id: string) => ({ id }) as MonitorRecord;

  it('runs at most three at once, never one twice, and carries on after one that throws', async () => {
    const waiting = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
    const due = ['a', 'b', 'c', 'd', 'e'].map(monitor);
    const runScheduled = vi.fn((m: MonitorRecord) => new Promise<void>((resolve, reject) => waiting.set(m.id, { resolve, reject })));
    const scheduler = new DriftScheduler({ due: async () => due }, { runScheduled });
    await scheduler.tick();
    await scheduler.tick();
    expect(runScheduled.mock.calls.map(([m]) => m.id)).toEqual(['a', 'b', 'c']);
    waiting.get('a')!.reject(new Error('metadata database is gone'));
    waiting.get('b')!.resolve();
    due.splice(0, 2);
    await new Promise((r) => setImmediate(r));
    await scheduler.tick();
    expect(runScheduled.mock.calls.map(([m]) => m.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('survives a metadata database it cannot read', async () => {
    const scheduler = new DriftScheduler({ due: async () => Promise.reject(new Error('locked')) }, { runScheduled: vi.fn() });
    await expect(scheduler.tick()).resolves.toBeUndefined();
  });
});

describe('the email', () => {
  const alert: AlertMessageInput = {
    kind: 'drift',
    alertId: 'al 1',
    workspaceId: 'ws',
    monitorName: 'Shop',
    watched: 'Production / public',
    baselineLabel: 'snapshot v3 of shop / public',
    changes: [
      { status: 'ADDED', objectType: 'TABLE', name: '<b>refunds</b>', details: [], isNew: true },
      { status: 'MODIFIED', objectType: 'TABLE', name: 'orders', details: ['column note added'], isNew: false },
    ],
  };

  it('names new and known changes apart, and links to the diff', () => {
    const { subject, text, html } = alertMessage(alert, 'https://fox.example.com/');
    expect(subject).toBe('Schema drift in Shop: 1 new change');
    expect(text).toMatch(/New:\n {2}\+ table <b>refunds<\/b> added\n\nReported before, still different:\n {2}~ table orders changed \(column note added\)/);
    expect(text).toContain('https://fox.example.com/#drift=ws.al%201');
    expect(html).toContain('&lt;b&gt;refunds&lt;/b&gt;');
    expect(html).not.toContain('<b>refunds');
  });

  it('says where to look when this install has no public URL', () => {
    const { text, html } = alertMessage(alert, '');
    expect(text).toContain('Open Fox and choose Drift');
    expect(html).not.toContain('<a ');
  });

  it('never calls a failed check a clean one', () => {
    const { subject, text } = alertMessage({ ...alert, kind: 'failed', changes: [], error: 'connection refused' }, '');
    expect(subject).toBe('Fox cannot check Shop');
    expect(text).toContain('does not know whether the schema changed');
    expect(text).toContain('connection refused');
  });
});
