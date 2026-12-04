/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Permission guards for Express routes.
 */
import type { FastifyReply } from 'fastify';
import type { AppRequest, NextFunction } from '../http/types';
import { permissionSatisfied } from '@foxschema/shared';
import type { Permission } from '@foxschema/shared';
import type { AuthedRequest } from '../http/types';
import { sendError } from '../http/respond';

/** After a session is resolved, reject when any required permission is missing. */
export function requirePermissions(...required: Permission[]) {
  return (req: AuthedRequest, res: FastifyReply, next: NextFunction): void => {
    if (denyUnless(req, res, ...required)) return;
    next();
  };
}

/**
 * Reject when the actor has none of the listed permissions (OR).
 * Use for surfaces that share one API but are reached from different UI keys
 * (e.g. Access workspace `access.*` vs Utilities `utility.access`).
 */
export function requireAnyPermission(...accepted: Permission[]) {
  return (req: AuthedRequest, res: FastifyReply, next: NextFunction): void => {
    if (denyUnlessAny(req, res, ...accepted)) return;
    next();
  };
}

/**
 * Admins bypass per-permission checks only when acting without a narrower
 * workspace role (`owner` or unscoped). When an admin joins a workspace as a
 * `viewer` or `editor`, `auth.inWorkspace()` scopes `req.permissions` down to
 * that workspace role plus install-wide admin keys — honoring that here keeps
 * route guards aligned with `req.permissions`.
 */
function hasUnscopedAdminBypass(req: AuthedRequest): boolean {
  return req.appRole === 'admin' && (!req.workspaceRole || req.workspaceRole === 'owner');
}

/** Returns true when the response was already sent (denied). */
export function denyUnless(
  req: AuthedRequest,
  res: FastifyReply,
  ...required: Permission[]
): boolean {
  if (!req.userId) {
    sendError(res, 'unauthenticated', 'Authentication required');
    return true;
  }
  if (hasUnscopedAdminBypass(req)) return false;
  const have = req.permissions ?? new Set<Permission>();
  // permissionSatisfied, not have.has: the legacy `editor.write` umbrella still
  // covers the finer dml/ddl keys for grants saved before the split.
  const missing = required.filter((p) => !permissionSatisfied(have, p));
  if (missing.length > 0) {
    sendError(res, 'forbidden', 'Permission denied', { extra: { missing } });
    return true;
  }
  return false;
}

/** Returns true when the response was already sent (denied). */
export function denyUnlessAny(
  req: AuthedRequest,
  res: FastifyReply,
  ...accepted: Permission[]
): boolean {
  if (!req.userId) {
    sendError(res, 'unauthenticated', 'Authentication required');
    return true;
  }
  if (hasUnscopedAdminBypass(req)) return false;
  const have = req.permissions ?? new Set<Permission>();
  if (accepted.some((p) => permissionSatisfied(have, p))) return false;
  sendError(res, 'forbidden', 'Permission denied', { extra: { missing: accepted } });
  return true;
}
