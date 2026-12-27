/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Maps database column SQL type names (from schema metadata or driver column
 * descriptors) to the DataGrid's semantic cell kind for alignment, formatting,
 * and icon hints.
 */

export type GridCellKind = 'number' | 'boolean' | 'datetime' | 'binary' | 'string';

const NUMBER_TYPES = new Set([
  'int',
  'integer',
  'tinyint',
  'smallint',
  'mediumint',
  'bigint',
  'hugeint',
  'int2',
  'int4',
  'int8',
  'int16',
  'int32',
  'int64',
  'int128',
  'int256',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'uint128',
  'uint256',
  'numeric',
  'decimal',
  'dec',
  'decfloat',
  'fixed',
  'float',
  'float4',
  'float8',
  'float32',
  'float64',
  'double',
  'double precision',
  'real',
  'serial',
  'smallserial',
  'bigserial',
  'serial2',
  'serial4',
  'serial8',
  'money',
  'smallmoney',
  'number',
  'binary_float',
  'binary_double',
]);

const BOOLEAN_TYPES = new Set(['bool', 'boolean', 'bit']);

const DATETIME_TYPES = new Set([
  'date',
  'time',
  'timetz',
  'time with time zone',
  'time without time zone',
  'timestamp',
  'timestamptz',
  'timestamp with time zone',
  'timestamp without time zone',
  'timestamp with local time zone',
  'datetime',
  'datetime2',
  'datetime64',
  'datetimeoffset',
  'smalldatetime',
  'interval',
  'year',
]);

const BINARY_TYPES = new Set([
  'bytea',
  'blob',
  'tinyblob',
  'mediumblob',
  'longblob',
  'binary',
  'varbinary',
  'raw',
  'long raw',
  'image',
  'bfile',
  'bytes',
]);

const STRING_TYPES = new Set([
  'char',
  'character',
  'character varying',
  'varchar',
  'varchar2',
  'nchar',
  'nvarchar',
  'nvarchar2',
  'bpchar',
  'text',
  'tinytext',
  'mediumtext',
  'longtext',
  'ntext',
  'citext',
  'clob',
  'nclob',
  'dbclob',
  'graphic',
  'vargraphic',
  'uuid',
  'uniqueidentifier',
  'guid',
  'json',
  'jsonb',
  'xml',
  'enum',
  'set',
  'string',
  'fixedstring',
  'inet',
  'cidr',
  'macaddr',
  'rowid',
  'urowid',
]);

/**
 * Unwrap outer ClickHouse-style type wrappers such as `Nullable(Int64)` or
 * `LowCardinality(String)`.
 */
function unwrapTypeWrappers(raw: string): string {
  let current = raw;
  for (let depth = 0; depth < 4; depth++) {
    const match = /^(?:nullable|lowcardinality)\s*\((.+)\)$/.exec(current);
    if (!match) break;
    current = match[1]!.trim();
  }
  return current;
}

/**
 * Normalize a SQL column type string into its semantic `GridCellKind`, or
 * `null` when the type is empty, non-scalar (e.g. array), or unrecognized.
 */
export function schemaTypeToGridKind(sqlType: string | undefined | null): GridCellKind | null {
  if (!sqlType || typeof sqlType !== 'string') return null;

  const trimmed = sqlType.trim().toLowerCase();
  if (!trimmed) return null;

  // Arrays and composite wrappers are not scalar grid cell kinds.
  if (trimmed.endsWith('[]') || /^array\s*(?:\(|<|$)/.test(trimmed)) return null;

  const unwrapped = unwrapTypeWrappers(trimmed);
  // Strip parenthesized precision/scale/length such as VARCHAR(255) or NUMERIC(10, 2).
  const withoutParens = unwrapped.replace(/\([^)]*\)/g, ' ');
  // Collapse whitespace and drop trailing sign/display qualifiers.
  const normalized = withoutParens
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+(?:unsigned|signed|zerofill)+$/g, '')
    .trim();

  if (!normalized) return null;

  if (NUMBER_TYPES.has(normalized)) return 'number';
  if (BOOLEAN_TYPES.has(normalized)) return 'boolean';
  if (DATETIME_TYPES.has(normalized)) return 'datetime';
  if (BINARY_TYPES.has(normalized)) return 'binary';
  if (STRING_TYPES.has(normalized)) return 'string';

  // Handle `interval year to month` / `interval day to second` and `timestamp ...` variants.
  if (normalized.startsWith('interval ')) return 'datetime';
  if (normalized.startsWith('timestamp ') || normalized.startsWith('time ')) return 'datetime';

  return null;
}
