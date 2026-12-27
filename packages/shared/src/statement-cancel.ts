/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which databases Fox can tell to stop a running statement. The server sends
 * the cancel (statement-cancel.service.ts); the editor uses the same list, so
 * what Stop says matches what the server can do.
 */
const CANCELLABLE = new Set([
  'postgres',
  'yugabytedb',
  'cockroachdb',
  'redshift',
  'mysql',
  'mariadb',
  'tidb',
  'oracle',
]);

export function canCancelStatement(dialect: string): boolean {
  return CANCELLABLE.has(dialect.trim().toLowerCase());
}
