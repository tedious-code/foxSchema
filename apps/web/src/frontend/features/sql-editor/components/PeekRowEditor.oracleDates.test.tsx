/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The row form's Preview shows the statement Save runs. For Oracle DATE /
 * TIMESTAMP that statement binds through TO_DATE / TO_TIMESTAMP (rowDml), so
 * the preview must too — it was built without the column types and showed a
 * bare placeholder.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TableSchema } from '@/shared/lib/types';
import { PeekRowEditor } from './PeekRowEditor';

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

describe('PeekRowEditor preview · Oracle dates', () => {
  it('shows TO_DATE / TO_TIMESTAMP, as Save runs them', () => {
    render(
      <PeekRowEditor
        open
        mode="add"
        tableName="EMP"
        table={emp}
        columns={['ID', 'HIRED', 'SEEN']}
        dialect="oracle"
        draft={{ ID: '1', HIRED: '2024-01-15', SEEN: '2024-01-15 10:20:30.5' }}
        keyNames={['ID']}
        identityColumns={new Set()}
        onCancel={() => undefined}
        onSubmit={() => undefined}
      />
    );
    fireEvent.click(screen.getByTestId('peek-row-submit'));
    const sql = screen.getByTestId('peek-row-preview-sql').textContent ?? '';
    expect(sql).toContain("TO_DATE('2024-01-15', 'YYYY-MM-DD HH24:MI:SS')");
    expect(sql).toContain("TO_TIMESTAMP('2024-01-15 10:20:30.5', 'YYYY-MM-DD HH24:MI:SS.FF')");
  });
});
