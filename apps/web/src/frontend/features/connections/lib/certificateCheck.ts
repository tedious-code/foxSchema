/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which engines let a connection turn off the check of the server's
 * certificate. On MySQL-family and Redshift a missing setting means "not
 * checked", so an older saved connection goes on without the check until
 * someone turns it on. On SQL Server the driver checks the certificate unless
 * `rejectUnauthorized === false` (`trustServerCertificate: true`). The others
 * check it whatever is set, or (Db2) take the certificate itself.
 */
import { dialectFamily } from '@foxschema/ui-shared';

export function certificateCheckIsOptional(dialect: string): boolean {
  const lower = dialect.toLowerCase();
  return dialectFamily(dialect) === 'mysql' || lower === 'redshift' || lower === 'sqlserver';
}

/** SSL is on, but anyone between Fox and the server could pose as the server. */
export function isCertificateUnchecked(
  dialect: string,
  ssl: { enabled?: boolean; rejectUnauthorized?: boolean } | undefined,
): boolean {
  if (ssl?.enabled !== true || !certificateCheckIsOptional(dialect)) return false;
  if (dialect.toLowerCase() === 'sqlserver') {
    return ssl.rejectUnauthorized === false;
  }
  return ssl.rejectUnauthorized !== true;
}
