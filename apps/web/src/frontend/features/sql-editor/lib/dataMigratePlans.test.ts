/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  buildDataMigratePlans,
  buildDestSnapshotJson,
  buildRestorePlansFromSnapshot,
  isUsableDataMigrateSnapshot,
  sequenceColumnsWritten,
  snapshotTargetConnectionId,
} from '@/features/sql-editor/lib/dataMigratePlans';
import type { ClassifiedRowDiff } from '@/features/sql-editor/lib/resultRowDiff';
import { DIALECT_MAP, identityInsertFor } from '@foxschema/ui-shared';

const DEST_CONN = 'conn-dest-b';

function snapshotFor(ops: ClassifiedRowDiff[], cols = ['id', 'name']) {
  return buildDestSnapshotJson({
    tableName: 'customers',
    dialect: 'sqlite',
    connectionId: DEST_CONN,
    destColumns: cols,
    sourceColumns: cols,
    keyNames: ['id'],
    includeIdentity: true,
    ops,
  });
}

describe('buildDataMigratePlans', () => {
  const cols = ['id', 'name'];
  const ops: ClassifiedRowDiff[] = [
    { op: 'insert', keyLabel: 'id=3', sourceRow: [3, 'New'] },
    {
      op: 'update',
      keyLabel: 'id=1',
      sourceRow: [1, 'Alice'],
      destRow: [1, 'Bob'],
    },
    { op: 'delete', keyLabel: 'id=4', destRow: [4, 'Gone'] },
  ];

  it('builds insert/update/delete plans for sqlite', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'customers',
      dialect: 'sqlite',
      sourceColumns: cols,
      destColumns: cols,
      keyNames: ['id'],
      ops,
      includeIdentity: true,
      identityColumns: new Set(['id']),
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(3);
    expect(plans[0]!.plan.kind).toBe('insert');
    expect(plans[0]!.plan.sql.toLowerCase()).toContain('insert into');
    expect(plans[1]!.plan.kind).toBe('update');
    expect(plans[1]!.plan.sql.toLowerCase()).toContain('update');
    expect(plans[2]!.plan.kind).toBe('delete');
    expect(plans[2]!.plan.sql.toLowerCase()).toContain('delete from');
  });

  it('snapshots dest rows for update/delete and source rows for insert', () => {
    const json = snapshotFor(ops);
    const parsed = JSON.parse(json) as {
      rows: Array<{ _op: string }>;
      includeIdentity: boolean;
      connectionId: string;
    };
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows.map((r) => r._op).sort()).toEqual(['delete', 'insert', 'update']);
    expect(parsed.includeIdentity).toBe(true);
    expect(parsed.connectionId).toBe(DEST_CONN);
  });

  it('omits identity columns from INSERT when includeIdentity is false', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'customers',
      dialect: 'sqlite',
      sourceColumns: cols,
      destColumns: cols,
      keyNames: ['id'],
      ops: [{ op: 'insert', keyLabel: 'id=3', sourceRow: [3, 'New'] }],
      includeIdentity: false,
      identityColumns: new Set(['id']),
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(1);
    const sql = plans[0]!.plan.sql.toLowerCase();
    expect(sql).toContain('insert');
    expect(sql).toContain('name');
    // Must not bind/preserve the source id when Include identity is off.
    expect(sql).not.toMatch(/\bid\b/);
    expect(plans[0]!.plan.params).toEqual(['New']);
  });

  it('omits ignored trigger columns from INSERT and UPDATE SQL', () => {
    const auditCols = ['id', 'name', 'createdAt', 'updatedBy'];
    const auditOps: ClassifiedRowDiff[] = [
      {
        op: 'insert',
        keyLabel: 'id=9',
        sourceRow: [9, 'New', '2020-01-01', 'src'],
      },
      {
        op: 'update',
        keyLabel: 'id=1',
        sourceRow: [1, 'Alice', '2020-01-01', 'src'],
        destRow: [1, 'Bob', '2024-01-01', 'dst'],
      },
    ];
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'customers',
      dialect: 'sqlite',
      sourceColumns: auditCols,
      destColumns: auditCols,
      keyNames: ['id'],
      ops: auditOps,
      includeIdentity: true,
      identityColumns: new Set(['id']),
      ignoreColumns: ['createdAt', 'updatedBy'],
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(2);
    const insertSql = plans[0]!.plan.sql.toLowerCase();
    const updateSql = plans[1]!.plan.sql.toLowerCase();
    expect(insertSql).not.toContain('createdat');
    expect(insertSql).not.toContain('updatedby');
    expect(updateSql).not.toContain('createdat');
    expect(updateSql).not.toContain('updatedby');
    expect(insertSql).toContain('name');
    expect(updateSql).toContain('name');
  });
});

describe('buildRestorePlansFromSnapshot', () => {
  const cols = ['id', 'name'];
  const ops: ClassifiedRowDiff[] = [
    { op: 'insert', keyLabel: 'id=3', sourceRow: [3, 'New'] },
    {
      op: 'update',
      keyLabel: 'id=1',
      sourceRow: [1, 'Alice'],
      destRow: [1, 'Bob'],
    },
    { op: 'delete', keyLabel: 'id=4', destRow: [4, 'Gone'] },
  ];

  it('reverses successful insert/update/delete from Backup', () => {
    const snapshotJson = snapshotFor(ops);
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson,
      successfulOps: [
        { op: 'insert', key: 'id=3' },
        { op: 'update', key: 'id=1' },
        { op: 'delete', key: 'id=4' },
      ],
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(3);
    // Reverse order: delete→insert, update→update, insert→delete
    expect(plans.map((p) => p.op)).toEqual(['insert', 'update', 'delete']);
    expect(plans[0]!.plan.sql.toLowerCase()).toContain('insert');
    expect(plans[1]!.plan.sql.toLowerCase()).toContain('update');
    expect(plans[2]!.plan.sql.toLowerCase()).toContain('delete');
  });

  it('records the destination connection id for Restore binding', () => {
    const snapshotJson = snapshotFor(ops);
    expect(snapshotTargetConnectionId(snapshotJson)).toBe(DEST_CONN);
    expect(isUsableDataMigrateSnapshot(snapshotJson)).toBe(true);
  });

  it('rejects truncated / non-JSON History snapshots', () => {
    const bad = `${snapshotFor(ops).slice(0, 40)}\n… (truncated)`;
    expect(isUsableDataMigrateSnapshot(bad)).toBe(false);
    expect(snapshotTargetConnectionId(bad)).toBeUndefined();
  });

  it('skips insert restore when identity was not preserved', () => {
    const snapshotJson = buildDestSnapshotJson({
      tableName: 'customers',
      dialect: 'sqlite',
      connectionId: DEST_CONN,
      destColumns: cols,
      sourceColumns: cols,
      keyNames: ['id'],
      includeIdentity: false,
      ops: [{ op: 'insert', keyLabel: 'id=3', sourceRow: [3, 'New'] }],
    });
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson,
      successfulOps: [{ op: 'insert', key: 'id=3' }],
    });
    expect(plans).toHaveLength(0);
    expect(errors[0]).toMatch(/Include identity/i);
  });

  it('restores update to the pre-apply dest values', () => {
    const snapshotJson = snapshotFor([
      {
        op: 'update',
        keyLabel: 'id=1',
        sourceRow: [1, 'Alice'],
        destRow: [1, 'Bob'],
      },
    ]);
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson,
      successfulOps: [{ op: 'update', key: 'id=1' }],
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.op).toBe('update');
    // SET name back to Bob (pre-migrate dest), WHERE id = 1
    expect(plans[0]!.plan.params).toContain('Bob');
    expect(plans[0]!.plan.params).toContain(1);
    expect(plans[0]!.plan.sql.toLowerCase()).toMatch(/update.*set.*name/s);
  });

  it('re-inserts a deleted dest row on restore', () => {
    const snapshotJson = snapshotFor([
      { op: 'delete', keyLabel: 'id=4', destRow: [4, 'Gone'] },
    ]);
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson,
      successfulOps: [{ op: 'delete', key: 'id=4' }],
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.op).toBe('insert');
    expect(plans[0]!.plan.params).toEqual([4, 'Gone']);
  });

  it('ignores FAILED ops and reports missing snapshot rows', () => {
    const snapshotJson = snapshotFor([
      { op: 'delete', keyLabel: 'id=4', destRow: [4, 'Gone'] },
    ]);
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson,
      successfulOps: [
        { op: 'delete', key: 'id=4' },
        { op: 'update', key: 'id=missing' },
      ],
    });
    expect(plans).toHaveLength(1);
    expect(errors.some((e) => /no snapshot row/i.test(e))).toBe(true);
  });

  it('accepts legacy snapshots that only stored update/delete rows', () => {
    const legacy = JSON.stringify({
      columns: cols,
      rows: [{ _op: 'delete', _key: 'id=4', id: 4, name: 'Gone' }],
    });
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson: legacy,
      successfulOps: [{ op: 'delete', key: 'id=4' }],
      tableName: 'customers',
      dialect: 'sqlite',
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.op).toBe('insert');
    expect(snapshotTargetConnectionId(legacy)).toBeUndefined();
  });
});

describe('data migrate across every dialect', () => {
  // Data migrate always writes to the destination, so the destination dialect
  // decides everything: quoting, placeholders and what has to happen for an
  // explicit identity value to be accepted. These run the same rows against
  // every registered dialect so a new one cannot be added without an answer.
  const cols = ['id', 'name'];
  const ops: ClassifiedRowDiff[] = [
    { op: 'insert', keyLabel: 'id=3', sourceRow: [3, 'New'] },
    { op: 'update', keyLabel: 'id=1', sourceRow: [1, 'Alice'], destRow: [1, 'Bob'] },
    { op: 'delete', keyLabel: 'id=4', destRow: [4, 'Gone'] },
  ];

  const build = (dialect: string, includeIdentity: boolean, generation?: string) =>
    buildDataMigratePlans({
      tableName: 'customers',
      dialect,
      sourceColumns: cols,
      destColumns: cols,
      keyNames: ['id'],
      ops,
      includeIdentity,
      identityColumns: new Set(['id']),
      identityGeneration: generation,
    });

  const DIALECTS = Object.keys(DIALECT_MAP);

  it('has more than one dialect to check', () => {
    // Guards the it.each blocks below from silently checking nothing.
    expect(DIALECTS.length).toBeGreaterThanOrEqual(14);
  });

  it.each(DIALECTS)('%s builds all three ops with values bound', (dialect) => {
    const { plans, errors } = build(dialect, false);
    expect(errors, dialect).toEqual([]);
    expect(plans.map((p) => p.op), dialect).toEqual(['insert', 'update', 'delete']);
    for (const { plan } of plans) {
      // A row value reaching the statement as text would be an injection, and
      // would also break on any value containing a quote.
      expect(plan.sql, `${dialect} ${plan.kind}`).not.toContain("'Alice'");
      expect(plan.params.length, `${dialect} ${plan.kind}`).toBeGreaterThan(0);
    }
  });

  it.each(DIALECTS)('%s omits the identity column when identity is off', (dialect) => {
    const insert = build(dialect, false).plans.find((p) => p.op === 'insert')!;
    // The destination assigns the id, so the column must not be named at all —
    // sending it would preserve source ids against what the switch says.
    expect(insert.plan.sql.toLowerCase(), dialect).not.toMatch(/\bid\b/);
    expect(insert.plan.params, dialect).toEqual(['New']);
  });

  it.each(DIALECTS)('%s writes the identity column when identity is on', (dialect) => {
    const insert = build(dialect, true, 'ALWAYS').plans.find((p) => p.op === 'insert')!;
    expect(insert.plan.params, dialect).toEqual([3, 'New']);
  });

  it.each(['postgres', 'cockroachdb', 'yugabytedb'])(
    '%s carries the overriding clause in the statement itself',
    (dialect) => {
      const insert = build(dialect, true, 'ALWAYS').plans.find((p) => p.op === 'insert')!;
      expect(insert.plan.sql).toContain('OVERRIDING SYSTEM VALUE');
    }
  );

  it.each(['sqlserver', 'azuresql'])(
    '%s leaves the statement plain — the session is what changes',
    (dialect) => {
      // SET IDENTITY_INSERT is issued by the server around the ops, not folded
      // into the INSERT. If it ever appeared here it would be rejected by
      // /data-migrate/execute, which admits DML only.
      const insert = build(dialect, true, 'ALWAYS').plans.find((p) => p.op === 'insert')!;
      expect(insert.plan.sql).not.toMatch(/IDENTITY_INSERT/i);
      expect(insert.plan.sql).not.toContain('OVERRIDING');
      expect(identityInsertFor(dialect, 'ALWAYS').kind).toBe('toggle');
    }
  );

  it.each(['mysql', 'mariadb', 'tidb', 'sqlite', 'clickhouse', 'duckdb'])(
    '%s needs no ceremony at all',
    (dialect) => {
      const insert = build(dialect, true, 'ALWAYS').plans.find((p) => p.op === 'insert')!;
      expect(insert.plan.sql).not.toContain('OVERRIDING');
      expect(identityInsertFor(dialect, 'ALWAYS').kind).toBe('native');
    }
  );

  it.each(['db2', 'oracle', 'redshift'])(
    '%s cannot take an explicit identity value, and says why',
    (dialect) => {
      const support = identityInsertFor(dialect, 'ALWAYS');
      expect(support.kind).toBe('unsupported');
      // Shown to the user instead of a driver code, so it has to name a way out.
      expect(support.reason).toBeTruthy();
    }
  );

  it('treats a BY DEFAULT column as plain everywhere that has the concept', () => {
    for (const dialect of ['postgres', 'oracle', 'db2', 'cockroachdb', 'yugabytedb']) {
      expect(identityInsertFor(dialect, 'BY DEFAULT').kind, dialect).toBe('native');
    }
    const insert = build('postgres', true, 'BY DEFAULT').plans.find((p) => p.op === 'insert')!;
    expect(insert.plan.sql).not.toContain('OVERRIDING SYSTEM VALUE');
  });

  it('quotes and binds for the destination, not the source, across dialects', () => {
    // A cross-dialect migrate reads from one engine and writes to another. The
    // statements run on the destination, so both quoting and placeholder style
    // must be the destination's.
    const sqlserver = build('sqlserver', false).plans[0]!.plan.sql;
    expect(sqlserver).toContain('[customers]');
    // The SQL Server adapter binds @p0, @p1, …; a `?` there binds nothing.
    expect(sqlserver).toContain('@p0');

    const postgres = build('postgres', false).plans[0]!.plan.sql;
    expect(postgres).toContain('"customers"');
    expect(postgres).toContain('$1');

    const mysql = build('mysql', false).plans[0]!.plan.sql;
    expect(mysql).toContain('`customers`');

    const oracle = build('oracle', false).plans[0]!.plan.sql;
    expect(oracle).toContain('"customers"');
    expect(oracle).toContain(':1');
  });
});

describe('sequenceColumnsWritten', () => {
  const col = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    type: 'integer',
    nullable: false,
    primaryKey: name === 'id',
    ...extra,
  });

  it('names a SERIAL id the inserts write, though it is not an identity column', () => {
    // Postgres reports SERIAL as a nextval() default, not an identity, so the
    // id is written even with Include identity off and the sequence stays put.
    expect(
      sequenceColumnsWritten({
        tableColumns: [col('id', { defaultValue: "nextval('items_id_seq'::regclass)" }), col('name')],
        sourceColumns: ['id', 'name'],
        ignoreColumns: [],
        includeIdentity: false,
        identityColumns: new Set(),
      })
    ).toEqual(['id']);
  });

  it('names an identity column only when Include identity writes it', () => {
    const base = {
      tableColumns: [col('id', { identity: true, identityGeneration: 'BY DEFAULT' }), col('name')],
      sourceColumns: ['ID', 'name'],
      ignoreColumns: [],
      identityColumns: new Set(['id']),
    };
    expect(sequenceColumnsWritten({ ...base, includeIdentity: true })).toEqual(['id']);
    expect(sequenceColumnsWritten({ ...base, includeIdentity: false })).toEqual([]);
  });

  it('leaves out ignored columns, columns the source lacks, and plain columns', () => {
    expect(
      sequenceColumnsWritten({
        tableColumns: [
          col('id', { defaultValue: "nextval('a')" }),
          col('seq_no', { defaultValue: "nextval('b')" }),
          col('other', { defaultValue: "nextval('c')" }),
          col('name', { defaultValue: "'x'" }),
        ],
        sourceColumns: ['id', 'seq_no', 'name'],
        ignoreColumns: ['seq_no'],
        includeIdentity: false,
        identityColumns: new Set(),
      })
    ).toEqual(['id']);
  });
});

/**
 * 2026-12-07 (Oracle "Migrate fails on DATE"), second pass: Fox no longer sets
 * the session's NLS date format, so the plans say it — TO_DATE / TO_TIMESTAMP
 * around Oracle DATE / TIMESTAMP values, keys included, when the destination
 * column types are passed.
 */
describe('data migrate plans · Oracle dates', () => {
  const cols = ['ID', 'HIRED'];
  const columnTypes = [
    { name: 'ID', type: 'NUMBER(10)' },
    { name: 'HIRED', type: 'DATE' },
  ];
  const ops: ClassifiedRowDiff[] = [
    { op: 'insert', keyLabel: 'ID=3', sourceRow: [3, '2024-01-15 00:00:00'] },
    { op: 'update', keyLabel: 'ID=1', sourceRow: [1, '2024-02-01 08:00:00'], destRow: [1, '2024-01-15 00:00:00'] },
    { op: 'delete', keyLabel: 'ID=4', destRow: [4, '2024-03-01 00:00:00'] },
  ];

  it('wraps DATE values in TO_DATE on insert and update', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'EMP',
      dialect: 'oracle',
      sourceColumns: cols,
      destColumns: cols,
      keyNames: ['ID'],
      ops,
      includeIdentity: true,
      identityColumns: new Set(),
      columnTypes,
    });
    expect(errors).toEqual([]);
    expect(plans[0]!.plan.sql).toContain("TO_DATE(:2, 'YYYY-MM-DD HH24:MI:SS')");
    expect(plans[1]!.plan.sql).toContain(`"HIRED" = TO_DATE(:1, 'YYYY-MM-DD HH24:MI:SS')`);
  });

  it('wraps a DATE key when restoring from the snapshot', () => {
    const snapshotJson = buildDestSnapshotJson({
      tableName: 'EMP',
      dialect: 'oracle',
      connectionId: 'c1',
      destColumns: cols,
      sourceColumns: cols,
      keyNames: ['HIRED'],
      includeIdentity: true,
      ops: [{ op: 'update', keyLabel: 'HIRED=2024-01-15 00:00:00', sourceRow: [1, '2024-02-01 08:00:00'], destRow: [1, '2024-01-15 00:00:00'] }],
    });
    const { plans, errors } = buildRestorePlansFromSnapshot({
      snapshotJson,
      successfulOps: [{ op: 'update', key: 'HIRED=2024-01-15 00:00:00' }],
      columnTypes,
    });
    expect(errors).toEqual([]);
    expect(plans[0]!.plan.sql).toMatch(/WHERE "HIRED" = TO_DATE\(:\d+, 'YYYY-MM-DD HH24:MI:SS'\)/);
  });
});

describe('data migrate between engines', () => {
  const plan = (over: Partial<Parameters<typeof buildDataMigratePlans>[0]>) =>
    buildDataMigratePlans({
      tableName: 'people',
      dialect: 'oracle',
      sourceColumns: ['id', 'active'],
      destColumns: ['ID', 'ACTIVE'],
      keyNames: ['id'],
      ops: [],
      includeIdentity: true,
      identityColumns: new Set(),
      ...over,
    });

  it("writes the destination's spelling of the column names", () => {
    const { plans, errors } = plan({
      ops: [
        { op: 'insert', keyLabel: 'id=1', sourceRow: [1, 'y'] },
        { op: 'update', keyLabel: 'id=2', sourceRow: [2, 'y'], destRow: [2, 'n'] },
      ] as ClassifiedRowDiff[],
    });
    expect(errors).toEqual([]);
    expect(plans).toHaveLength(2);
    for (const { plan: p } of plans) {
      expect(p.sql).toContain('"ID"');
      expect(p.sql).toContain('"ACTIVE"');
      expect(p.sql).not.toMatch(/"id"|"active"/);
    }
  });

  it('takes the spelling from the table when the destination grid has no columns, and prefers an exact match', () => {
    const insert = [{ op: 'insert', keyLabel: 'id=1', sourceRow: [1, 'y'] }] as ClassifiedRowDiff[];
    expect(plan({ ops: insert, destColumns: [], columnTypes: [{ name: 'ID', type: 'NUMBER' }, { name: 'ACTIVE', type: 'CHAR' }] }).plans[0]!.plan.sql).toContain('"ACTIVE"');
    expect(plan({ ops: insert, destColumns: ['ID', 'id', 'active'] }).plans[0]!.plan.sql).toContain('"id"');
  });

  it('writes true and false as 1 and 0 on SQLite, which has no booleans', () => {
    const ops = [{ op: 'insert', keyLabel: 'id=1', sourceRow: [1, true] }] as ClassifiedRowDiff[];
    expect(plan({ dialect: 'sqlite', destColumns: ['id', 'active'], ops }).plans[0]!.plan.params).toEqual([1, 1]);
    expect(plan({ dialect: 'postgres', destColumns: ['id', 'active'], ops }).plans[0]!.plan.params).toEqual([1, true]);
  });
});

describe('data migrate plans · Include identity / IDs unchecked omits auto-generated IDs', () => {
  const ops: ClassifiedRowDiff[] = [
    { op: 'insert', keyLabel: 'id=10', sourceRow: [10, 'Alice'] },
  ];

  it('omits Postgres SERIAL (nextval default) id when includeIdentity is false', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'users',
      dialect: 'postgres',
      sourceColumns: ['id', 'name'],
      destColumns: ['id', 'name'],
      keyNames: ['id'],
      ops,
      includeIdentity: false,
      identityColumns: new Set(),
      columnTypes: [
        { name: 'id', type: 'integer', primaryKey: true, defaultValue: "nextval('users_id_seq'::regclass)" },
        { name: 'name', type: 'varchar(100)' },
      ],
    });
    expect(errors).toEqual([]);
    expect(plans[0]!.plan.sql).toBe('INSERT INTO "users" ("name") VALUES ($1)');
    expect(plans[0]!.plan.params).toEqual(['Alice']);
  });

  it('includes Postgres SERIAL id when includeIdentity is true', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'users',
      dialect: 'postgres',
      sourceColumns: ['id', 'name'],
      destColumns: ['id', 'name'],
      keyNames: ['id'],
      ops,
      includeIdentity: true,
      identityColumns: new Set(),
      columnTypes: [
        { name: 'id', type: 'integer', primaryKey: true, defaultValue: "nextval('users_id_seq'::regclass)" },
        { name: 'name', type: 'varchar(100)' },
      ],
    });
    expect(errors).toEqual([]);
    expect(plans[0]!.plan.sql).toBe('INSERT INTO "users" ("id", "name") VALUES ($1, $2)');
    expect(plans[0]!.plan.params).toEqual([10, 'Alice']);
  });

  it('omits CockroachDB unique_rowid() id when includeIdentity is false', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'users',
      dialect: 'cockroachdb',
      sourceColumns: ['id', 'name'],
      destColumns: ['id', 'name'],
      keyNames: ['id'],
      ops,
      includeIdentity: false,
      identityColumns: new Set(),
      columnTypes: [
        { name: 'id', type: 'bigint', primaryKey: true, defaultValue: 'unique_rowid()' },
        { name: 'name', type: 'varchar(100)' },
      ],
    });
    expect(errors).toEqual([]);
    expect(plans[0]!.plan.sql).toBe('INSERT INTO "users" ("name") VALUES ($1)');
    expect(plans[0]!.plan.params).toEqual(['Alice']);
  });

  it('omits SQLite single-column INTEGER PRIMARY KEY id when includeIdentity is false', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'users',
      dialect: 'sqlite',
      sourceColumns: ['id', 'name'],
      destColumns: ['id', 'name'],
      keyNames: ['id'],
      ops,
      includeIdentity: false,
      identityColumns: new Set(),
      columnTypes: [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'name', type: 'TEXT' },
      ],
    });
    expect(errors).toEqual([]);
    expect(plans[0]!.plan.sql).toBe('INSERT INTO "users" ("name") VALUES (?)');
    expect(plans[0]!.plan.params).toEqual(['Alice']);
  });

  it('keeps non-generated Postgres INT PRIMARY KEY when includeIdentity is false', () => {
    const { plans, errors } = buildDataMigratePlans({
      tableName: 'users',
      dialect: 'postgres',
      sourceColumns: ['id', 'name'],
      destColumns: ['id', 'name'],
      keyNames: ['id'],
      ops,
      includeIdentity: false,
      identityColumns: new Set(),
      columnTypes: [
        { name: 'id', type: 'integer', primaryKey: true },
        { name: 'name', type: 'varchar(100)' },
      ],
    });
    expect(errors).toEqual([]);
    expect(plans[0]!.plan.sql).toBe('INSERT INTO "users" ("id", "name") VALUES ($1, $2)');
    expect(plans[0]!.plan.params).toEqual([10, 'Alice']);
  });
});
