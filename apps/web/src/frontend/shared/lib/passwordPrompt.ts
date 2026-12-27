/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Whether to ask for a connection's password: the engine's rule, plus what
 * only this browser session knows. Every prompt in the app goes through here,
 * so a blank password confirmed once is not asked for again elsewhere.
 */
import { needsSessionPassword as engineNeedsPassword } from './provider-settings';
import { isPasswordlessSession } from './sessionPasswords';

export function needsSessionPassword(
  conn: Parameters<typeof engineNeedsPassword>[0] & { id?: string },
  sessionPassword?: string | null
): boolean {
  if (conn.id && isPasswordlessSession(conn.id)) return false;
  return engineNeedsPassword(conn, sessionPassword);
}
