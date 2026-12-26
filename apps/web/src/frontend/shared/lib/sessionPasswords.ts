/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * In-memory session passwords for credentials saved without "Save password".
 * Shared by Schema Sync and the SQL Editor so entering a password in one
 * surface is reused in the other until the tab is closed (never persisted).
 */

const passwords = new Map<string, string>();
/**
 * Connections whose password prompt was explicitly confirmed with an empty
 * password in this session (e.g. CockroachDB `--insecure`, local YugabyteDB,
 * passwordless Redis with a username). Kept in memory only so we do not loop
 * on the password prompt for the rest of the session.
 */
const passwordlessSessions = new Set<string>();

export function getSessionPassword(connectionId: string): string | undefined {
  if (!connectionId) return undefined;
  const p = passwords.get(connectionId);
  return p ? p : undefined;
}

export function setSessionPassword(connectionId: string, password: string | undefined): void {
  if (!connectionId) return;
  if (!password) {
    passwords.delete(connectionId);
    return;
  }
  passwordlessSessions.delete(connectionId);
  passwords.set(connectionId, password);
}

/** Remember that the user confirmed connecting without a password for this session. */
export function markPasswordlessSession(connectionId: string): void {
  if (!connectionId) return;
  passwords.delete(connectionId);
  passwordlessSessions.add(connectionId);
}

/** True when the user explicitly chose to connect without a password this session. */
export function isPasswordlessSession(connectionId: string): boolean {
  if (!connectionId) return false;
  return passwordlessSessions.has(connectionId);
}

export function clearSessionPassword(connectionId: string): void {
  if (!connectionId) return;
  passwords.delete(connectionId);
  passwordlessSessions.delete(connectionId);
}

/** Snapshot for mirroring into Zustand (React subscribers). */
export function sessionPasswordMap(): Record<string, string> {
  return Object.fromEntries(passwords);
}

/** Test helper — wipe the map between cases. */
export function resetSessionPasswordsForTests(): void {
  passwords.clear();
  passwordlessSessions.clear();
}
