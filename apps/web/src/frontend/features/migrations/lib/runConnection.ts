/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The saved connection a past migration ran on.
 *
 * A run keeps the target's address, not a connection, and not its port. So when
 * the connections that fit differ in port, nobody can tell which it was.
 */
interface Address {
  dialect: string;
  host?: string;
  database?: string;
}

const same = (a = '', b = ''): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function connectionOfRun<C extends Address & { id: string; port?: number }>(run: Address, connections: readonly C[]): C | null {
  // The case of a database's name matters: `Shop` and `shop` can both exist.
  const fits = connections.filter((c) => c.dialect === run.dialect && same(c.host, run.host) && (c.database ?? '') === (run.database ?? ''));
  return fits.length > 0 && fits.every((c) => c.port === fits[0]!.port) ? fits[0]! : null;
}
