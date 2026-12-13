/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * A revert that fails, or is refused as drift, says so in the dialog.
 *
 * 2026-12-07 walks: an Oracle revert failed part-way (ORA-02449, ten DROPs
 * already committed) and the retry was refused with 409 "schema drifted", and
 * the tester saw neither. The only signal was a six-second toast in the corner
 * — and on drift the dialog closed itself, taking the context with it.
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const compareLokeeVersions = vi.fn();
const planLokeeRevert = vi.fn();
const executeLokeeRevert = vi.fn();
const { LokeeRevertError } = vi.hoisted(() => ({
  LokeeRevertError: class LokeeRevertError extends Error {
    constructor(message: string, public code: string) {
      super(message);
    }
  },
}));
vi.mock('@/features/lokee-weave/api/lokeeApi', () => ({
  compareLokeeVersions: (...args: unknown[]) => compareLokeeVersions(...args),
  planLokeeRevert: (...args: unknown[]) => planLokeeRevert(...args),
  executeLokeeRevert: (...args: unknown[]) => executeLokeeRevert(...args),
  LokeeRevertError,
}));
vi.mock('@/platform/toastStore', () => ({ toast: vi.fn() }));
vi.mock('@/shared/lib/sessionPasswords', () => ({ getSessionPassword: () => undefined }));

import { VersionCompareModal } from './VersionCompareModal';

const VERSION = (number: number) => ({
  id: `v${number}`,
  number,
  rootHash: `r${number}`,
  createdAt: '2026-12-07T00:00:00.000Z',
  lastObservedAt: '2026-12-07T00:00:00.000Z',
  observationCount: 1,
  source: 'migrate' as const,
  objectCount: 10,
  changeCount: 2,
});

const COMPARE = {
  from: VERSION(10),
  to: VERSION(15),
  compare: {
    summary: { added: 0, removed: 1, modified: 0, unchanged: 4 },
    tables: [
      {
        tableName: 'CATEGORIES',
        objectType: 'TABLE',
        status: 'ADDED',
        columnDiffs: [],
        indexDiffs: [],
        foreignKeyDiffs: [],
      },
    ],
  },
};

const PLAN = {
  fromVersion: VERSION(15),
  toVersion: VERSION(10),
  alreadyAtTarget: false,
  reversal: { risk: 'safe', safeCount: 1, lossyCount: 0, blockedCount: 0, verdicts: [] },
  statements: ['DROP TABLE DEMO_B.CATEGORIES CASCADE CONSTRAINTS'],
};

beforeEach(() => {
  compareLokeeVersions.mockReset().mockResolvedValue(COMPARE);
  planLokeeRevert.mockReset().mockResolvedValue(PLAN);
  executeLokeeRevert.mockReset();
});

async function openAndRun(onClose = vi.fn(), onReverted = vi.fn()) {
  render(
    <VersionCompareModal
      databaseId="db1"
      versionId="v10"
      againstVersionId="v15"
      latestVersionId="v15"
      captureConnectionId="c1"
      onReverted={onReverted}
      onClose={onClose}
    />
  );
  await waitFor(() => expect(screen.getByTestId('lokee-cmp-select-all')).toBeTruthy());
  fireEvent.click(screen.getByTestId('lokee-cmp-select-all'));
  await waitFor(() =>
    expect((screen.getByTestId('lokee-cmp-run-revert') as HTMLButtonElement).disabled).toBe(false)
  );
  fireEvent.click(screen.getByTestId('lokee-cmp-run-revert'));
  return { onClose, onReverted };
}

describe('VersionCompareModal revert failures', () => {
  it('keeps a failed revert on screen, with the server message', async () => {
    executeLokeeRevert.mockRejectedValue(
      new LokeeRevertError(
        'ORA-02449: unique/primary keys in table referenced by foreign keys 10 step(s) had already been committed and stay applied',
        'failed'
      )
    );
    const { onClose } = await openAndRun();
    const alert = await screen.findByTestId('lokee-cmp-revert-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toMatch(/Revert failed/);
    expect(alert.textContent).toMatch(/ORA-02449/);
    expect(alert.textContent).toMatch(/10 step\(s\) had already been committed/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('explains a 409 drift refusal in the dialog instead of closing it', async () => {
    executeLokeeRevert.mockRejectedValue(
      new LokeeRevertError(
        'The live schema had changed since the last capture — snapshotted it as v16 (10 object change(s)).',
        'schema_drifted'
      )
    );
    const { onClose, onReverted } = await openAndRun();
    const alert = await screen.findByTestId('lokee-cmp-revert-error');
    expect(alert.textContent).toMatch(/nothing applied/i);
    expect(alert.textContent).toMatch(/snapshotted it as v16/);
    expect(onClose).not.toHaveBeenCalled();
    // History still reloads so the new snapshot is there to compare against.
    expect(onReverted).toHaveBeenCalled();
  });

  it('clears the message when the reader dismisses it', async () => {
    executeLokeeRevert.mockRejectedValue(new LokeeRevertError('boom', 'failed'));
    await openAndRun();
    await screen.findByTestId('lokee-cmp-revert-error');
    fireEvent.click(screen.getByTestId('lokee-cmp-revert-error-dismiss'));
    expect(screen.queryByTestId('lokee-cmp-revert-error')).toBeNull();
  });
});
