/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The SQL the table blueprint writes, per dialect, for each kind of change.
 *
 * Each dialect's statements are a file under `__snapshots__/sql/`, so a change
 * to what the modal emits shows up as a readable SQL diff.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent } from '@testing-library/react';
import {
  addColumn,
  ALL_DIALECTS,
  byId,
  click,
  customType,
  insertedSql,
  maybe,
  openCreate,
  openEdit,
  pickRefTable,
  type,
} from './blueprintTestkit';
import { executeSql, resetFakes, syncState } from './blueprintFakes';

vi.mock('@/features/sql-editor/state/useSqlEditorStore', async () => (await import('./blueprintFakes')).moduleFakes.editorStore);
vi.mock('@/features/compare', async () => (await import('./blueprintFakes')).moduleFakes.compare);
vi.mock('@/shared/api/sqlApi', async () => (await import('./blueprintFakes')).moduleFakes.sqlApi);
vi.mock('@/features/sql-editor/lib/sqlEditorBridge', async () => (await import('./blueprintFakes')).moduleFakes.bridge);
vi.mock('@/shared/api/schemaApi', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchIndexFragmentation: (await import('./blueprintFakes')).fetchIndexFragmentation,
}));

beforeEach(resetFakes);

/** Run one change on a freshly opened modal and report the SQL it produces. */
async function sqlFor(
  open: () => unknown,
  change: () => unknown
): Promise<string> {
  open();
  await change();
  const sql = insertedSql().trimEnd();
  const error = maybe('blueprint-error')?.textContent;
  cleanup();
  return error ? `error: ${error}` : sql || '(nothing)';
}

async function scenarios(dialect: string): Promise<string> {
  const edit = (change: () => unknown) => sqlFor(() => openEdit(dialect), change);
  const create = (change: () => unknown) => sqlFor(() => openCreate(dialect), change);
  const has = (id: string) => !!maybe(id);

  const out: [string, string][] = [];
  const record = (name: string, sql: string) => out.push([name, sql]);

  record('add column', await edit(() => addColumn('nickname')));
  record(
    'add column with default, NOT NULL and UNIQUE',
    await edit(() => {
      click('blueprint-add-column');
      type('blueprint-column-name', 'qty');
      type('blueprint-type-select', '__custom__');
      type('blueprint-type-custom', 'integer');
      type('blueprint-column-default', '0');
      click('blueprint-column-nullable');
      if (has('blueprint-unique')) click('blueprint-unique');
      click('blueprint-column-save');
    })
  );
  record(
    'add auto-increment column',
    await edit(() => {
      click('blueprint-add-column');
      type('blueprint-column-name', 'seq');
      customType('bigint');
      click('blueprint-column-identity');
      click('blueprint-column-save');
    })
  );
  record('drop column', await edit(() => click('blueprint-column-drop-note')));
  record(
    'alter column type, nullability and default',
    await edit(() => {
      click('blueprint-column-edit-status');
      customType('varchar(80)');
      click('blueprint-column-nullable');
      type('blueprint-column-default', "'open'");
      click('blueprint-column-save');
    })
  );
  record(
    'rename a column added in this session',
    await edit(() => {
      addColumn('tmp');
      click('blueprint-column-edit-tmp');
      type('blueprint-column-name', 'renamed');
      click('blueprint-column-save');
    })
  );
  record(
    'composite primary key, reordered',
    await edit(() => {
      click('blueprint-pk-column-customer_id');
      click('blueprint-pk-column-up-customer_id');
    })
  );
  record('remove primary key', await edit(() => click('blueprint-pk-column-id')));

  record(
    'add index',
    await edit(() => {
      if (!has('blueprint-add-index')) return;
      click('blueprint-add-index');
      click('blueprint-index-column-customer_id');
      if (has('blueprint-index-column-order-customer_id')) {
        click('blueprint-index-column-order-customer_id');
      }
      click('blueprint-index-column-earlier-customer_id');
      type('blueprint-index-name', 'ix_new');
      click('blueprint-index-save');
    })
  );
  record(
    'add unique filtered index',
    await edit(() => {
      if (!has('blueprint-add-index')) return;
      click('blueprint-add-index');
      type('blueprint-index-name', 'ux_new');
      if (has('blueprint-index-unique')) click('blueprint-index-unique');
      if (has('blueprint-index-where')) type('blueprint-index-where', 'id > 0');
      click('blueprint-index-save');
    })
  );
  record(
    'drop index and unique constraint',
    await edit(() => {
      for (const name of ['ix_orders_status', 'ux_orders_ref']) {
        if (has(`blueprint-index-drop-${name}`)) click(`blueprint-index-drop-${name}`);
      }
    })
  );
  record(
    'replace an existing index',
    await edit(() => {
      if (!has('blueprint-index-edit-ix_orders_status')) return;
      click('blueprint-index-edit-ix_orders_status');
      click('blueprint-index-column-id');
      if (has('blueprint-index-confirm-no-filter')) click('blueprint-index-confirm-no-filter');
      click('blueprint-index-save');
    })
  );

  record(
    'add foreign key with actions',
    await edit(async () => {
      if (!has('blueprint-add-fk')) return;
      click('blueprint-add-fk');
      click('blueprint-fk-column-id');
      click('blueprint-fk-column-customer_id');
      await pickRefTable('customers');
      if (has('blueprint-fk-on-delete')) {
        type('blueprint-fk-on-delete', 'CASCADE');
        type('blueprint-fk-on-update', 'SET NULL');
      }
      click('blueprint-fk-save');
    })
  );
  record(
    'drop foreign key',
    await edit(() => click('blueprint-fk-drop-fk_orders_customer'))
  );
  record(
    'add trigger',
    await edit(() => {
      click('blueprint-add-trigger');
      type('blueprint-trigger-definition', 'BEGIN SELECT 1; END');
      click('blueprint-trigger-save');
    })
  );
  record('drop trigger', await edit(() => click('blueprint-trigger-drop-trg_orders_audit')));

  record(
    'create table with key, foreign key, index and trigger',
    await create(async () => {
      type('blueprint-table-name', 'shipments');
      addColumn('id', 'integer');
      addColumn('order_id', 'integer');
      click('blueprint-pk-column-id');
      if (has('blueprint-add-fk')) {
        click('blueprint-add-fk');
        click('blueprint-fk-column-id');
        click('blueprint-fk-column-order_id');
        await pickRefTable('orders');
        click('blueprint-fk-save');
      }
      if (has('blueprint-add-index')) {
        click('blueprint-add-index');
        click('blueprint-index-save');
      }
      click('blueprint-add-trigger');
      type('blueprint-trigger-definition', 'BEGIN SELECT 1; END');
      click('blueprint-trigger-save');
    })
  );

  openEdit(dialect);
  click('blueprint-drop-table');
  executeSql.mockClear();
  click('sql-write-confirm-btn');
  record('drop table', String((executeSql.mock.calls.at(-1)?.[1] as string[] | undefined)?.join('\n')));
  cleanup();

  return out.map(([name, sql]) => `-- ## ${name}\n${sql}\n`).join('\n');
}

describe('table blueprint SQL', () => {
  // A dialect mounts the modal once per change; a busy machine is slow at it.
  const SLOW = 120_000;

  it.each(ALL_DIALECTS)(
    'writes the same statements on %s',
    async (dialect) => {
      await expect(await scenarios(dialect)).toMatchFileSnapshot(`./__snapshots__/sql/${dialect}.sql`);
    },
    SLOW
  );

  it.each(['postgres', 'mysql', 'sqlserver', 'db2'])(
    'qualifies names with the connection schema on %s',
    async (dialect) => {
      syncState.connections = [{ id: 'c1', schema: 'app' }];
      await expect(await scenarios(dialect)).toMatchFileSnapshot(
        `./__snapshots__/sql/${dialect}.schema.sql`
      );
    },
    SLOW
  );

  it('shows the pending statements under the form', () => {
    openEdit('postgres');
    expect(byId('table-blueprint-modal').textContent).toContain('No pending changes');
    addColumn('nickname');
    const sql = insertedSql().trimEnd();
    expect(sql).not.toBe('');
    expect(byId('table-blueprint-modal').textContent).toContain(sql);
  });

  it('asks a new table for a name and a column', () => {
    openCreate('postgres');
    const hint = 'Enter a table name and at least one column';
    expect(byId('table-blueprint-modal').textContent).toContain(hint);
    addColumn('id');
    expect(byId('table-blueprint-modal').textContent).toContain(hint);
    fireEvent.change(byId('blueprint-table-name'), { target: { value: 't' } });
    expect(byId('table-blueprint-modal').textContent).not.toContain(hint);
  });
});
