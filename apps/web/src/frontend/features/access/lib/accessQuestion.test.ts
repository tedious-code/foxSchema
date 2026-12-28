/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { ASSISTANT_MAX_REPORT } from '@foxschema/shared';
import { buildAccessReport, resolveEffectiveAccess, type DbPrincipal, type DbPrivilege } from '@foxschema/ui-shared';
import { describeAccessReport, describeEffective, describeWhoCanAccess } from './accessQuestion';

const user = (name: string, over: Partial<DbPrincipal> = {}): DbPrincipal => ({
  name, kind: 'user', canLogin: true, memberOf: [], members: [], ...over,
});
const grant = (over: Partial<DbPrivilege>): DbPrivilege => ({
  grantee: 'ann', privilege: 'SELECT', objectType: 'TABLE', objectSchema: 'app', objectName: 'pay',
  grantable: false, grantor: null, state: 'grant', ...over,
});

describe('what the AI is told about access', () => {
  it('says which role a right comes through, so the fix lands there', () => {
    const principals = [user('ann', { memberOf: ['reader'] }), user('reader', { kind: 'role' })];
    const privileges = [
      grant({ grantee: 'reader' }),
      grant({ privilege: 'UPDATE', objectType: 'COLUMN', columnName: 'note', grantable: true }),
    ];
    const text = describeEffective(resolveEffectiveAccess({ principal: 'ann', principals, privileges }), 'postgres');
    expect(text).toContain('Access of ann on postgres');
    expect(text).toContain('- app.pay: SELECT through role reader');
    expect(text).toContain('- app.pay (column note): UPDATE granted directly, may pass it on');
  });

  it('counts what it leaves out, and always fits', () => {
    const principals = Array.from({ length: 3000 }, (_, i) => user(`user_with_a_long_name_${i}`, { superuser: true }));
    const text = describeAccessReport(buildAccessReport({ principals, privileges: [] }), 'oracle');
    expect(text).toContain('(2940 more users and roles not listed)');
    expect(text).toContain('(2940 more findings not listed)');
    expect(text.length).toBeLessThan(ASSISTANT_MAX_REPORT);
  });

  it('says so when nobody reaches the object', () => {
    expect(describeWhoCanAccess('app.pay', [], 'mysql')).toContain('Nobody, as far as the catalog shows');
  });
});
