/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Works out what a principal can actually do, and why.
 *
 * Reading raw grants is not the hard part — the database already lists those.
 * The question a reader cannot answer from a grant table is "where did this
 * come from?", because access arrives by several routes at once: granted
 * directly, inherited through a role, inherited through a role's role, or
 * denied by an override that beats all of them. This resolves those into one
 * answer per permission with the path that produced it.
 *
 * Pure: it takes rows the probes already fetched and computes. No I/O.
 */

import {
  ACCESS_PERMISSIONS,
  type AccessPermission,
} from './intent.js';
import type { DbPrincipal, DbPrivilege, DbPrivilegeObjectType } from './db-access.js';

/** How a principal came to hold a permission. */
export type AccessSourceKind = 'direct' | 'role' | 'denied';

export interface AccessSource {
  kind: AccessSourceKind;
  /** The principal the grant is attached to — the user itself, or a role. */
  via: string;
  /**
   * Role hops from the principal to `via`. `[]` for a direct grant,
   * `['reporting_reader']` for one hop, and longer for nested roles.
   */
  chain: string[];
  /** The engine's own privilege name, so a DBA can match it to the catalog. */
  privilege: string;
  grantable: boolean;
}

export interface EffectiveEntry {
  permission: AccessPermission;
  granted: boolean;
  /** Every route that confers it. Empty when not granted. */
  sources: AccessSource[];
}

export interface EffectiveObject {
  objectType: DbPrivilegeObjectType;
  schema: string | null;
  name: string | null;
  /** Set when the grant is on this one column of `name`, not the whole table. */
  column?: string;
  permissions: EffectiveEntry[];
}

export interface EffectiveAccess {
  principal: string;
  /** Roles reached from this principal, nearest first. */
  inheritedRoles: string[];
  objects: EffectiveObject[];
  /** Summary across every object, for the header tiles. */
  summary: EffectiveEntry[];
  findings: string[];
  warnings: string[];
}

/**
 * Engine privilege names to intents.
 *
 * One privilege can answer several intents (Db2's CONTROL, `ALL PRIVILEGES`
 * everywhere), so this maps to a list rather than a single value.
 */
const PRIVILEGE_TO_PERMISSIONS: Record<string, AccessPermission[]> = {
  SELECT: ['read'],
  INSERT: ['insert'],
  UPDATE: ['update'],
  DELETE: ['delete'],
  CONNECT: ['connect'],
  'CREATE SESSION': ['connect'],
  USAGE: [],
  EXECUTE: ['execute-function', 'execute-procedure'],
  CREATE: ['create-object'],
  CREATEIN: ['create-object'],
  ALTER: ['alter-object'],
  ALTERIN: ['alter-object'],
  DROP: ['drop-object'],
  DROPIN: ['drop-object'],
  REFERENCES: [],
  INDEX: ['alter-object'],
  TRIGGER: ['alter-object'],
  TRUNCATE: ['delete'],
  // Oracle: READ is SELECT without row locks; the ANY forms reach every schema
  // but the server's own.
  READ: ['read'],
  'SELECT ANY TABLE': ['read'],
  'READ ANY TABLE': ['read'],
  'INSERT ANY TABLE': ['insert'],
  'UPDATE ANY TABLE': ['update'],
  'DELETE ANY TABLE': ['delete'],
  'ALTER ANY TABLE': ['alter-object'],
  'DROP ANY TABLE': ['drop-object'],
  'CREATE ANY TABLE': ['create-object'],
  'EXECUTE ANY PROCEDURE': ['execute-function', 'execute-procedure'],
  // Db2's schema-wide forms and its data authority.
  SELECTIN: ['read'],
  INSERTIN: ['insert'],
  UPDATEIN: ['update'],
  DELETEIN: ['delete'],
  EXECUTEIN: ['execute-function', 'execute-procedure'],
  CREATETAB: ['create-object'],
  DATAACCESS: ['read', 'insert', 'update', 'delete', 'execute-function', 'execute-procedure'],
  'CREATE TABLE': ['create-object'],
  'CREATE VIEW': ['create-object'],
  // ClickHouse changes rows with ALTER TABLE … UPDATE/DELETE.
  'ALTER UPDATE': ['update'],
  'ALTER DELETE': ['delete'],
  'ALTER TABLE': ['alter-object', 'update', 'delete'],
  'ALTER COLUMN': ['alter-object'],
  'ALTER INDEX': ['alter-object'],
  'ALTER CONSTRAINT': ['alter-object'],
  'ALTER TTL': ['alter-object'],
  'ALTER SETTINGS': ['alter-object'],
  'DROP TABLE': ['drop-object'],
  'DROP VIEW': ['drop-object'],
};

/** Privileges that confer everything — spelled differently per engine. */
const ALL_PRIVILEGE_NAMES = new Set([
  'ALL',
  'ALL PRIVILEGES',
  'CONTROL',
  'DBADM',
  'SUPERUSER',
  'OWNERSHIP',
]);

export function permissionsForPrivilege(privilege: string): AccessPermission[] {
  const key = (privilege || '').trim().toUpperCase();
  if (!key) return [];
  if (ALL_PRIVILEGE_NAMES.has(key)) return [...ACCESS_PERMISSIONS];
  return PRIVILEGE_TO_PERMISSIONS[key] ?? [];
}

/** Oracle and Db2 fold names to upper case; comparisons must not care. */
function key(name: string): string {
  return (name || '').trim().toLowerCase();
}

/**
 * Every role reachable from `start`, nearest first.
 *
 * Breadth-first so the shortest path wins — a reader tracing "why" wants the
 * closest explanation, not an arbitrary deep one. Visited-tracking keeps a
 * circular membership (which several engines permit) from looping forever.
 */
export function resolveRoleChain(
  start: string,
  principals: readonly DbPrincipal[]
): Map<string, string[]> {
  const byName = new Map(principals.map((p) => [key(p.name), p]));
  const chains = new Map<string, string[]>();
  const seen = new Set<string>([key(start)]);
  let frontier: Array<{ name: string; chain: string[] }> = [{ name: start, chain: [] }];

  while (frontier.length > 0) {
    const next: Array<{ name: string; chain: string[] }> = [];
    for (const node of frontier) {
      const principal = byName.get(key(node.name));
      for (const role of principal?.memberOf ?? []) {
        if (seen.has(key(role))) continue;
        seen.add(key(role));
        const chain = [...node.chain, role];
        chains.set(key(role), chain);
        next.push({ name: role, chain });
      }
    }
    frontier = next;
  }
  return chains;
}

function objectKey(p: DbPrivilege): string {
  return `${p.objectType}\u0000${p.objectSchema ?? ''}\u0000${p.objectName ?? ''}\u0000${p.columnName ?? ''}`;
}

/** The place a grant or an object is about. */
type Place = Pick<DbPrivilege, 'objectType' | 'objectSchema' | 'objectName' | 'columnName'>;

/** Schemas the server keeps for itself; Oracle's ANY privileges stop at them. */
const SERVER_SCHEMAS = new Set(['sys', 'information_schema', 'pg_catalog']);

/** Does something said about `outer` also hold for `inner`, which is inside it or is it? */
function covers(outer: Place, inner: Place, privilege = ''): boolean {
  const same = (a: string | null | undefined, b: string | null | undefined) => key(a ?? '') === key(b ?? '');
  switch (outer.objectType) {
    case 'GLOBAL':
      return true;
    case 'DATABASE':
      return inner.objectType !== 'GLOBAL';
    case 'SYSTEM':
      return / ANY /i.test(privilege) && !SERVER_SCHEMAS.has(key(inner.objectSchema ?? ''));
    case 'SCHEMA':
      return (
        !!inner.objectSchema &&
        same(outer.objectSchema ?? outer.objectName, inner.objectSchema) &&
        inner.objectType !== 'DATABASE'
      );
    case 'COLUMN':
      return (
        inner.objectType === 'COLUMN' &&
        same(outer.objectSchema, inner.objectSchema) &&
        same(outer.objectName, inner.objectName) &&
        same(outer.columnName, inner.columnName)
      );
    default:
      return (
        (outer.objectType === inner.objectType || (outer.objectType === 'TABLE' && inner.objectType === 'COLUMN')) &&
        same(outer.objectSchema, inner.objectSchema) &&
        same(outer.objectName, inner.objectName)
      );
  }
}

/**
 * Is this grant of `permission` on `place` taken away again?
 *
 * A DENY said about anything `place` is inside counts, not only one on `place`
 * itself: SQL Server refuses a table read when the schema is denied. An
 * `exception` only cuts into its own holder's grants.
 */
function isDenied(
  place: Place,
  permission: AccessPermission,
  grantee: string,
  denials: readonly DbPrivilege[]
): boolean {
  return denials.some(
    (d) =>
      (!d.exception || key(d.grantee) === key(grantee)) &&
      permissionsForPrivilege(d.privilege).includes(permission) &&
      covers(d, place, d.privilege)
  );
}

/** What everyone holds: PUBLIC in Postgres, Oracle and Db2, `public` in SQL Server. */
const EVERYONE = 'public';

export interface ResolveEffectiveOptions {
  principal: string;
  principals: readonly DbPrincipal[];
  privileges: readonly DbPrivilege[];
  /** Limit to one schema, as the Inspector's scope filter does. */
  schema?: string;
}

/**
 * Resolve one principal's effective access.
 *
 * DENY beats every GRANT that would otherwise apply, whatever route it came by
 * — that is SQL Server's rule, and reporting a permission as granted when the
 * server will refuse it would be worse than saying nothing.
 */
export function resolveEffectiveAccess(opts: ResolveEffectiveOptions): EffectiveAccess {
  const { principal, principals, privileges } = opts;
  const chains = resolveRoleChain(principal, principals);
  const inheritedRoles = [...chains.entries()]
    .sort((a, b) => a[1].length - b[1].length)
    .map(([, chain]) => chain[chain.length - 1]);

  /** Who counts as "this principal" — itself plus every role it reaches. */
  const holders = new Map<string, string[]>([[key(principal), []]]);
  for (const [roleKey, chain] of chains) holders.set(roleKey, chain);

  const schemaFilter = opts.schema ? key(opts.schema) : null;
  const byObject = new Map<string, EffectiveObject>();

  const relevant = privileges.filter((p) => {
    if (!holders.has(key(p.grantee))) return false;
    if (schemaFilter && p.objectSchema && key(p.objectSchema) !== schemaFilter) return false;
    return true;
  });

  const superuser = principals.find((p) => key(p.name) === key(principal))?.superuser === true;
  // Collected first: a later grant must not overwrite a deny recorded after it.
  // Everyone's denials count too, and none binds a superuser.
  const denials = superuser
    ? []
    : privileges.filter((p) => p.state === 'deny' && (holders.has(key(p.grantee)) || key(p.grantee) === EVERYONE));

  for (const priv of relevant) {
    const perms = permissionsForPrivilege(priv.privilege);
    if (perms.length === 0) continue;

    const k = objectKey(priv);
    let entry = byObject.get(k);
    if (!entry) {
      entry = {
        objectType: priv.objectType,
        schema: priv.objectSchema,
        name: priv.objectName,
        ...(priv.columnName ? { column: priv.columnName } : {}),
        permissions: ACCESS_PERMISSIONS.map((permission) => ({
          permission,
          granted: false,
          sources: [] as AccessSource[],
        })),
      };
      byObject.set(k, entry);
    }

    const chain = holders.get(key(priv.grantee)) ?? [];

    for (const perm of perms) {
      const slot = entry.permissions.find((e) => e.permission === perm);
      if (!slot) continue;
      if (isDenied(priv, perm, priv.grantee, denials)) {
        // An exception leaves the same access through another role standing.
        if (denials.some((d) => !d.exception && permissionsForPrivilege(d.privilege).includes(perm) && covers(d, priv, d.privilege))) {
          slot.granted = false;
        }
        if (!slot.sources.some((s) => s.kind === 'denied')) {
          slot.sources.push({
            kind: 'denied',
            via: priv.grantee,
            chain,
            privilege: priv.privilege,
            grantable: false,
          });
        }
        continue;
      }
      if (priv.state === 'deny') continue;
      slot.granted = true;
      slot.sources.push({
        kind: chain.length === 0 ? 'direct' : 'role',
        via: priv.grantee,
        chain,
        privilege: priv.privilege,
        grantable: priv.grantable,
      });
    }
  }

  const objects = [...byObject.values()].sort((a, b) => {
    const s = (a.schema ?? '').localeCompare(b.schema ?? '');
    return s !== 0 ? s : (a.name ?? '').localeCompare(b.name ?? '');
  });

  // What everyone may do is this principal's too. Counted, not listed: Oracle
  // grants PUBLIC thousands of its own objects, which would bury the rest.
  const everyone = privileges.filter(
    (p) =>
      key(p.grantee) === EVERYONE &&
      !holders.has(EVERYONE) &&
      p.state !== 'deny' &&
      p.objectName &&
      !SERVER_SCHEMAS.has(key(p.objectSchema ?? '')) &&
      (!schemaFilter || key(p.objectSchema ?? '') === schemaFilter) &&
      permissionsForPrivilege(p.privilege).length > 0
  );

  // Summary is a union: holding a permission anywhere counts, which is the
  // question the header tiles answer ("can this principal read at all?").
  const summary: EffectiveEntry[] = ACCESS_PERMISSIONS.map((permission) => {
    const sources: AccessSource[] = [];
    let granted = false;
    for (const obj of objects) {
      const slot = obj.permissions.find((e) => e.permission === permission);
      if (slot?.granted) {
        granted = true;
        for (const s of slot.sources) {
          if (!sources.some((x) => x.via === s.via && x.privilege === s.privilege)) sources.push(s);
        }
      }
    }
    return { permission, granted, sources };
  });

  return {
    principal,
    inheritedRoles,
    objects,
    summary,
    findings: [
      ...(superuser ? ['Superuser: the server skips every permission check for this account, so the grants listed do not limit it.'] : []),
      ...buildFindings(summary, objects, inheritedRoles),
    ],
    warnings: [...buildWarnings(objects), ...everyoneWarning(everyone)],
  };
}

function buildFindings(
  summary: readonly EffectiveEntry[],
  objects: readonly EffectiveObject[],
  inheritedRoles: readonly string[]
): string[] {
  const out: string[] = [];
  const has = (p: AccessPermission) => summary.find((s) => s.permission === p)?.granted === true;
  const writes = (['insert', 'update', 'delete'] as const).filter(has);

  if (has('read')) {
    // Per place it was granted: a schema is not one object, and holding only
    // UPDATE on a table is not reading it.
    const readable = objects.filter((o) => o.permissions.some((p) => p.permission === 'read' && p.granted));
    const wide = readable.filter((o) => CONTAINERS.has(o.objectType)).length;
    const named = new Set(
      readable.filter((o) => !CONTAINERS.has(o.objectType)).map((o) => key(`${o.schema}.${o.name}`))
    ).size;
    const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
    out.push(
      wide === 0
        ? `Can read ${count(named, 'object')}.`
        : `Can read whole schemas or databases (${count(wide, 'grant')})${named > 0 ? `, and ${count(named, 'object')} granted by name` : ''}.`
    );
  }
  out.push(
    writes.length === 0
      ? 'No write privileges detected.'
      : `Can ${writes.join(', ')} data.`
  );
  if (has('drop-object')) out.push('Can drop objects — this is the highest-risk privilege.');
  if (inheritedRoles.length > 0) {
    out.push(`Inherits from ${inheritedRoles.length} role${inheritedRoles.length === 1 ? '' : 's'}: ${inheritedRoles.join(', ')}.`);
  }
  const grantable = objects.some((o) =>
    o.permissions.some((p) => p.sources.some((s) => s.grantable))
  );
  if (grantable) out.push('Holds at least one privilege it can pass on to others.');
  return out;
}

function buildWarnings(objects: readonly EffectiveObject[]): string[] {
  const out: string[] = [];
  const denied = objects.filter((o) =>
    o.permissions.some((p) => p.sources.some((s) => s.kind === 'denied'))
  );
  if (denied.length > 0) {
    out.push(
      `${denied.length} object${denied.length === 1 ? ' has a DENY that overrides' : 's have a DENY that overrides'} an inherited grant.`
    );
  }
  // Schema-level grants do not name the tables they will cover, so a reader
  // scanning the object list would not see tables created later.
  if (objects.some((o) => o.objectType === 'SCHEMA')) {
    out.push('Schema-level grants also cover objects created later, which are not listed here.');
  }
  return out;
}

/** What this principal can also do because everyone can. */
function everyoneWarning(rows: readonly DbPrivilege[]): string[] {
  const names = [...new Set(rows.map((p) => [p.objectSchema, p.objectName].filter(Boolean).join('.')))];
  if (names.length === 0) return [];
  const shown = names.slice(0, 3).join(', ');
  return [
    `Everyone, this account included, also has access to ${names.length} object${names.length === 1 ? '' : 's'} through PUBLIC: ${shown}${names.length > 3 ? ', …' : ''}. These are not listed here.`,
  ];
}

// --- Access Report ----------------------------------------------------------

export interface PrincipalAccessRow {
  principal: string;
  kind: DbPrincipal['kind'];
  /** Broadest scope this principal holds anything at. */
  scope: string;
  accessType: 'None' | 'Read Only' | 'Read/Write' | 'Schema Admin' | 'Full Access';
  risk: 'low' | 'elevated' | 'critical';
  source: string;
  objectCount: number;
}

export interface AccessFinding {
  severity: 'elevated' | 'critical';
  principal: string;
  message: string;
}

export interface AccessReport {
  principals: PrincipalAccessRow[];
  roleCount: number;
  grantedPrivilegeCount: number;
  findings: AccessFinding[];
  /** Read-only / read-write / admin split, for the distribution bars. */
  distribution: { label: string; count: number }[];
}

function classify(effective: EffectiveAccess): {
  accessType: PrincipalAccessRow['accessType'];
  risk: PrincipalAccessRow['risk'];
} {
  const has = (p: AccessPermission) =>
    effective.summary.find((s) => s.permission === p)?.granted === true;
  const writes = has('insert') || has('update') || has('delete');
  const admin = has('create-object') || has('alter-object');

  if (has('drop-object')) return { accessType: 'Full Access', risk: 'critical' };
  if (admin) return { accessType: 'Schema Admin', risk: 'critical' };
  if (writes) return { accessType: 'Read/Write', risk: 'elevated' };
  if (has('read')) return { accessType: 'Read Only', risk: 'low' };
  return { accessType: 'None', risk: 'low' };
}

/**
 * Aggregate every principal's access into one table, with the findings a
 * reviewer would otherwise have to notice by eye.
 *
 * Same resolver as the Inspector, run per principal — so the report and the
 * detail view can never disagree about who holds what.
 */
export function buildAccessReport(opts: {
  principals: readonly DbPrincipal[];
  privileges: readonly DbPrivilege[];
  schema?: string;
}): AccessReport {
  const { principals, privileges } = opts;
  const rows: PrincipalAccessRow[] = [];
  const findings: AccessFinding[] = [];

  for (const p of principals) {
    const effective = resolveEffectiveAccess({
      principal: p.name,
      principals,
      privileges,
      schema: opts.schema,
    });
    const { accessType, risk } =
      p.superuser === true ? ({ accessType: 'Full Access', risk: 'critical' } as const) : classify(effective);
    // A principal with nothing is noise in a review table.
    if (accessType === 'None' && effective.objects.length === 0) continue;

    const scopes = new Set(effective.objects.map((o) => o.schema).filter(Boolean) as string[]);
    const inherited = effective.inheritedRoles.length > 0;

    rows.push({
      principal: p.name,
      kind: p.kind,
      scope: scopes.size === 0 ? '—' : scopes.size === 1 ? [...scopes][0] : `${scopes.size} schemas`,
      accessType,
      risk,
      source: inherited ? `Role: ${effective.inheritedRoles[0]}` : 'Direct Grant',
      objectCount: effective.objects.length,
    });

    if (p.superuser === true) {
      findings.push({
        severity: 'critical',
        principal: p.name,
        message: `${p.name} is a superuser: the server skips every permission check for it.`,
      });
    } else if (accessType === 'Full Access') {
      findings.push({
        severity: 'critical',
        principal: p.name,
        message: `${p.name} can drop objects — the highest-risk privilege.`,
      });
    }
    const grantable = effective.objects.some((o) =>
      o.permissions.some((perm) => perm.sources.some((s) => s.grantable))
    );
    if (grantable) {
      findings.push({
        severity: 'critical',
        principal: p.name,
        message: `${p.name} holds a privilege it can pass on, so further grants happen outside your review.`,
      });
    }
    if (accessType === 'Schema Admin') {
      findings.push({
        severity: 'elevated',
        principal: p.name,
        message: `${p.name} can create or alter objects, which changes the schema your migrations compare against.`,
      });
    }
  }

  rows.sort((a, b) => {
    const order = { critical: 0, elevated: 1, low: 2 } as const;
    return order[a.risk] - order[b.risk] || a.principal.localeCompare(b.principal);
  });

  const count = (t: PrincipalAccessRow['accessType']) =>
    rows.filter((r) => r.accessType === t).length;

  return {
    principals: rows,
    // Roles that hold nothing never appear in `rows`. Counting them here made
    // the Users tile negative on Db2, which returns many system roles.
    roleCount: rows.filter((r) => r.kind !== 'user').length,
    grantedPrivilegeCount: privileges.filter((p) => p.state !== 'deny').length,
    findings,
    distribution: [
      { label: 'Read Only', count: count('Read Only') },
      { label: 'Read/Write', count: count('Read/Write') },
      { label: 'Admin', count: count('Schema Admin') + count('Full Access') },
    ],
  };
}

/** What can be done to a table's rows, and to a routine. */
const DATA: ReadonlySet<AccessPermission> = new Set<AccessPermission>(['read', 'insert', 'update', 'delete']);
const RUN: ReadonlySet<AccessPermission> = new Set<AccessPermission>(['execute-function', 'execute-procedure']);

/** Rows whose `objectName` is not an object in a schema. */
const CONTAINERS: ReadonlySet<DbPrivilegeObjectType> = new Set<DbPrivilegeObjectType>(['ROLE', 'DATABASE', 'SCHEMA', 'GLOBAL', 'SYSTEM']);

/**
 * Who can reach one object — the inverse question, and the one a reviewer asks
 * when something looks exposed.
 *
 * Every grant that covers the object counts: on the table, on its schema or
 * database, on the whole server, to everyone through PUBLIC, and none at all
 * for a superuser. Matching the table's own rows alone answered "nobody" for a
 * table a whole role could read through its schema.
 */
export function principalsWithAccessTo(opts: {
  principals: readonly DbPrincipal[];
  privileges: readonly DbPrivilege[];
  schema: string | null;
  object: string;
}): Array<{ principal: string; kind: DbPrincipal['kind']; permissions: AccessPermission[] }> {
  // Which kind of object it is, as the grants on it say; a table if none does.
  const own = opts.privileges.filter(
    (p) =>
      p.objectName &&
      key(p.objectName) === key(opts.object) &&
      (!opts.schema || !p.objectSchema || key(p.objectSchema) === key(opts.schema)) &&
      !CONTAINERS.has(p.objectType)
  );
  // With no schema given, one table per schema that names it in a grant.
  const schemas = opts.schema
    ? [opts.schema]
    : [
        ...new Set(own.map((p) => p.objectSchema ?? '')),
      ];
  const kinds = new Set(own.map((p) => (p.objectType === 'COLUMN' ? 'TABLE' : p.objectType)));
  // SQL Server and Oracle list a procedure's grants like a table's.
  const runs = own.some((p) => /^EXECUTE$/i.test(p.privilege.trim()));
  const possible = ACCESS_PERMISSIONS.filter((perm) =>
    perm === 'alter-object' || perm === 'drop-object' ? true : (runs ? RUN : DATA).has(perm)
  );
  const places = (schemas.length > 0 ? schemas : ['']).flatMap((schema) =>
    [...(kinds.size > 0 ? kinds : ['TABLE' as const])].map(
      (objectType): Place => ({ objectType, objectSchema: schema || null, objectName: opts.object })
    )
  );
  // One pass over the grants, then only the few that matter per principal.
  const matching = opts.privileges.filter(
    (p) => p.objectType !== 'ROLE' && places.some((place) => covers(p, place, p.privilege))
  );

  const out: Array<{ principal: string; kind: DbPrincipal['kind']; permissions: AccessPermission[] }> = [];
  for (const p of opts.principals) {
    const holders = new Set([key(p.name), EVERYONE, ...resolveRoleChain(p.name, opts.principals).keys()]);
    const mine = matching.filter((m) => holders.has(key(m.grantee)));
    const denials = p.superuser === true ? [] : mine.filter((m) => m.state === 'deny');
    const permissions = possible.filter(
      (perm) =>
        p.superuser === true ||
        mine.some(
          (m) =>
            m.state !== 'deny' &&
            permissionsForPrivilege(m.privilege).includes(perm) &&
            places.some((place) => covers(m, place, m.privilege) && !isDenied(place, perm, m.grantee, denials))
        )
    );
    if (permissions.length > 0) out.push({ principal: p.name, kind: p.kind, permissions });
  }
  return out;
}
