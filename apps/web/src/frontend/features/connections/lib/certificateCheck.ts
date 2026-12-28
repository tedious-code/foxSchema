/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Which engines let a connection turn off the check of the server's
 * certificate. On these a missing setting means "not checked", so an older
 * saved connection goes on without the check until someone turns it on. The
 * others check it whatever is set, or (Db2) take the certificate itself.
 */
import { dialectFamily } from '@foxschema/ui-shared';

export function certificateCheckIsOptional(dialect: string): boolean {
  return dialectFamily(dialect) === 'mysql' || dialect.toLowerCase() === 'redshift';
}

/** SSL is on, but anyone between Fox and the server could pose as the server. */
export function isCertificateUnchecked(
  dialect: string,
  ssl: { enabled?: boolean; rejectUnauthorized?: boolean } | undefined,
): boolean {
  return ssl?.enabled === true && ssl.rejectUnauthorized !== true && certificateCheckIsOptional(dialect);
}
