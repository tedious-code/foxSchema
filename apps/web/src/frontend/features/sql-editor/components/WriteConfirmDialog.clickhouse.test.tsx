/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The Safe-mode confirm for a ClickHouse destination says what will happen.
 *
 * It used to warn "Read-only adapters will reject these writes … only SELECT
 * runs on these connections", and then the writes ran: the ClickHouse adapter
 * sends DDL and DML through `client.command()` and the server accepts them.
 * The warning came from reading "no grid row editing" as "the adapter refuses
 * writes" — two different things.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const executeSql = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));
vi.mock('@/shared/api/appSecretsApi', () => ({
  resolveAppSecrets: async () => ({ secrets: {}, errors: {} }),
}));

import { useSyncStore } from '@/features/compare';
import { useSqlEditorStore } from '@/features/sql-editor/state/useSqlEditorStore';
import { createTab } from '@/features/sql-editor/state/sqlEditorTabLogic';
import { WriteConfirmDialog } from './WriteConfirmDialog';

const WRITES = [
  'INSERT INTO events (id) VALUES (1)',
  'ALTER TABLE events DELETE WHERE id = 1',
  'ALTER TABLE events ADD COLUMN note String',
];

beforeEach(async () => {
  executeSql.mockReset().mockResolvedValue({
    results: WRITES.map(() => ({ ok: true, columns: [], rows: [], rowCount: 0, truncated: false, durationMs: 1 })),
  });
  await useSqlEditorStore.persist.rehydrate();
  useSyncStore.setState({
    connections: [{ id: 'ch', name: 'Walk CH', dialect: 'clickhouse', hasPassword: true } as never],
  });
  const tab = createTab({
    id: 't1',
    title: 'CH',
    sql: WRITES.map((s) => `${s};`).join('\n'),
    checkedStatements: [0, 1, 2],
    selectedConnectionIds: ['ch'],
  });
  useSqlEditorStore.setState({
    tabs: [tab],
    activeTabId: tab.id,
    shareDestinations: false,
    sharedConnectionIds: [],
    safeMode: true,
    oneTransaction: false,
    runningTabId: null,
    pendingWriteConfirm: null,
    resultsByTab: {},
    variables: [],
  });
});

describe('Safe mode on a ClickHouse destination', () => {
  it('does not claim the writes will be rejected, because they run', async () => {
    await useSqlEditorStore.getState().execute();
    const pending = useSqlEditorStore.getState().pendingWriteConfirm;
    expect(pending).not.toBeNull();
    expect(executeSql).not.toHaveBeenCalled();

    // Rendered the way SqlEditorView renders it: from what the store hands over.
    const props = pending as unknown as React.ComponentProps<typeof WriteConfirmDialog>;
    render(<WriteConfirmDialog {...props} onCancel={() => undefined} onConfirm={() => undefined} />);

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).not.toMatch(/reject|only SELECT runs|read-only/i);
    // What it does say is true: these statements, against this one database.
    expect(dialog.textContent).toMatch(/executing against\s*1\s*database/i);
    for (const s of WRITES.slice(1)) expect(dialog.textContent).toContain(s);

    await useSqlEditorStore.getState().execute({ confirmedWrites: true });
    expect(executeSql).toHaveBeenCalled();
  });
});
