/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Data migrate's Transaction checkbox on a destination that cannot roll back.
 *
 * It defaulted on everywhere, under a tooltip promising that Stop rolls back
 * the whole batch. Redis, MongoDB and ClickHouse open no transaction — their
 * adapters' ROLLBACK does nothing — so a Redis → Redis migrate ran "in a
 * transaction" and a mid-batch failure would have left the earlier rows
 * written. The box is off and disabled there now, and Apply does not ask the
 * server for what it would refuse.
 */
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TableSchema } from '@/shared/lib/types';

const apiExecuteDataMigrate = vi.fn();

vi.mock('@/features/sql-editor/api/dataMigrateApi', () => ({
  apiExecuteDataMigrate: (...args: unknown[]) => apiExecuteDataMigrate(...args),
  apiStartDataMigrate: vi.fn(async () => ({ id: 'run-1', snapshotStored: true })),
  apiFinishDataMigrate: vi.fn(async () => undefined),
  apiListDataMigrations: vi.fn(async () => []),
  apiGetDataMigration: vi.fn(async () => null),
}));

vi.mock('@/platform/toastStore', () => ({ toast: vi.fn() }));

vi.mock('@/platform/authStore', () => ({
  useAuthStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ can: () => true }),
}));

const users: TableSchema = {
  name: 'users',
  objectType: 'TABLE',
  columns: [
    { name: 'id', type: 'integer', nullable: false, primaryKey: true },
    { name: 'name', type: 'text', nullable: true, primaryKey: false },
  ],
  indices: [],
  foreignKeys: [],
  primaryKey: { columns: ['id'] },
};

const editorState = {
  sessionPasswords: {},
  safeMode: false,
  schemaCache: { dest: { status: 'ready', tables: [users] } },
  ensureSchema: vi.fn(),
};

vi.mock('@/features/sql-editor/state/useSqlEditorStore', () => {
  const useSqlEditorStore = (sel: (s: typeof editorState) => unknown) => sel(editorState);
  useSqlEditorStore.getState = () => editorState;
  return { useSqlEditorStore };
});

vi.mock('@/features/compare', () => ({
  useSyncStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({
      connections: [
        { id: 'src', name: 'src', dialect: 'redis', host: 'a' },
        { id: 'dest', name: 'dest', dialect: 'redis', host: 'b' },
      ],
    }),
}));

import { DataMigrateBar, type DataMigrateGrid } from './DataMigrateBar';

const grid = (connectionId: string, dialect: string, rows: unknown[][]): DataMigrateGrid => ({
  connectionId,
  dialect,
  label: connectionId,
  columns: ['id', 'name'],
  rows,
  statementSql: 'SELECT id, name FROM users',
});

/** Holds the Sync selection the way ResultsPanel does, so Apply has rows to send. */
function Harness({ destDialect }: { destDialect: string }) {
  const [keyNames, setKeyNames] = useState(['id']);
  const [synced, setSynced] = useState<Set<string>>(new Set());
  return (
    <DataMigrateBar
      statementIndex={0}
      source={grid('src', destDialect, [
        [1, 'a'],
        [2, 'b'],
      ])}
      dest={grid('dest', destDialect, [[1, 'a']])}
      keyNames={keyNames}
      onKeyNamesChange={setKeyNames}
      selectedSyncKeys={synced}
      onSelectedSyncKeysChange={setSynced}
    />
  );
}

const txBox = () => screen.getByTestId('sql-data-migrate-tx-0') as HTMLInputElement;

describe('Data migrate Transaction checkbox', () => {
  beforeEach(() => {
    apiExecuteDataMigrate.mockReset();
    apiExecuteDataMigrate.mockResolvedValue({
      results: [{ op: 'insert', key: 'id=2', status: 'SUCCESS' }],
      rolledBack: false,
      failCount: 0,
    });
  });

  it.each(['redis', 'mongodb', 'clickhouse'])(
    'is off and disabled on %s, and says why',
    (dialect) => {
      render(<Harness destDialect={dialect} />);

      expect(txBox().checked).toBe(false);
      expect(txBox().disabled).toBe(true);
      // The reason replaces the tooltip that promised a rollback.
      const title = txBox().closest('label')!.getAttribute('title') ?? '';
      expect(title).toMatch(/earlier writes in place/);
      expect(title).not.toMatch(/rolls back/);
    }
  );

  it('stays on, and can be turned off, where the destination rolls back', () => {
    render(<Harness destDialect="postgres" />);

    expect(txBox().checked).toBe(true);
    expect(txBox().disabled).toBe(false);
    fireEvent.click(txBox());
    expect(txBox().checked).toBe(false);
  });

  it('gives the choice back when the destination changes to one that rolls back', () => {
    // Shown as off on Redis, not stored as off: the user never chose that.
    const { rerender } = render(<Harness destDialect="redis" />);
    expect(txBox().checked).toBe(false);

    rerender(<Harness destDialect="postgres" />);
    expect(txBox().checked).toBe(true);
  });

  it('does not ask the server for a transaction on Redis', async () => {
    // The server refuses useTransaction: true there. Sending it was the bug's
    // other half: with nothing refusing it, the run "succeeded in a
    // transaction" that would not have rolled anything back.
    render(<Harness destDialect="redis" />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));

    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
    expect(apiExecuteDataMigrate.mock.calls[0]![2]).toMatchObject({ useTransaction: false });
  });

  it('still asks for one where the destination rolls back', async () => {
    render(<Harness destDialect="postgres" />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));

    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
    expect(apiExecuteDataMigrate.mock.calls[0]![2]).toMatchObject({ useTransaction: true });
  });
});

describe('Restore backup on a destination that cannot roll back', () => {
  type Op = { op: string; key: string };
  /** The first op succeeds and the rest fail, without a rollback. */
  const firstSucceeds = async (_target: unknown, ops: Op[]) => ({
    results: ops.map((o, i) => ({
      op: o.op,
      key: o.key,
      status: i === 0 ? 'SUCCESS' : 'FAILED',
      error: i === 0 ? undefined : 'boom',
    })),
    rolledBack: false,
    failCount: ops.length - 1,
  });

  /** Two edits, so Restore can put the first one back from the snapshot. */
  function TwoEditHarness() {
    const [keyNames, setKeyNames] = useState(['id']);
    const [synced, setSynced] = useState<Set<string>>(new Set());
    return (
      <DataMigrateBar
        statementIndex={0}
        source={grid('src', 'redis', [
          [1, 'a2'],
          [2, 'b2'],
        ])}
        dest={grid('dest', 'redis', [
          [1, 'a'],
          [2, 'b'],
        ])}
        keyNames={keyNames}
        onKeyNamesChange={setKeyNames}
        selectedSyncKeys={synced}
        onSelectedSyncKeysChange={setSynced}
      />
    );
  }

  beforeEach(() => {
    apiExecuteDataMigrate.mockReset();
  });

  it('runs without a transaction, and does not call a part-restore a restore', async () => {
    // Restore always asked for a transaction. On Redis that was the same
    // empty promise as the migrate's, and the server now refuses it, so the
    // one recovery path left after a failed Redis migrate would have 400'd.
    apiExecuteDataMigrate.mockImplementation(firstSucceeds);
    const { toast } = await import('@/platform/toastStore');

    render(<TwoEditHarness />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));
    await screen.findByTestId('sql-data-migrate-restore-0');

    // One edit went in before the failure; putting it back fails too.
    apiExecuteDataMigrate.mockImplementation(async (_target: unknown, ops: Op[]) => ({
      results: ops.map((o) => ({ op: o.op, key: o.key, status: 'FAILED', error: 'boom' })),
      rolledBack: false,
      failCount: ops.length,
    }));
    fireEvent.click(screen.getByTestId('sql-data-migrate-restore-0'));

    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(2));
    expect(apiExecuteDataMigrate.mock.calls[1]![2]).toMatchObject({ useTransaction: false });

    await waitFor(() =>
      expect(vi.mocked(toast).mock.calls.at(-1)?.[0].title).toMatch(/Restore finished with 1 failure/)
    );
    const body = vi.mocked(toast).mock.calls.at(-1)![0].body as string;
    expect(body).toMatch(/Reversed 0 of 1 ops before stopping/);
    expect(body).not.toMatch(/rolled back|Reversed successful/i);
  });
});

describe('Data migrate Ops defaults', () => {
  const box = (op: 'insert' | 'update' | 'delete') =>
    screen.getByTestId(`sql-data-migrate-${op}-0`) as HTMLInputElement;

  it('starts with Delete off, Add and Edit on', () => {
    // Delete was pre-ticked: Sync all + Apply removed every destination-only row.
    render(<Harness destDialect="postgres" />);
    expect(box('insert').checked).toBe(true);
    expect(box('update').checked).toBe(true);
    expect(box('delete').checked).toBe(false);
  });

  it('reads and writes the ops through the controlled props', () => {
    const onChange = vi.fn();
    render(
      <DataMigrateBar
        statementIndex={0}
        source={grid('src', 'postgres', [[1, 'a']])}
        dest={grid('dest', 'postgres', [[1, 'a']])}
        keyNames={['id']}
        opsEnabled={{ insert: false, update: true, delete: true }}
        onOpsEnabledChange={onChange}
      />
    );
    expect(box('insert').checked).toBe(false);
    expect(box('delete').checked).toBe(true);
    fireEvent.click(box('delete'));
    expect(onChange).toHaveBeenCalledWith({ insert: false, update: true, delete: false });
  });
});

describe('Data migrate destination-column check', () => {
  const table = (name: string, columns: string[], pk: string[]): TableSchema => ({
    name,
    objectType: 'TABLE',
    columns: columns.map((c) => ({ name: c, type: 'text', nullable: true, primaryKey: pk.includes(c) })),
    indices: [],
    foreignKeys: [],
    primaryKey: pk.length ? { columns: pk } : undefined,
  });

  /** Source rows 1 and 2; the destination has neither, so both are Adds. */
  function AddHarness(props: { sourceDialect: string; destDialect: string; sourceColumns: string[] }) {
    const [keyNames, setKeyNames] = useState(['id']);
    const [synced, setSynced] = useState<Set<string>>(new Set());
    const row = (id: number) => props.sourceColumns.map((c) => (c === 'id' ? id : `${c}${id}`));
    return (
      <DataMigrateBar
        statementIndex={0}
        source={{
          connectionId: 'src',
          dialect: props.sourceDialect,
          label: 'src',
          columns: props.sourceColumns,
          rows: [row(1), row(2)],
          statementSql: 'SELECT * FROM users',
        }}
        dest={{
          connectionId: 'dest',
          dialect: props.destDialect,
          label: 'dest',
          columns: ['id', 'name'],
          rows: [],
          statementSql: 'SELECT * FROM users',
        }}
        keyNames={keyNames}
        onKeyNamesChange={setKeyNames}
        selectedSyncKeys={synced}
        onSelectedSyncKeysChange={setSynced}
      />
    );
  }

  const original = { ...editorState };
  beforeEach(async () => {
    apiExecuteDataMigrate.mockReset();
    apiExecuteDataMigrate.mockImplementation(async (_t: unknown, ops: Array<{ op: string; key: string }>) => ({
      results: ops.map((o) => ({ op: o.op, key: o.key, status: 'SUCCESS' })),
      rolledBack: false,
      failCount: 0,
    }));
    const { toast } = await import('@/platform/toastStore');
    vi.mocked(toast).mockClear();
  });
  afterEach(() => {
    Object.assign(editorState, original);
  });

  const warnings = async () => {
    const { toast } = await import('@/platform/toastStore');
    return vi.mocked(toast).mock.calls.map((c) => c[0]).filter((t) => t.tone === 'warning');
  };

  it('does not refuse a Redis destination for fields its sampled keyspace has not shown yet', async () => {
    // A Redis hash takes any field; the "columns" are a SCAN sample. MongoDB →
    // Redis was refused with "1 column(s) not in the destination table".
    editorState.schemaCache = { dest: { status: 'ready', tables: [table('users', ['id', 'name'], ['id'])] } };
    render(<AddHarness sourceDialect="mongodb" destDialect="redis" sourceColumns={['id', 'name', 'email']} />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));

    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
    expect((await warnings()).map((t) => t.title)).not.toContainEqual(
      expect.stringMatching(/not in the destination/)
    );
  });

  it('does not refuse Add-only into a table with no primary key when every column exists', async () => {
    // The check read the row-editing columns, which are empty whenever the
    // table cannot be edited row by row — so every column looked missing.
    editorState.schemaCache = { dest: { status: 'ready', tables: [table('users', ['id', 'name'], [])] } };
    render(<AddHarness sourceDialect="postgres" destDialect="postgres" sourceColumns={['id', 'name']} />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));

    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
  });

  it('still refuses a real missing column, and says so before the Safe mode confirm', async () => {
    editorState.safeMode = true;
    editorState.schemaCache = { dest: { status: 'ready', tables: [table('users', ['id', 'name'], ['id'])] } };
    render(<AddHarness sourceDialect="postgres" destDialect="postgres" sourceColumns={['id', 'name', 'email']} />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));

    await waitFor(async () =>
      expect((await warnings()).map((t) => t.title)).toContain('1 column(s) not in the destination table')
    );
    // The refusal came instead of the confirm, not after the user confirmed.
    expect(screen.queryByTestId('sql-data-migrate-safe-confirm')).toBeNull();
    expect(apiExecuteDataMigrate).not.toHaveBeenCalled();
  });

  it('opens the Safe mode confirm when nothing is refused, and applies on confirm', async () => {
    editorState.safeMode = true;
    editorState.schemaCache = { dest: { status: 'ready', tables: [table('users', ['id', 'name'], ['id'])] } };
    render(<AddHarness sourceDialect="postgres" destDialect="postgres" sourceColumns={['id', 'name']} />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));

    await screen.findByTestId('sql-data-migrate-safe-confirm');
    expect(apiExecuteDataMigrate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('sql-data-migrate-safe-confirm-apply'));
    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
  });
});

describe('Data migrate sequence resync', () => {
  const serialUsers: TableSchema = {
    ...users,
    columns: [
      { name: 'id', type: 'integer', nullable: false, primaryKey: true, defaultValue: "nextval('users_id_seq'::regclass)" },
      { name: 'name', type: 'text', nullable: true, primaryKey: false },
    ],
  };
  const original = { ...editorState };
  afterEach(() => {
    Object.assign(editorState, original);
  });

  it('asks the server to advance the sequence behind a SERIAL id the inserts write', async () => {
    editorState.schemaCache = { dest: { status: 'ready', tables: [serialUsers] } };
    apiExecuteDataMigrate.mockReset();
    apiExecuteDataMigrate.mockResolvedValue({
      results: [{ op: 'insert', key: 'id=2', status: 'SUCCESS' }],
      rolledBack: false,
      failCount: 0,
      warnings: ['Could not advance the sequence behind id: permission denied.'],
    });
    const { toast } = await import('@/platform/toastStore');
    vi.mocked(toast).mockClear();

    render(<Harness destDialect="postgres" />);
    // Preserve source SERIAL IDs so the inserts actually write `id` and need a sequence resync.
    fireEvent.click(screen.getByTestId('sql-data-migrate-identity-0'));
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));

    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
    expect(apiExecuteDataMigrate.mock.calls[0]![2]).toMatchObject({
      sequenceResync: { table: 'users', columns: ['id'] },
    });
    // What the server could not do reaches the user.
    await waitFor(() =>
      expect(vi.mocked(toast).mock.calls.map((c) => c[0].body)).toContainEqual(
        expect.stringMatching(/permission denied/)
      )
    );
  });

  it('says when the destination will renumber a key, until Include identity is on', () => {
    editorState.schemaCache = { dest: { status: 'ready', tables: [serialUsers] } };
    render(<Harness destDialect="postgres" />);
    expect(screen.getByTestId('sql-data-migrate-renumber-0').textContent).toContain('new id');
    fireEvent.click(screen.getByTestId('sql-data-migrate-identity-0'));
    expect(screen.queryByTestId('sql-data-migrate-renumber-0')).toBeNull();
  });

  it('sends nothing when no insert writes a sequence-backed column', async () => {
    editorState.schemaCache = { dest: { status: 'ready', tables: [users] } };
    apiExecuteDataMigrate.mockReset();
    apiExecuteDataMigrate.mockResolvedValue({ results: [], rolledBack: false, failCount: 0 });
    render(<Harness destDialect="postgres" />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));
    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
    expect(apiExecuteDataMigrate.mock.calls[0]![2].sequenceResync).toBeUndefined();
  });
});

describe('Data migrate into ClickHouse', () => {
  const original = { ...editorState };
  afterEach(() => {
    Object.assign(editorState, original);
  });

  /** id 1 differs (edit), 2 is source-only (add), 3 is destination-only (delete). */
  function ChHarness() {
    const [keyNames, setKeyNames] = useState(['id']);
    const [synced, setSynced] = useState<Set<string>>(new Set());
    const [ops, setOps] = useState({ insert: true, update: true, delete: true });
    return (
      <DataMigrateBar
        statementIndex={0}
        source={grid('src', 'clickhouse', [
          [1, 'a2'],
          [2, 'b'],
        ])}
        dest={grid('dest', 'clickhouse', [
          [1, 'a'],
          [3, 'c'],
        ])}
        keyNames={keyNames}
        onKeyNamesChange={setKeyNames}
        selectedSyncKeys={synced}
        onSelectedSyncKeysChange={setSynced}
        opsEnabled={ops}
        onOpsEnabledChange={setOps}
      />
    );
  }

  it('turns Edit and Delete off with the reason, and applies Add', async () => {
    // Every Apply was refused with "2 column(s) not in the destination table"
    // (the check read row-editing columns, empty on ClickHouse), and Edit or
    // Delete with a misleading "need a unique key". ClickHouse changes rows by
    // mutation, which Fox deliberately does not do row by row.
    editorState.schemaCache = { dest: { status: 'ready', tables: [users] } };
    apiExecuteDataMigrate.mockReset();
    apiExecuteDataMigrate.mockImplementation(async (_t: unknown, ops: Array<{ op: string; key: string }>) => ({
      results: ops.map((o) => ({ op: o.op, key: o.key, status: 'SUCCESS' })),
      rolledBack: false,
      failCount: 0,
    }));
    render(<ChHarness />);

    for (const op of ['update', 'delete']) {
      const box = screen.getByTestId(`sql-data-migrate-${op}-0`) as HTMLInputElement;
      expect(box.checked, op).toBe(false);
      expect(box.disabled, op).toBe(true);
      expect(box.closest('label')!.getAttribute('title')).toMatch(/mutations/);
    }
    expect(screen.getByTestId('sql-data-migrate-row-edit-off-0').textContent).toMatch(/Add only/);

    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));
    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
    const sent = apiExecuteDataMigrate.mock.calls[0]![1] as Array<{ op: string; sql: string }>;
    expect(sent.map((o) => o.op)).toEqual(['insert']);
  });
});

/**
 * Oracle "Migrate fails on DATE" (2026-12-07): Fox reads Oracle DATE /
 * TIMESTAMP as `2024-01-15 10:20:30` and leaves the session's NLS date format
 * alone, so the statements Apply sends must name the format themselves.
 */
describe('Data migrate into Oracle', () => {
  const original = { ...editorState };
  afterEach(() => {
    Object.assign(editorState, original);
  });

  const emp: TableSchema = {
    name: 'EMP',
    objectType: 'TABLE',
    columns: [
      { name: 'ID', type: 'NUMBER(10)', nullable: false, primaryKey: true },
      { name: 'HIRED', type: 'DATE', nullable: true, primaryKey: false },
      { name: 'SEEN', type: 'TIMESTAMP(6)', nullable: true, primaryKey: false },
    ],
    indices: [],
    foreignKeys: [],
    primaryKey: { columns: ['ID'] },
  };
  const oraGrid = (connectionId: string, rows: unknown[][]): DataMigrateGrid => ({
    connectionId,
    dialect: 'oracle',
    label: connectionId,
    columns: ['ID', 'HIRED', 'SEEN'],
    rows,
    statementSql: 'SELECT ID, HIRED, SEEN FROM EMP',
  });

  function OraHarness() {
    const [keyNames, setKeyNames] = useState(['ID']);
    const [synced, setSynced] = useState<Set<string>>(new Set());
    return (
      <DataMigrateBar
        statementIndex={0}
        source={oraGrid('src', [
          [1, '2024-02-01 08:00:00', '2024-02-01 08:00:00.5'],
          [2, '2024-03-01 00:00:00', '2024-03-01 09:30:00'],
        ])}
        dest={oraGrid('dest', [[1, '2024-01-15 00:00:00', '2024-01-15 10:20:30.123']])}
        keyNames={keyNames}
        onKeyNamesChange={setKeyNames}
        selectedSyncKeys={synced}
        onSelectedSyncKeysChange={setSynced}
      />
    );
  }

  it('writes DATE through TO_DATE and TIMESTAMP through TO_TIMESTAMP', async () => {
    editorState.schemaCache = { dest: { status: 'ready', tables: [emp] } };
    apiExecuteDataMigrate.mockReset();
    apiExecuteDataMigrate.mockImplementation(async (_t: unknown, ops: Array<{ op: string; key: string }>) => ({
      results: ops.map((o) => ({ op: o.op, key: o.key, status: 'SUCCESS' })),
      rolledBack: false,
      failCount: 0,
    }));
    render(<OraHarness />);
    fireEvent.click(screen.getByTestId('sql-data-migrate-apply-0'));
    await waitFor(() => expect(apiExecuteDataMigrate).toHaveBeenCalledTimes(1));
    const sent = apiExecuteDataMigrate.mock.calls[0]![1] as Array<{ op: string; sql: string }>;
    expect(sent.map((o) => o.op).sort()).toEqual(['insert', 'update']);
    for (const o of sent) {
      expect(o.sql, o.op).toContain("TO_DATE(:");
      expect(o.sql, o.op).toContain("'YYYY-MM-DD HH24:MI:SS')");
      expect(o.sql, o.op).toContain("TO_TIMESTAMP(:");
    }
  });
});
