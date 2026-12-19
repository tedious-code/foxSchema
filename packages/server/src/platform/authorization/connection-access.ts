/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Who may save, edit and delete a workspace's connections — and so who may
 * hand the server connection details inline instead of naming a saved one.
 *
 * The two are one question on purpose. Inline details make the Fox server
 * connect to whatever host and port they name; whoever may save a connection
 * can already point one anywhere and test it, so nothing is lost for them,
 * while for everyone else (the Demo role, a viewer in a shared workspace) the
 * server would otherwise be a port scanner aimed at its own network.
 */
import type { AuthedRequest } from '../http/types';

/**
 * Whether this caller may manage the connections of the workspace it acts in:
 * an admin, a workspace owner or editor, or a viewer account in its own
 * personal workspace. (A read-only account is refused those writes earlier, by
 * `authGuard`, for want of `app.write`.)
 */
export function canManageConnections(req: AuthedRequest): boolean {
  if (req.appRole === 'admin') return true;
  if (req.workspaceRole === 'owner' || req.workspaceRole === 'editor') return true;
  return req.workspaceRole === 'viewer' && req.workspacePersonal === true;
}

/**
 * Whether this caller may send connection details inline. The same rule, and
 * `app.write` checked here: inline details arrive on routes that only read
 * (compare, schema load, SELECT), which a read-only account may call.
 */
export function mayUseInlineConnections(req: AuthedRequest): boolean {
  if (req.appRole === 'admin') return true;
  return req.permissions?.has('app.write') === true && canManageConnections(req);
}

/** The answer for a caller who sent inline details without the right to. */
export const INLINE_CONNECTION_REFUSED =
  'Use a saved connection: entering connection details here needs the right to add connections to this workspace.';
