/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The drift screen: a failed check must never read as a clean one, a viewer
 * may look and not touch, and what a person fills in is what gets sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DriftAlertDetail, DriftAlertSummary, DriftMonitor, DriftOverview } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { useToastStore } from '@/platform/toastStore';
import { useLinkedAlert } from '../lib/driftLink';
import { DriftView } from './DriftView';

const drift = vi.hoisted(() => ({
  fetchDrift: vi.fn(),
  createMonitor: vi.fn(),
  updateMonitor: vi.fn(),
  setMonitorEnabled: vi.fn(),
  checkMonitor: vi.fn(),
  acceptMonitor: vi.fn(),
  deleteMonitor: vi.fn(),
  fetchAlerts: vi.fn(),
  fetchAlert: vi.fn(),
}));
vi.mock('../api/driftApi', () => drift);
const listConnections = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/authApi', async (original) => ({
  ...(await original<typeof import('@/shared/api/authApi')>()),
  apiListConnections: listConnections,
}));

const alert: DriftAlertSummary = {
  id: 'al1',
  monitorId: 'm1',
  kind: 'drift',
  createdAt: '2026-12-01T10:00:00.000Z',
  changeCount: 3,
  newCount: 1,
  delivery: 'sent',
};
const monitor: DriftMonitor = {
  id: 'm1',
  name: 'Production',
  connectionId: 'c1',
  connectionName: 'Shop',
  baseline: { kind: 'snapshot', databaseId: 'd1', versionId: 'v1' },
  baselineLabel: 'snapshot v1 of shop / public',
  schedule: { every: 'hourly', timezone: 'UTC' },
  recipients: ['dba@example.com'],
  enabled: true,
  status: 'ok',
  checking: false,
  openChanges: 0,
};

const show = async (over: Partial<DriftMonitor> = {}, overview: Partial<DriftOverview> = {}) => {
  drift.fetchDrift.mockResolvedValue({ monitors: [{ ...monitor, ...over }], mailConfigured: true, linkConfigured: true, ...overview });
  render(<DriftView />);
  await screen.findByTestId('drift-view');
  await waitFor(() => expect(drift.fetchDrift).toHaveBeenCalled());
};
const as = (...permissions: string[]) => useAuthStore.setState({ can: (p: string) => permissions.includes(p) } as never);

beforeEach(() => {
  vi.clearAllMocks();
  as('schema.compare', 'schema.monitor');
  useToastStore.setState({ toasts: [] });
  listConnections.mockResolvedValue([
    { id: 'c1', name: 'Shop', dialect: 'postgres', schema: 'public', username: 'fox', hasPassword: true, createdAt: '' },
    { id: 'c2', name: 'Staging', dialect: 'postgres', schema: 'public', username: 'fox', hasPassword: false, createdAt: '' },
    { id: 'c3', name: 'Cache', dialect: 'redis', hasPassword: true, createdAt: '' },
  ]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the monitor list', () => {
  it('shows a failed check as failed, with the reason and what is not known', async () => {
    await show({ status: 'failed', lastError: 'connection refused', openChanges: 2, lastSuccessAt: '2026-12-01T09:00:00.000Z' });
    expect((await screen.findByTestId('drift-status')).textContent).toBe('Check failed');
    const failure = screen.getByTestId('drift-failure').textContent;
    expect(failure).toContain('connection refused');
    expect(failure).toContain('does not know whether the schema changed');
    expect(failure).toContain('2 changed objects');
    expect(screen.queryByText('No drift')).toBeNull();
  });

  it.each([
    ['ok', 'No drift'],
    ['drift', 'Drift: 3 changes'],
    ['waiting', 'Not checked yet'],
  ] as const)('shows %s as "%s"', async (status, label) => {
    await show({ status, openChanges: status === 'drift' ? 3 : 0 });
    expect((await screen.findByTestId('drift-status')).textContent).toBe(label);
  });

  it('says when an email did not go out', async () => {
    await show({ status: 'drift', openChanges: 3, lastAlert: { ...alert, delivery: 'failed', deliveryError: 'mailbox full' } });
    expect(await screen.findByText('Email not sent: mailbox full')).toBeTruthy();
  });

  it('says that alerts stay here while there is no mail server', async () => {
    await show({}, { mailConfigured: false });
    expect(await screen.findByTestId('drift-no-mail')).toBeTruthy();
  });

  it('says what is on screen may be old when it cannot refresh', async () => {
    drift.fetchDrift.mockRejectedValue(new Error('server is down'));
    render(<DriftView />);
    expect((await screen.findByTestId('drift-error')).textContent).toContain('server is down');
    expect(screen.queryByTestId('drift-empty')).toBeNull();
  });

  it('lets a viewer see alerts and change nothing', async () => {
    as('schema.compare');
    await show({ status: 'drift', openChanges: 3, lastAlert: alert });
    expect(await screen.findByTestId('drift-last-alert')).toBeTruthy();
    for (const id of ['drift-new', 'drift-check', 'drift-accept', 'drift-edit', 'drift-toggle', 'drift-delete']) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
  });
});

describe('acting on a monitor', () => {
  it('asks before accepting, and says why when nothing was accepted', async () => {
    await show({ status: 'drift', openChanges: 3 });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    fireEvent.click(await screen.findByTestId('drift-accept'));
    expect(drift.acceptMonitor).not.toHaveBeenCalled();
    drift.acceptMonitor.mockRejectedValue(new Error('The schema has changed since the last alert'));
    fireEvent.click(screen.getByTestId('drift-accept'));
    await waitFor(() => expect(useToastStore.getState().toasts[0]?.body).toContain('changed since the last alert'));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('offers no accept when the baseline is another connection', async () => {
    await show({ status: 'drift', openChanges: 1, baseline: { kind: 'connection', connectionId: 'c2' } });
    await screen.findByTestId('drift-check');
    expect(screen.queryByTestId('drift-accept')).toBeNull();
  });
});

describe('the form', () => {
  const change = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

  it('creates a monitor from what was filled in, and checks it at once', async () => {
    await show();
    fireEvent.click(await screen.findByTestId('drift-new'));
    await screen.findByTestId('drift-form');
    change('drift-form-name', 'Nightly');
    change('drift-form-connection', 'c1');
    fireEvent.click(screen.getByTestId('drift-form-baseline-connection'));
    change('drift-form-other', 'c2');
    change('drift-form-every', 'weekly');
    change('drift-form-weekday', '5');
    change('drift-form-time', '06:15');
    change('drift-form-recipients', 'a@example.com, b@example.com');
    drift.createMonitor.mockResolvedValue({ ...monitor, id: 'm2', status: 'waiting' });
    fireEvent.submit(screen.getByTestId('drift-form'));
    await waitFor(() => expect(drift.checkMonitor).toHaveBeenCalledWith('m2'));
    expect(drift.createMonitor).toHaveBeenCalledWith({
      name: 'Nightly',
      connectionId: 'c1',
      baseline: { kind: 'connection', connectionId: 'c2' },
      schedule: { every: 'weekly', weekday: 5, time: '06:15', timezone: expect.any(String) },
      recipients: ['a@example.com', 'b@example.com'],
      enabled: true,
    });
    expect(screen.queryByTestId('drift-form')).toBeNull();
  });

  it('keeps the baseline and the time zone when only the name changes', async () => {
    const edited = { ...monitor, enabled: false, schedule: { every: 'daily' as const, time: '08:00', timezone: 'Asia/Tokyo' } };
    await show(edited);
    fireEvent.click(await screen.findByTestId('drift-edit'));
    await screen.findByTestId('drift-form');
    change('drift-form-name', 'Renamed');
    drift.updateMonitor.mockResolvedValue(edited);
    fireEvent.submit(screen.getByTestId('drift-form'));
    await waitFor(() => expect(drift.updateMonitor).toHaveBeenCalled());
    expect(drift.updateMonitor.mock.calls[0]).toEqual([
      'm1',
      expect.objectContaining({ name: 'Renamed', baseline: edited.baseline, schedule: edited.schedule, enabled: false }),
    ]);
    expect(drift.checkMonitor).not.toHaveBeenCalled();
  });

  it('stays open with the reason when saving is refused', async () => {
    await show();
    fireEvent.click(await screen.findByTestId('drift-new'));
    await screen.findByTestId('drift-form');
    drift.createMonitor.mockRejectedValue(new Error('Fox found no objects'));
    fireEvent.submit(screen.getByTestId('drift-form'));
    expect((await screen.findByTestId('drift-form-error')).textContent).toBe('Fox found no objects');
  });

  it('leaves out engines with no schema, and warns when no password is saved', async () => {
    await show();
    fireEvent.click(await screen.findByTestId('drift-new'));
    const select = await screen.findByTestId('drift-form-connection');
    expect(within(select).queryByText(/Cache/)).toBeNull();
    change('drift-form-connection', 'c2');
    expect(screen.getByTestId('drift-form-no-password')).toBeTruthy();
  });
});

describe('an alert', () => {
  const table = (columns: string[]) => ({
    name: 'orders',
    objectType: 'TABLE',
    columns: columns.map((name) => ({ name, type: 'text', nullable: true })),
    indices: [],
    foreignKeys: [],
    triggers: [],
  });
  const detail = {
    ...alert,
    monitorName: 'Production',
    liveDialect: 'postgres',
    baselineDialect: 'postgres',
    baselineLabel: 'snapshot v1',
    changes: [{ status: 'MODIFIED', objectType: 'TABLE', name: 'orders', details: ['column note added'], isNew: true }],
    tables: [
      {
        tableName: 'ORDERS',
        objectType: 'TABLE',
        status: 'MODIFIED',
        sourceTable: table(['id', 'note']),
        targetTable: table(['id']),
        columnDiffs: [{ name: 'NOTE', status: 'ADDED', source: { name: 'note', type: 'text', nullable: true } }],
        indexDiffs: [],
        foreignKeyDiffs: [],
        triggerDiffs: [],
      },
    ],
  } as unknown as DriftAlertDetail;

  it('opens from an email link, names what changed and shows the diff', async () => {
    drift.fetchAlert.mockResolvedValue(detail);
    useLinkedAlert.setState({ alertId: 'al1' });
    await showLinked();
    expect(drift.fetchAlert).toHaveBeenCalledWith('al1');
    expect((await screen.findByTestId('drift-alert-changes')).textContent).toContain('column note added');
    fireEvent.click(screen.getByTestId('drift-tab-DDL_DIFF'));
    expect(screen.getByTestId('drift-alert-diff').textContent).toMatch(/\+\s*"?note/i);
    expect(useLinkedAlert.getState().alertId).toBeNull();
    fireEvent.click(screen.getByTestId('drift-alert-back'));
    expect(await screen.findByTestId('drift-view')).toBeTruthy();
  });

  const showLinked = async () => {
    drift.fetchDrift.mockResolvedValue({ monitors: [monitor], mailConfigured: true, linkConfigured: true });
    render(<DriftView />);
    await screen.findByTestId('drift-alert');
  };
});
