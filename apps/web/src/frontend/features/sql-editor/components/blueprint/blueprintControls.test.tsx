/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which controls the table blueprint offers, hides or disables, per dialect.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import {
  addColumn,
  ALL_DIALECTS,
  byId,
  click,
  customType,
  maybe,
  openCreate,
  openEdit,
  pickRefTable,
  type,
} from './blueprintTestkit';
import { resetFakes } from './blueprintFakes';

vi.mock('@/features/sql-editor/state/useSqlEditorStore', async () => (await import('./blueprintFakes')).moduleFakes.editorStore);
vi.mock('@/features/compare', async () => (await import('./blueprintFakes')).moduleFakes.compare);
vi.mock('@/shared/api/sqlApi', async () => (await import('./blueprintFakes')).moduleFakes.sqlApi);
vi.mock('@/features/sql-editor/lib/sqlEditorBridge', async () => (await import('./blueprintFakes')).moduleFakes.bridge);
vi.mock('@/shared/api/schemaApi', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchIndexFragmentation: (await import('./blueprintFakes')).fetchIndexFragmentation,
}));

beforeEach(resetFakes);

const values = (id: string) =>
  [...(byId(id) as HTMLSelectElement).options].map((o) => o.value).join('|');

/** One line per control the dialect changes. */
async function controlsOf(dialect: string): Promise<string[]> {
  const out: string[] = [];
  const flag = (label: string, id: string) => out.push(`${label}: ${maybe(id) ? 'yes' : 'no'}`);

  openEdit(dialect);
  click('blueprint-add-column');
  flag('column NOT NULL', 'blueprint-column-nullable');
  flag('column UNIQUE', 'blueprint-unique');
  customType('bigint');
  flag('column auto increment', 'blueprint-column-identity');
  click('blueprint-column-identity');
  out.push(
    `identity generations: ${maybe('blueprint-column-identity-generation') ? values('blueprint-column-identity-generation') : 'none'}`
  );
  out.push(`auto increment clause: ${byId('blueprint-auto-increment').textContent?.replace('Auto increment', '').trim()}`);
  click('blueprint-column-cancel');

  flag('add index', 'blueprint-add-index');
  flag('edit index', 'blueprint-index-edit-ix_orders_status');
  flag('drop index', 'blueprint-index-drop-ix_orders_status');
  flag('defragment index', 'blueprint-index-defrag-ix_orders_status');
  if (maybe('blueprint-add-index')) {
    click('blueprint-add-index');
    flag('index UNIQUE choice', 'blueprint-index-unique');
    flag('index column order', 'blueprint-index-column-order-id');
    flag('index WHERE', 'blueprint-index-where');
    click('blueprint-index-cancel');
    click('blueprint-index-edit-ix_orders_status');
    flag('index unknown filter warning', 'blueprint-index-confirm-no-filter');
    click('blueprint-index-cancel');
  }

  flag('add foreign key', 'blueprint-add-fk');
  if (maybe('blueprint-add-fk')) {
    click('blueprint-add-fk');
    flag('composite foreign key', 'blueprint-fk-column-up-id');
    out.push(
      `on delete: ${maybe('blueprint-fk-on-delete') ? values('blueprint-fk-on-delete') : 'none'}`
    );
    await pickRefTable('customers');
    click('blueprint-fk-cancel');
  }

  click('blueprint-add-trigger');
  out.push(`trigger timings: ${values('blueprint-trigger-timing')}`);
  out.push(`trigger events: ${values('blueprint-trigger-event')}`);
  out.push(
    `trigger placeholder: ${JSON.stringify((byId('blueprint-trigger-definition') as HTMLTextAreaElement).placeholder)}`
  );
  cleanup();
  return out;
}

describe('table blueprint controls', () => {
  it.each(ALL_DIALECTS)(
    'offers the same controls on %s',
    async (dialect) => {
      const text = `${(await controlsOf(dialect)).join('\n')}\n`;
      await expect(text).toMatchFileSnapshot(`./__snapshots__/controls/${dialect}.txt`);
    },
    60_000
  );

  it('does not let an existing column be renamed, but does a new one', () => {
    openEdit('postgres');
    click('blueprint-column-edit-status');
    expect((byId('blueprint-column-name') as HTMLInputElement).disabled).toBe(true);
    click('blueprint-column-cancel');
    addColumn('tmp');
    click('blueprint-column-edit-tmp');
    expect((byId('blueprint-column-name') as HTMLInputElement).disabled).toBe(false);
  });

  it('lets every column be renamed while creating a table', () => {
    openCreate('postgres');
    addColumn('id');
    click('blueprint-column-edit-id');
    expect((byId('blueprint-column-name') as HTMLInputElement).disabled).toBe(false);
  });

  it('disables key reordering at both ends', () => {
    openEdit('postgres');
    click('blueprint-pk-column-status');
    const disabled = (id: string) => (byId(id) as HTMLButtonElement).disabled;
    expect(disabled('blueprint-pk-column-up-id')).toBe(true);
    expect(disabled('blueprint-pk-column-down-id')).toBe(false);
    expect(disabled('blueprint-pk-column-up-status')).toBe(false);
    expect(disabled('blueprint-pk-column-down-status')).toBe(true);
  });

  it('disables Insert SQL and Apply until there is a change', () => {
    openEdit('postgres');
    expect((byId('blueprint-insert-sql') as HTMLButtonElement).disabled).toBe(true);
    expect((byId('blueprint-apply') as HTMLButtonElement).disabled).toBe(true);
    addColumn('nickname');
    expect((byId('blueprint-insert-sql') as HTMLButtonElement).disabled).toBe(false);
    expect((byId('blueprint-apply') as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers no Drop table, constraint drops or fragmentation while creating', () => {
    openCreate('postgres');
    expect(maybe('blueprint-drop-table')).toBeNull();
    expect(maybe('blueprint-refresh-frag')).toBeNull();
    expect(maybe('blueprint-frag-legend')).toBeNull();
    expect(maybe('blueprint-table-name')).not.toBeNull();
  });

  it('shows the parent columns to pick once a table is chosen', async () => {
    openEdit('postgres');
    click('blueprint-add-fk');
    expect(maybe('blueprint-fk-ref-column-code')).toBeNull();
    await pickRefTable('customers');
    expect(maybe('blueprint-fk-ref-column-code')).not.toBeNull();
    type('blueprint-fk-ref-table', 'nowhere');
    expect(byId('blueprint-fk-form').textContent).toContain('No columns cached for this table');
  });
});
