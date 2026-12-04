import { describe, expect, it } from 'vitest';
import {
  APP_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS,
  PERMISSION_META,
  CATEGORY_PERMISSION,
  DATAGRID_ACTION_PERMISSION,
  permissionSatisfied,
  effectivePermissions,
  INSTALL_PERMISSIONS,
  type Permission,
} from './permissions';

describe('role ladder', () => {
  it('orders roles least → most privileged', () => {
    expect(APP_ROLES).toEqual(['demo', 'viewer', 'editor', 'owner', 'admin']);
  });

  it('each role is a superset of the one below it', () => {
    const has = (r: (typeof APP_ROLES)[number]) => new Set(DEFAULT_ROLE_PERMISSIONS[r]);
    for (const [lower, higher] of [['demo', 'viewer'], ['viewer', 'editor'], ['editor', 'owner'], ['owner', 'admin']] as const) {
      for (const p of has(lower)) {
        expect(has(higher).has(p), `${higher} should keep ${p} from ${lower}`).toBe(true);
      }
    }
  });

  it('demo reads and holds nothing that writes, runs code on the server, or reaches beyond its workspace', () => {
    const demo = new Set(DEFAULT_ROLE_PERMISSIONS.demo);
    expect(demo.has('editor.run')).toBe(true);
    expect(demo.has('schema.compare')).toBe(true);
    for (const p of PERMISSIONS) {
      const writes =
        /\.(dml|ddl|grant|write|advanced|insert|update|delete|create|edit|migrate|force|drop|members|settings|design|run|manage|admin|users|roles)$/.test(p) &&
        p !== 'editor.run';
      if (writes) expect(demo.has(p), p).toBe(false);
    }
    for (const p of ['workflow.access', 'git.view', 'utility.access', 'secrets.view', 'editor.sidebar.secrets'] as const) {
      expect(demo.has(p), p).toBe(false);
    }
  });

  it('editor changes data and schema but cannot grant or deploy migrations', () => {
    const editor = new Set(DEFAULT_ROLE_PERMISSIONS.editor);
    expect(editor.has('editor.dml')).toBe(true);
    expect(editor.has('editor.ddl')).toBe(true);
    expect(editor.has('editor.grant')).toBe(false);
    expect(editor.has('schema.migrate')).toBe(false);
    expect(editor.has('utility.index.drop')).toBe(true);
    expect(editor.has('utility.dba.control')).toBe(false);
  });

  it('owner adds privileges and migrations but not app administration', () => {
    const owner = new Set(DEFAULT_ROLE_PERMISSIONS.owner);
    expect(owner.has('editor.grant')).toBe(true);
    expect(owner.has('schema.migrate')).toBe(true);
    expect(owner.has('utility.index.drop')).toBe(true);
    expect(owner.has('utility.dba.control')).toBe(true);
    expect(owner.has('admin.users')).toBe(false);
    expect(owner.has('admin.roles')).toBe(false);
  });

  it('viewer stays read-only', () => {
    const viewer = new Set(DEFAULT_ROLE_PERMISSIONS.viewer);
    for (const p of ['editor.dml', 'editor.ddl', 'editor.grant', 'schema.migrate', 'utility.index.drop'] as Permission[]) {
      expect(viewer.has(p), p).toBe(false);
    }
  });

  it('every permission is documented', () => {
    const documented = new Set(PERMISSION_META.map((m) => m.id));
    for (const p of PERMISSIONS) expect(documented.has(p), `${p} needs PERMISSION_META`).toBe(true);
  });
});

describe('permissionSatisfied', () => {
  it('accepts the exact permission', () => {
    expect(permissionSatisfied(['editor.dml'], 'editor.dml')).toBe(true);
  });

  it('lets the legacy editor.write umbrella cover dml and ddl', () => {
    expect(permissionSatisfied(['editor.write'], 'editor.dml')).toBe(true);
    expect(permissionSatisfied(['editor.write'], 'editor.ddl')).toBe(true);
  });

  it('never lets editor.write imply editor.grant', () => {
    // grant was carved out precisely because it can escalate a role.
    expect(permissionSatisfied(['editor.write'], 'editor.grant')).toBe(false);
  });

  it('denies an unrelated permission', () => {
    expect(permissionSatisfied(['editor.dml'], 'editor.ddl')).toBe(false);
  });
});

describe('CATEGORY_PERMISSION', () => {
  it('maps each category to the right key', () => {
    expect(CATEGORY_PERMISSION.read).toBeNull();
    expect(CATEGORY_PERMISSION.dml).toBe('editor.dml');
    expect(CATEGORY_PERMISSION.ddl).toBe('editor.ddl');
    expect(CATEGORY_PERMISSION.grant).toBe('editor.grant');
  });
});

describe('DATAGRID_ACTION_PERMISSION', () => {
  it('maps grid actions to Data grid permissions', () => {
    expect(DATAGRID_ACTION_PERMISSION.insert).toBe('editor.datagrid.insert');
    expect(DATAGRID_ACTION_PERMISSION.update).toBe('editor.datagrid.update');
    expect(DATAGRID_ACTION_PERMISSION.delete).toBe('editor.datagrid.delete');
  });

  it('grants Data grid edit to the editor role by default', () => {
    const editor = new Set(DEFAULT_ROLE_PERMISSIONS.editor);
    expect(editor.has('editor.datagrid.insert')).toBe(true);
    expect(editor.has('editor.datagrid.update')).toBe(true);
    expect(editor.has('editor.datagrid.delete')).toBe(true);
  });

  it('keeps viewers off Data grid edit', () => {
    const viewer = new Set(DEFAULT_ROLE_PERMISSIONS.viewer);
    expect(viewer.has('editor.datagrid.insert')).toBe(false);
    expect(viewer.has('editor.datagrid.update')).toBe(false);
    expect(viewer.has('editor.datagrid.delete')).toBe(false);
  });
});

describe('access and workflow permissions', () => {
  it('documents Access and Workflow keys', () => {
    for (const id of [
      'access.access',
      'access.users',
      'access.builder',
      'access.diff',
      'compare.history',
      'workflow.access',
      'workflow.design',
      'workflow.run',
      'workflow.admin',
    ] as const) {
      expect(PERMISSIONS).toContain(id);
      expect(PERMISSION_META.some((m) => m.id === id)).toBe(true);
    }
  });

  it('lets legacy editor.grant satisfy Access builder/diff', () => {
    expect(permissionSatisfied(['editor.grant'], 'access.builder')).toBe(true);
    expect(permissionSatisfied(['editor.grant'], 'access.diff')).toBe(true);
    expect(permissionSatisfied(['editor.dml'], 'access.builder')).toBe(false);
  });

  it('grants workflow.admin to owner by default', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.owner).toContain('workflow.admin');
    expect(DEFAULT_ROLE_PERMISSIONS.editor).not.toContain('workflow.admin');
  });
});

describe('effectivePermissions — install keys from the account, workspace keys intersected with account ceiling', () => {
  it('never escalates a viewer account above viewer permissions even with workspace owner or admin permissions', () => {
    for (const wsPerms of [DEFAULT_ROLE_PERMISSIONS.editor, DEFAULT_ROLE_PERMISSIONS.owner, DEFAULT_ROLE_PERMISSIONS.admin]) {
      const got = effectivePermissions(DEFAULT_ROLE_PERMISSIONS.viewer, wsPerms);
      expect(got).not.toContain('editor.advanced');
      expect(got).not.toContain('workflow.admin');
      expect(got).not.toContain('admin.users');
      expect(got).not.toContain('editor.dml');
      expect(got).not.toContain('editor.ddl');
      expect(got).not.toContain('editor.grant');
      expect(got).not.toContain('schema.migrate');
      expect(got).not.toContain('secrets.view');
      expect(got).not.toContain('workspace.members');
      expect(got).not.toContain('workspace.settings');
      expect(new Set(got)).toEqual(new Set(DEFAULT_ROLE_PERMISSIONS.viewer));
    }
  });

  it('caps an editor account at editor permissions even with workspace owner role', () => {
    const got = effectivePermissions(DEFAULT_ROLE_PERMISSIONS.editor, DEFAULT_ROLE_PERMISSIONS.owner);
    expect(got).toContain('editor.ddl');
    expect(got).toContain('editor.dml');
    expect(got).not.toContain('editor.grant');
    expect(got).not.toContain('schema.migrate');
    expect(got).not.toContain('secrets.delete');
    expect(got).not.toContain('workspace.members');
    expect(got).not.toContain('utility.trace');
    expect(got).not.toContain('utility.dba.control');
    expect(new Set(got)).toEqual(new Set(DEFAULT_ROLE_PERMISSIONS.editor));
  });

  it('scopes an account admin down to viewer workspace permissions when workspace role is viewer', () => {
    const got = effectivePermissions(DEFAULT_ROLE_PERMISSIONS.admin, DEFAULT_ROLE_PERMISSIONS.viewer);
    expect(got).not.toContain('editor.ddl');
    expect(got).not.toContain('editor.dml');
    expect(got).not.toContain('editor.grant');
    expect(got).not.toContain('schema.migrate');
    expect(got).not.toContain('workspace.members');
    expect(got).toContain('schema.browse');
    expect(got).toContain('editor.run');
    // Install permissions still come from the admin account role.
    expect(got).toContain('admin.users');
    expect(got).toContain('admin.roles');
    expect(got).toContain('admin.drivers');
  });

  it('never lends a workspace key through the account role', () => {
    const got = effectivePermissions(DEFAULT_ROLE_PERMISSIONS.owner, DEFAULT_ROLE_PERMISSIONS.viewer);
    expect(got).not.toContain('editor.ddl');
    expect(got).not.toContain('workspace.members');
    expect(got).toContain('editor.advanced');
  });

  it('intersects legacy editor.write on a workspace role against finer account dml/ddl grants without escalating', () => {
    const dmlOnly = effectivePermissions(['editor.run', 'editor.dml'], ['editor.run', 'editor.write']);
    expect(dmlOnly).toContain('editor.dml');
    expect(dmlOnly).not.toContain('editor.ddl');
    expect(dmlOnly).not.toContain('editor.write');

    const ddlOnly = effectivePermissions(['editor.run', 'editor.ddl'], ['editor.run', 'editor.write']);
    expect(ddlOnly).toContain('editor.ddl');
    expect(ddlOnly).not.toContain('editor.dml');

    const viewer = effectivePermissions(DEFAULT_ROLE_PERMISSIONS.viewer, ['editor.run', 'editor.write']);
    expect(viewer).not.toContain('editor.dml');
    expect(viewer).not.toContain('editor.ddl');
    expect(viewer).not.toContain('editor.write');
  });

  it('gives each role its own permissions back when both sides are that role', () => {
    for (const role of ['viewer', 'editor', 'owner'] as const) {
      expect(new Set(effectivePermissions(DEFAULT_ROLE_PERMISSIONS[role], DEFAULT_ROLE_PERMISSIONS[role]))).toEqual(
        new Set(DEFAULT_ROLE_PERMISSIONS[role])
      );
    }
  });

  it('keeps workspace.create admin-only by default', () => {
    for (const role of ['viewer', 'editor', 'owner'] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role]).not.toContain('workspace.create');
    }
    expect(INSTALL_PERMISSIONS.has('workspace.create')).toBe(true);
  });

  it('keeps admin.drivers admin-only, and out of reach of a workspace role', () => {
    // Installing a driver runs npm on the server for every workspace.
    for (const role of ['viewer', 'editor', 'owner'] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role], role).not.toContain('admin.drivers');
    }
    expect(DEFAULT_ROLE_PERMISSIONS.admin).toContain('admin.drivers');
    expect(INSTALL_PERMISSIONS.has('admin.drivers')).toBe(true);
    expect(effectivePermissions(DEFAULT_ROLE_PERMISSIONS.viewer, [...DEFAULT_ROLE_PERMISSIONS.owner, 'admin.drivers'])).not.toContain(
      'admin.drivers'
    );
  });

  it('describes every install permission in the catalog', () => {
    for (const p of INSTALL_PERMISSIONS) expect(PERMISSION_META.some((m) => m.id === p)).toBe(true);
  });
});
