/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Findings: what an alert says changed, and which comparisons are not to be
 * believed.
 */
import { describe, expect, it } from 'vitest';
import type { TableSchema } from '@foxschema/sql';
import { DriftReadError, findDrift, type SchemaSide } from './drift-changes';

const table = (name: string, columns: Array<[string, string, boolean?]>, over: Partial<TableSchema> = {}): TableSchema =>
  ({
    name,
    objectType: 'TABLE',
    columns: columns.map(([col, type, nullable = true]) => ({ name: col, type, nullable, defaultValue: null })),
    indices: [],
    foreignKeys: [],
    triggers: [],
    ...over,
  }) as unknown as TableSchema;
const routine = (name: string, definition?: string): TableSchema => table(name, [], { objectType: 'FUNCTION', definition } as never);
const side = (...tables: TableSchema[]): SchemaSide => ({ tables, dialect: 'postgres', schema: 'public' });

describe('findDrift', () => {
  it('describes a changed column with both values, the baseline first', async () => {
    const { found } = await findDrift(
      side(table('orders', [['total', 'numeric(12,2)', false]])),
      side(table('orders', [['total', 'numeric(10,2)', true]]))
    );
    expect(found[0]!.change).toEqual({
      status: 'MODIFIED',
      objectType: 'TABLE',
      name: 'orders',
      details: ['column total: numeric(10,2) → numeric(12,2), NULL → NOT NULL'],
    });
  });

  it('caps the details of one object', async () => {
    const cols = Array.from({ length: 30 }, (_, i): [string, string] => [`c${i}`, 'text']);
    const { found } = await findDrift(side(table('t', [['id', 'int'], ...cols])), side(table('t', [['id', 'int']])));
    expect(found[0]!.change.details).toHaveLength(21);
    expect(found[0]!.change.details.at(-1)).toBe('and 10 more');
  });

  it('gives the same change the same hash, and a further change another', async () => {
    const was = side(table('t', [['id', 'int']]));
    const hash = async (...cols: Array<[string, string]>) => (await findDrift(side(table('t', cols)), was)).found[0]!.hash;
    const once = await hash(['id', 'int'], ['a', 'text']);
    expect(await hash(['id', 'int'], ['a', 'text'])).toBe(once);
    expect(await hash(['id', 'int'], ['a', 'text'], ['b', 'text'])).not.toBe(once);
  });

  it.each([
    ['live', side(), side(table('t', [['id', 'int']]))],
    ['baseline', side(table('t', [['id', 'int']])), side()],
    ['both', side(), side()],
  ])('refuses to answer when nothing was read: %s', async (_which, live, baseline) => {
    await expect(findDrift(live, baseline)).rejects.toBeInstanceOf(DriftReadError);
  });

  it('refuses to answer when a definition could not be read', async () => {
    const full = side(routine('tax', 'CREATE FUNCTION tax() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql'));
    await expect(findDrift(side(routine('tax')), full)).rejects.toThrow(/could not read the definition of function tax/);
  });

  it('reports a definition somebody edited', async () => {
    const body = (n: number) => routine('tax', `CREATE FUNCTION tax() RETURNS int AS $$ SELECT ${n} $$ LANGUAGE sql`);
    const { found } = await findDrift(side(body(2)), side(body(1)));
    expect(found[0]!.change).toMatchObject({ name: 'tax', status: 'MODIFIED', details: ['definition changed'] });
  });
});
