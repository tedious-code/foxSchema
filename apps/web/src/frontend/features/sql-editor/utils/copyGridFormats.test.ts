import { describe, expect, it } from 'vitest';
import {
  formatSqlLiteral,
  toJsonRows,
  toMarkdownTable,
  toSqlInList,
  toSqlInsert,
} from '@/features/sql-editor/utils/copyGridFormats';

describe('formatSqlLiteral', () => {
  it('formats NULL and non-finite numbers as NULL', () => {
    expect(formatSqlLiteral(null)).toBe('NULL');
    expect(formatSqlLiteral(undefined)).toBe('NULL');
    expect(formatSqlLiteral(Number.NaN)).toBe('NULL');
    expect(formatSqlLiteral(Number.POSITIVE_INFINITY)).toBe('NULL');
  });

  it('formats finite numbers and bigints as bare literals', () => {
    expect(formatSqlLiteral(0)).toBe('0');
    expect(formatSqlLiteral(42)).toBe('42');
    expect(formatSqlLiteral(-3.14)).toBe('-3.14');
    expect(formatSqlLiteral(9007199254740993n)).toBe('9007199254740993');
  });

  it('formats booleans per dialect (1/0 on sqlite, sqlserver, azuresql, oracle, db2; TRUE/FALSE elsewhere)', () => {
    for (const d of ['sqlite', 'sqlserver', 'azuresql', 'oracle', 'db2']) {
      expect(formatSqlLiteral(true, d)).toBe('1');
      expect(formatSqlLiteral(false, d)).toBe('0');
    }
    for (const d of ['postgres', 'mysql', 'mariadb', 'tidb', 'duckdb', 'clickhouse', undefined]) {
      expect(formatSqlLiteral(true, d)).toBe('TRUE');
      expect(formatSqlLiteral(false, d)).toBe('FALSE');
    }
  });

  it('escapes single quotes in strings safely', () => {
    expect(formatSqlLiteral("O'Brien")).toBe("'O''Brien'");
    expect(formatSqlLiteral("it's a 'test'")).toBe("'it''s a ''test'''");
    expect(formatSqlLiteral('')).toBe("''");
  });

  it('escapes backslashes on MySQL-family dialects', () => {
    expect(formatSqlLiteral('C:\\temp\\', 'mysql')).toBe("'C:\\\\temp\\\\'");
    expect(formatSqlLiteral('C:\\temp\\', 'postgres')).toBe("'C:\\temp\\'");
  });

  it('formats Dates as ISO string literals', () => {
    const dt = new Date('2026-04-15T12:30:00.000Z');
    expect(formatSqlLiteral(dt, 'postgres')).toBe("'2026-04-15T12:30:00.000Z'");
  });
});

describe('toSqlInList', () => {
  it('deduplicates non-null values in encounter order', () => {
    expect(toSqlInList(['b', 'a', null, 'b', undefined, 'c', 'a'])).toBe("('b', 'a', 'c')");
    expect(toSqlInList([3, 1, 2, 1, null])).toBe('(3, 1, 2)');
  });

  it('returns empty string when all values are null/undefined or list is empty', () => {
    expect(toSqlInList([])).toBe('');
    expect(toSqlInList([null, undefined])).toBe('');
  });

  it('honours dialect boolean formatting', () => {
    expect(toSqlInList([true, false, true], 'sqlite')).toBe('(1, 0)');
    expect(toSqlInList([true, false], 'postgres')).toBe('(TRUE, FALSE)');
  });
});

describe('toSqlInsert', () => {
  const cols = ['id', 'name', 'active'];
  const rows = [
    [1, "O'Brien", true],
    [2, null, false],
  ];

  it('returns empty string when columns or rows are empty', () => {
    expect(toSqlInsert('users', [], rows)).toBe('');
    expect(toSqlInsert('users', cols, [])).toBe('');
  });

  it('uses double-quote identifiers by default (Postgres/SQLite/Oracle/Db2)', () => {
    expect(toSqlInsert('users', cols, rows, 'postgres')).toBe(
      [
        'INSERT INTO "users" ("id", "name", "active") VALUES (1, \'O\'\'Brien\', TRUE);',
        'INSERT INTO "users" ("id", "name", "active") VALUES (2, NULL, FALSE);',
      ].join('\n')
    );
  });

  it('uses backtick identifiers on MySQL, MariaDB, TiDB, and ClickHouse', () => {
    for (const d of ['mysql', 'mariadb', 'tidb', 'clickhouse']) {
      const sql = toSqlInsert('users', ['id', 'name'], [[1, 'Ada']], d);
      expect(sql).toBe("INSERT INTO `users` (`id`, `name`) VALUES (1, 'Ada');");
    }
  });

  it('uses bracket identifiers and numeric booleans on SQL Server and Azure SQL', () => {
    for (const d of ['sqlserver', 'azuresql']) {
      const sql = toSqlInsert('dbo.users', ['id', 'active'], [[1, true]], d);
      expect(sql).toBe('INSERT INTO [dbo].[users] ([id], [active]) VALUES (1, 1);');
    }
  });

  it('quotes schema-qualified table names per segment and falls back when tableName is blank', () => {
    expect(toSqlInsert('public.orders', ['id'], [[7]], 'postgres')).toBe(
      'INSERT INTO "public"."orders" ("id") VALUES (7);'
    );
    expect(toSqlInsert('   ', ['id'], [[7]], 'postgres')).toBe(
      'INSERT INTO "table_name" ("id") VALUES (7);'
    );
  });
});

describe('toMarkdownTable', () => {
  it('returns empty string when columns are empty', () => {
    expect(toMarkdownTable([], [[1]])).toBe('');
  });

  it('renders a valid GFM table and escapes pipes and newlines', () => {
    const md = toMarkdownTable(
      ['id', 'note | detail'],
      [
        [1, 'a | b\nline 2'],
        [2, 'x\r\ny'],
        [3, null],
      ]
    );
    expect(md).toBe(
      [
        '| id | note \\| detail |',
        '| --- | --- |',
        '| 1 | a \\| b<br>line 2 |',
        '| 2 | x<br>y |',
        '| 3 |  |',
      ].join('\n')
    );
  });

  it('renders header and separator for zero rows', () => {
    expect(toMarkdownTable(['a', 'b'], [])).toBe('| a | b |\n| --- | --- |');
  });
});

describe('toJsonRows', () => {
  it('formats rows as a pretty-printed JSON array of objects', () => {
    const json = toJsonRows(['id', 'name'], [
      [1, 'Alice'],
      [2, null],
    ]);
    expect(json).toBe(
      JSON.stringify(
        [
          { id: 1, name: 'Alice' },
          { id: 2, name: null },
        ],
        null,
        2
      )
    );
  });

  it('handles duplicate column names and BigInt values safely', () => {
    const parsed = JSON.parse(toJsonRows(['id', 'id'], [[1n, 2]]));
    expect(parsed).toEqual([{ id: '1', id_2: 2 }]);
  });
});
