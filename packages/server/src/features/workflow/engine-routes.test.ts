/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What SQL a workflow document runs through each saved connection: the input
 * to "may the person saving or running it run that SQL themselves".
 */
import { describe, expect, it } from 'vitest';
import { sqlUseIn } from './engine-routes';

const doc = (pipes: unknown[], triggers: unknown[] = []) => ({
  id: 'wf',
  pipelines: [{ id: 'main', pipes, edges: [] }],
  triggers,
});

describe('sqlUseIn', () => {
  it('collects each SQL step’s statements under the saved connection it runs through', () => {
    const uses = sqlUseIn(
      doc([
        { id: 'q', type: 'source.db.sql', credentialId: 'foxschema-conn-a', config: { sql: 'SELECT 1' } },
        { id: 'w', type: 'sink.db.sql', config: { connectionId: 'foxschema-conn-a', mode: 'statement', sql: 'DELETE FROM t' } },
        { id: 'l', type: 'transform.db.lookup', config: { connectionId: 'conn-b', sql: 'SELECT name FROM u' } },
      ]),
    );
    expect(uses.get('conn-a')).toEqual({ statements: ['SELECT 1', 'DELETE FROM t'], kinds: [], autoTable: false });
    expect(uses.get('conn-b')).toEqual({ statements: ['SELECT name FROM u'], kinds: [], autoTable: false });
  });

  it('counts an insert sink as a data change that may create its table', () => {
    const uses = sqlUseIn(
      doc([
        { id: 'i', type: 'sink.db.sql', credentialId: 'foxschema-conn-a', config: { table: 'orders' } },
        { id: 'p', type: 'sink.postgres', credentialId: 'foxschema-conn-b', config: { table: 'orders' } },
      ]),
    );
    expect(uses.get('conn-a')).toEqual({ statements: [], kinds: ['dml'], autoTable: true });
    expect(uses.get('conn-b')).toEqual({ statements: [], kinds: ['dml', 'ddl'], autoTable: false });
  });

  // Raw SQL conditions in a step's config are text the database runs: read
  // each on its own, so a caller who may only change data cannot hide more
  // in an upsert condition or a table source's where clause.
  it('reads an upsert condition and a table source’s where clause as SQL', () => {
    const uses = sqlUseIn(
      doc([
        {
          id: 'u',
          type: 'sink.db.sql',
          credentialId: 'foxschema-conn-a',
          config: { table: 'orders', upsertKey: 'id', upsertCondition: 'pg_terminate_backend(1) IS NOT NULL' },
        },
        { id: 'p', type: 'source.db.postgres', credentialId: 'foxschema-conn-b', config: { table: 't', keyColumn: 'id', where: 'id > 0) ; DROP TABLE t; --' } },
        { id: 'm', type: 'source.db.mysql', credentialId: 'foxschema-conn-c', config: { table: 't', keyColumn: 'id' } },
      ]),
    );
    expect(uses.get('conn-a')).toEqual({
      statements: ['SELECT 1 WHERE (pg_terminate_backend(1) IS NOT NULL)'],
      kinds: ['dml'],
      autoTable: true,
    });
    expect(uses.get('conn-b')?.statements).toEqual(['SELECT 1 WHERE (id > 0) ; DROP TABLE t; --)']);
    // A table source with no condition still reads.
    expect(uses.get('conn-c')?.statements).toEqual(['SELECT 1']);
  });

  it('includes a SQL schedule’s script', () => {
    const uses = sqlUseIn(
      doc([], [
        { id: 'c', kind: 'cron', executionType: 'sql', sql: { credentialId: 'foxschema-conn-c', script: 'UPDATE t SET x = 1' } },
      ]),
    );
    expect(uses.get('conn-c')).toEqual({ statements: ['UPDATE t SET x = 1'], kinds: [], autoTable: false });
  });

  it('finds the workflow inside an import package', () => {
    const uses = sqlUseIn({
      package: {
        format: 'foxflow.workflow',
        workflow: doc([{ id: 'q', type: 'source.db.sql', credentialId: 'foxschema-conn-a', config: { sql: 'TRUNCATE t' } }]),
      },
    });
    expect(uses.get('conn-a')?.statements).toEqual(['TRUNCATE t']);
  });

  it('ignores steps that run no SQL through a saved connection', () => {
    const uses = sqlUseIn(
      doc([
        { id: 'h', type: 'source.http', credentialId: 'api-key', config: { sql: 'DROP TABLE t' } },
        { id: 'c', type: 'source.foxschema.compare', config: { sourceConnectionId: 'conn-a', targetConnectionId: 'conn-b' } },
      ]),
    );
    expect([...uses.keys()]).toEqual([]);
  });
});
