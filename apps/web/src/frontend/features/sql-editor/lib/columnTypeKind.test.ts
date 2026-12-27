import { describe, expect, it } from 'vitest';
import { schemaTypeToGridKind } from '@/features/sql-editor/lib/columnTypeKind';

describe('schemaTypeToGridKind', () => {
  it('maps numeric SQL types (including precision, scale, unsigned, and dialect aliases)', () => {
    const cases = [
      'int',
      'INT',
      'integer',
      'bigint',
      'smallint',
      'tinyint(1)',
      'int unsigned',
      'BIGINT UNSIGNED',
      'numeric(10, 2)',
      'DECIMAL(18,4)',
      'float',
      'float8',
      'double',
      'double precision',
      'real',
      'serial',
      'bigserial',
      'money',
      'NUMBER(12, 0)',
      'binary_float',
      'binary_double',
      'Nullable(Int64)',
      'UInt32',
    ];
    for (const sqlType of cases) {
      expect(schemaTypeToGridKind(sqlType), sqlType).toBe('number');
    }
  });

  it('maps boolean SQL types', () => {
    for (const sqlType of ['bool', 'BOOLEAN', 'bit', 'BIT(1)', 'Nullable(Bool)']) {
      expect(schemaTypeToGridKind(sqlType), sqlType).toBe('boolean');
    }
  });

  it('maps datetime SQL types', () => {
    const cases = [
      'date',
      'DATE',
      'time',
      'time(3)',
      'time with time zone',
      'timestamp',
      'timestamp(6)',
      'timestamptz',
      'TIMESTAMP WITH TIME ZONE',
      'timestamp without time zone',
      'datetime',
      'datetime2(7)',
      'datetimeoffset',
      'DateTime64(3)',
      'interval',
      'interval day to second',
      'year',
      'year(4)',
    ];
    for (const sqlType of cases) {
      expect(schemaTypeToGridKind(sqlType), sqlType).toBe('datetime');
    }
  });

  it('maps binary SQL types without colliding with string or number types', () => {
    const cases = [
      'bytea',
      'BYTEA',
      'blob',
      'mediumblob',
      'longblob',
      'binary(16)',
      'varbinary(255)',
      'VARBINARY(MAX)',
      'raw(16)',
      'long raw',
      'image',
    ];
    for (const sqlType of cases) {
      expect(schemaTypeToGridKind(sqlType), sqlType).toBe('binary');
    }
  });

  it('maps string/text/structured-text SQL types', () => {
    const cases = [
      'char(10)',
      'character varying(255)',
      'varchar(100)',
      'VARCHAR2(50)',
      'nvarchar(max)',
      'text',
      'longtext',
      'clob',
      'uuid',
      'uniqueidentifier',
      'json',
      'jsonb',
      'xml',
      "enum('a','b')",
      'String',
      'LowCardinality(Nullable(String))',
    ];
    for (const sqlType of cases) {
      expect(schemaTypeToGridKind(sqlType), sqlType).toBe('string');
    }
  });

  it('returns null for null, undefined, empty, array, or unknown SQL types', () => {
    for (const sqlType of [
      null,
      undefined,
      '',
      '   ',
      'geometry',
      'point',
      'int[]',
      'text[]',
      'Array(Int32)',
      'custom_composite_type',
      '999999',
    ]) {
      expect(schemaTypeToGridKind(sqlType), String(sqlType)).toBeNull();
    }
  });

  it('maps PostgreSQL numeric type OIDs accurately and never falls back to number for unknown OIDs', () => {
    expect(schemaTypeToGridKind('16')).toBe('boolean');
    expect(schemaTypeToGridKind('17')).toBe('binary');
    expect(schemaTypeToGridKind('20')).toBe('number');
    expect(schemaTypeToGridKind('21')).toBe('number');
    expect(schemaTypeToGridKind('23')).toBe('number');
    expect(schemaTypeToGridKind('700')).toBe('number');
    expect(schemaTypeToGridKind('701')).toBe('number');
    expect(schemaTypeToGridKind('1700')).toBe('number');
    expect(schemaTypeToGridKind('25')).toBe('string');
    expect(schemaTypeToGridKind('1042')).toBe('string');
    expect(schemaTypeToGridKind('1043')).toBe('string');
    expect(schemaTypeToGridKind('114')).toBe('string');
    expect(schemaTypeToGridKind('3802')).toBe('string');
    expect(schemaTypeToGridKind('2950')).toBe('string');
    expect(schemaTypeToGridKind('1082')).toBe('datetime');
    expect(schemaTypeToGridKind('1083')).toBe('datetime');
    expect(schemaTypeToGridKind('1114')).toBe('datetime');
    expect(schemaTypeToGridKind('1184')).toBe('datetime');
    expect(schemaTypeToGridKind('1186')).toBe('datetime');
    expect(schemaTypeToGridKind('1266')).toBe('datetime');
  });
});
