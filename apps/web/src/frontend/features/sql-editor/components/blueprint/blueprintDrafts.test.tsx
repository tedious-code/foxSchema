/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Building up and taking back pending changes in the table blueprint: what
 * each form refuses, and what undo and remove restore.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addColumn, byId, click, insertedSql, maybe, openCreate, openEdit, pickRefTable, type } from './blueprintTestkit';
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

const error = () => maybe('blueprint-error')?.textContent ?? null;
const text = (id: string) => byId(id).textContent ?? '';
const modal = () => text('table-blueprint-modal');
const value = (id: string) => (byId(id) as HTMLInputElement).value;
const checked = (id: string) => (byId(id) as HTMLInputElement).checked;

describe('columns', () => {
  it('requires a name and refuses a duplicate', () => {
    openEdit('postgres');
    click('blueprint-add-column');
    click('blueprint-column-save');
    expect(error()).toBe('Column name is required');
    type('blueprint-column-name', 'status');
    click('blueprint-column-save');
    expect(error()).toBe('Column "status" already exists');
    type('blueprint-column-name', 'nickname');
    click('blueprint-column-save');
    expect(error()).toBeNull();
    expect(maybe('blueprint-column-form')).toBeNull();
  });

  it('undoes a dropped column', () => {
    openEdit('postgres');
    click('blueprint-column-drop-note');
    expect(insertedSql()).toContain('DROP COLUMN');
    expect(maybe('blueprint-column-edit-note')).toBeNull();
    expect(maybe('blueprint-pk-column-note')).toBeNull();
    click('blueprint-column-undo-drop-note');
    expect(insertedSql()).toBe('');
  });

  it('removes a column added in this session outright', () => {
    openEdit('postgres');
    addColumn('tmp');
    click('blueprint-column-drop-tmp');
    expect(maybe('blueprint-column-undo-drop-tmp')).toBeNull();
    expect(maybe('blueprint-column-edit-tmp')).toBeNull();
    expect(insertedSql()).toBe('');
  });

  it('cancelling an edit leaves the column alone', () => {
    openEdit('postgres');
    click('blueprint-column-edit-status');
    type('blueprint-column-default', "'x'");
    click('blueprint-column-cancel');
    expect(insertedSql()).toBe('');
  });

  it('renaming a new key column keeps it in the key', () => {
    openCreate('postgres');
    addColumn('id', 'integer');
    click('blueprint-pk-column-id');
    click('blueprint-column-edit-id');
    type('blueprint-column-name', 'uid');
    click('blueprint-column-save');
    expect(modal()).toContain('PRIMARY KEY (uid)');
    expect(checked('blueprint-pk-column-uid')).toBe(true);
  });

  it('toggles auto increment on an integer column from the row', () => {
    openEdit('postgres');
    expect(maybe('blueprint-ai-status')).toBeNull();
    click('blueprint-ai-customer_id');
    expect(checked('blueprint-ai-customer_id')).toBe(true);
    expect(modal()).toContain('GENERATED ALWAYS AS IDENTITY');
    click('blueprint-ai-customer_id');
    expect(checked('blueprint-ai-customer_id')).toBe(false);
  });

  it('offers sizes for sized types and TRUE/FALSE for booleans', () => {
    openEdit('postgres');
    click('blueprint-add-column');
    type('blueprint-type-select', '__custom__');
    type('blueprint-type-custom', 'varchar(20)');
    type('blueprint-type-length', '64');
    expect(value('blueprint-type-custom')).toBe('varchar(64)');
    type('blueprint-type-custom', 'decimal(10,2)');
    type('blueprint-type-precision', '18');
    type('blueprint-type-scale', '4');
    expect(value('blueprint-type-custom')).toBe('decimal(18,4)');
    type('blueprint-type-custom', 'boolean');
    type('blueprint-bool-default', 'TRUE');
    expect(value('blueprint-bool-default')).toBe('TRUE');
    type('blueprint-type-custom', 'text');
    expect(value('blueprint-column-default')).toBe('');
  });
});

describe('indexes', () => {
  it('refuses an index with no column', () => {
    openEdit('postgres');
    click('blueprint-add-index');
    click('blueprint-index-column-id');
    click('blueprint-index-save');
    expect(error()).toBe('Pick at least one column for the index');
  });

  it('asks about an unknown WHERE filter before replacing an index', () => {
    openEdit('postgres');
    click('blueprint-index-edit-ix_orders_status');
    click('blueprint-index-save');
    expect(error()).toContain('Original WHERE filter is unknown');
    click('blueprint-index-confirm-no-filter');
    click('blueprint-index-save');
    expect(error()).toBeNull();
    expect(maybe('blueprint-index-row-ix_orders_status')).toBeNull();
    expect(modal()).toContain('replace');
  });

  it('suggests a name and follows the column list', () => {
    openEdit('postgres');
    click('blueprint-add-index');
    expect(value('blueprint-index-name')).toBe('ix_orders_id');
    type('blueprint-index-name', '');
    click('blueprint-index-column-status');
    // Named for the first column only.
    expect(value('blueprint-index-name')).toBe('ix_orders_id');
    click('blueprint-index-column-order-status');
    expect(text('blueprint-index-form')).toContain('(id ASC, status DESC)');
    click('blueprint-index-column-earlier-status');
    expect(text('blueprint-index-form')).toContain('(status DESC, id ASC)');
    click('blueprint-index-column-later-status');
    expect(text('blueprint-index-form')).toContain('(id ASC, status DESC)');
  });

  it('undoing the drop of a replaced index removes its replacement too', () => {
    openEdit('mysql');
    click('blueprint-index-edit-ix_orders_status');
    click('blueprint-index-save');
    expect(maybe('blueprint-pending-index-edit-ix_orders_status')).not.toBeNull();
    click('blueprint-index-undo-drop-ix_orders_status');
    expect(maybe('blueprint-pending-index-edit-ix_orders_status')).toBeNull();
    expect(maybe('blueprint-index-row-ix_orders_status')).not.toBeNull();
    expect(insertedSql()).toBe('');
  });

  it('removing a replacement restores the live index', () => {
    openEdit('mysql');
    click('blueprint-index-edit-ix_orders_status');
    click('blueprint-index-save');
    click('blueprint-pending-index-remove-ix_orders_status');
    expect(maybe('blueprint-index-row-ix_orders_status')).not.toBeNull();
    expect(insertedSql()).toBe('');
  });

  it('edits a pending index in place', () => {
    openEdit('postgres');
    click('blueprint-add-index');
    type('blueprint-index-name', 'ix_a');
    click('blueprint-index-save');
    click('blueprint-pending-index-edit-ix_a');
    expect(text('blueprint-index-save')).toBe('Save index');
    type('blueprint-index-name', 'ix_b');
    click('blueprint-index-save');
    expect(maybe('blueprint-pending-index-edit-ix_a')).toBeNull();
    expect(insertedSql()).toContain('ix_b');
    expect(insertedSql()).not.toContain('ix_a');
  });

  it('keeps the Undo rows when every index is dropped', () => {
    openEdit('postgres');
    click('blueprint-index-drop-ix_orders_status');
    click('blueprint-index-drop-ux_orders_ref');
    expect(modal()).not.toContain('No indexes');
    expect(insertedSql()).toContain('ix_orders_status');
    click('blueprint-index-undo-drop-ix_orders_status');
    click('blueprint-index-undo-drop-ux_orders_ref');
    expect(maybe('blueprint-index-drop-ix_orders_status')).not.toBeNull();
    expect(insertedSql()).toBe('');
  });

  it('collapses a long column list until asked', () => {
    openEdit('postgres');
    const cols = 'blueprint-index-cols-ux_orders_ref';
    expect(text(cols)).toContain('(customer_id, status, total, …)');
    click(`${cols}-toggle`);
    expect(text(cols)).toContain('(customer_id, status, total, note)');
    click(`${cols}-toggle`);
    expect(text(cols)).toContain('…');
  });
});

describe('foreign keys', () => {
  it('says what is missing', () => {
    openEdit('postgres');
    click('blueprint-add-fk');
    click('blueprint-fk-column-id');
    click('blueprint-fk-save');
    expect(error()).toBe('Pick at least one local column for the foreign key');
    click('blueprint-fk-column-id');
    click('blueprint-fk-save');
    expect(error()).toBe('Pick a referenced table');
    type('blueprint-fk-ref-table', 'nowhere');
    click('blueprint-fk-save');
    expect(error()).toBe('Pick referenced column(s)');
  });

  it('matches a composite parent key and reorders both sides together', async () => {
    openEdit('postgres');
    addColumn('country', 'char(2)');
    addColumn('code', 'integer');
    click('blueprint-add-fk');
    click('blueprint-fk-column-id');
    click('blueprint-fk-column-country');
    click('blueprint-fk-column-code');
    await pickRefTable('regions');
    expect(checked('blueprint-fk-ref-column-country')).toBe(true);
    expect(checked('blueprint-fk-ref-column-code')).toBe(true);
    click('blueprint-fk-column-up-code');
    click('blueprint-fk-save');
    expect(modal()).toContain('(code, country) → regions(code, country)');
  });

  it('refuses extra referenced columns when no name matches', async () => {
    openEdit('postgres');
    click('blueprint-add-fk');
    await pickRefTable('regions');
    click('blueprint-fk-ref-column-label');
    click('blueprint-fk-ref-column-code');
    click('blueprint-fk-save');
    expect(error()).toBe('Pick referenced column(s)');
  });

  it('replaces a mismatched selection with the name match when there is one', async () => {
    openEdit('postgres');
    click('blueprint-add-fk');
    await pickRefTable('customers');
    click('blueprint-fk-ref-column-code');
    click('blueprint-fk-ref-column-up-code');
    click('blueprint-fk-ref-column-down-code');
    click('blueprint-fk-save');
    expect(error()).toBeNull();
    expect(modal()).toContain('(id) → customers(id)');
  });

  it('removes a pending key and undoes a dropped one', async () => {
    openEdit('postgres');
    click('blueprint-add-fk');
    type('blueprint-fk-name', 'fk_new');
    await pickRefTable('customers');
    click('blueprint-fk-save');
    click('blueprint-fk-drop-fk_orders_customer');
    expect(insertedSql()).toContain('fk_orders_customer');
    click('blueprint-fk-undo-drop-fk_orders_customer');
    expect(insertedSql()).not.toContain('fk_orders_customer');
    click('blueprint-pending-fk-remove-fk_new');
    expect(insertedSql()).toBe('');
  });

  it('keeps the Undo row when the only key is dropped', () => {
    openEdit('postgres');
    click('blueprint-fk-drop-fk_orders_customer');
    expect(modal()).not.toContain('No foreign keys');
    expect(insertedSql()).toContain('fk_orders_customer');
    click('blueprint-fk-undo-drop-fk_orders_customer');
    expect(maybe('blueprint-fk-drop-fk_orders_customer')).not.toBeNull();
    expect(insertedSql()).toBe('');
  });
});

describe('triggers', () => {
  it('needs a real body', () => {
    openEdit('postgres');
    click('blueprint-add-trigger');
    expect(value('blueprint-trigger-name')).toBe('trg_orders_before_insert');
    click('blueprint-trigger-save');
    expect(error()).toBe('Trigger body is required');
    type(
      'blueprint-trigger-definition',
      (byId('blueprint-trigger-definition') as HTMLTextAreaElement).placeholder
    );
    click('blueprint-trigger-save');
    expect(error()).toBe('Replace the trigger body placeholder with real SQL');
  });

  it('removes a pending trigger, undoes a dropped one and shows a definition', () => {
    openEdit('postgres');
    click('blueprint-trigger-expand-trg_orders_audit');
    expect(modal()).toContain('BEGIN SELECT 1; END');
    click('blueprint-add-trigger');
    type('blueprint-trigger-name', 'trg_new');
    type('blueprint-trigger-timing', 'AFTER');
    type('blueprint-trigger-event', 'DELETE');
    type('blueprint-trigger-definition', 'EXECUTE FUNCTION f();');
    click('blueprint-trigger-save');
    click('blueprint-trigger-drop-trg_orders_audit');
    expect(insertedSql()).toContain('trg_orders_audit');
    click('blueprint-trigger-undo-drop-trg_orders_audit');
    expect(insertedSql()).not.toContain('trg_orders_audit');
    click('blueprint-pending-trigger-remove-trg_new');
    expect(insertedSql()).toBe('');
  });

  it('keeps the Undo row when the only trigger is dropped', () => {
    openEdit('postgres');
    click('blueprint-trigger-drop-trg_orders_audit');
    expect(modal()).not.toContain('No triggers');
    expect(insertedSql()).toContain('trg_orders_audit');
    click('blueprint-trigger-undo-drop-trg_orders_audit');
    expect(maybe('blueprint-trigger-drop-trg_orders_audit')).not.toBeNull();
    expect(insertedSql()).toBe('');
  });

  it('opening one add form closes the others', () => {
    openEdit('postgres');
    click('blueprint-add-index');
    click('blueprint-add-fk');
    expect(maybe('blueprint-index-form')).toBeNull();
    click('blueprint-add-trigger');
    expect(maybe('blueprint-fk-form')).toBeNull();
    click('blueprint-add-index');
    expect(maybe('blueprint-trigger-form')).toBeNull();
    click('blueprint-add-fk');
    click('blueprint-index-edit-ix_orders_status');
    expect(maybe('blueprint-fk-form')).toBeNull();
  });
});
