/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * How the table blueprint tests drive the modal: by the same test ids the
 * browser suites use. A test file declares the `vi.mock`s itself (they are
 * hoisted per file) and takes everything else from here.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TableBlueprintModal } from '../TableBlueprintModal';
import { editorState, insertAtCursor, ordersTable } from './blueprintFakes';

export const ALL_DIALECTS = [
  'postgres',
  'mysql',
  'mariadb',
  'tidb',
  'sqlite',
  'duckdb',
  'sqlserver',
  'azuresql',
  'oracle',
  'db2',
  'redshift',
  'cockroachdb',
  'yugabytedb',
  'clickhouse',
] as const;

export function openEdit(dialect: string, onClose: () => void = () => undefined) {
  const table = editorState.schemaCache.c1?.tables.find((t) => t.name === 'orders') ?? ordersTable();
  return render(
    React.createElement(TableBlueprintModal, { connectionId: 'c1', dialect, table, onClose })
  );
}

export function openCreate(dialect: string, onClose: () => void = () => undefined) {
  return render(
    React.createElement(TableBlueprintModal, {
      connectionId: 'c1',
      dialect,
      table: null,
      mode: 'create',
      onClose,
    })
  );
}

export const byId = (id: string) => screen.getByTestId(id);
export const maybe = (id: string) => screen.queryByTestId(id);
export const click = (id: string) => fireEvent.click(byId(id));
export const type = (id: string, value: string) =>
  fireEvent.change(byId(id), { target: { value } });

/** What Insert SQL would put in the editor right now; '' while it is disabled. */
export function insertedSql(): string {
  const button = byId('blueprint-insert-sql') as HTMLButtonElement;
  if (button.disabled) return '';
  insertAtCursor.mockClear();
  fireEvent.click(button);
  return String(insertAtCursor.mock.calls[0]?.[0] ?? '');
}

export function addColumn(name: string, columnType?: string): void {
  click('blueprint-add-column');
  type('blueprint-column-name', name);
  if (columnType) customType(columnType);
  click('blueprint-column-save');
}

/** Choose "Custom…" and type a type the dialect's list may not offer. */
export function customType(value: string): void {
  type('blueprint-type-select', '__custom__');
  type('blueprint-type-custom', value);
}

/**
 * Pick a referenced table the way typing into the autocomplete does.
 */
export async function pickRefTable(name: string): Promise<void> {
  type('blueprint-fk-ref-table', name);
  await waitFor(() => {
    if ((byId('blueprint-fk-ref-table') as HTMLInputElement).value !== name) throw new Error('wait');
  });
}
