/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * P2 (2026-12-07): access screens spoke PostgreSQL on other engines — the user
 * list coached "PostgreSQL treats a user as a role" on CockroachDB, the create
 * hint said "PostgreSQL: CREATE ON SCHEMA" on CockroachDB, YugabyteDB and
 * Redshift, and Edit → Expiry asked SQL Server and Oracle for a "VALID UNTIL
 * … (Postgres)" date that their SQL never uses.
 */
import { describe, expect, it } from 'vitest';
import { createObjectHint, expiryField, userListCoach } from './engineWording';

describe('access wording names the engine in use', () => {
  it('user-list coaching', () => {
    expect(userListCoach('postgres')).toMatch(/^PostgreSQL treats a user as a role/);
    expect(userListCoach('cockroachdb')).toMatch(/^CockroachDB treats a user as a role/);
    expect(userListCoach('yugabytedb')).toMatch(/^YugabyteDB treats a user as a role/);
    for (const d of ['cockroachdb', 'yugabytedb', 'sqlserver', 'db2', 'oracle']) {
      expect(userListCoach(d)).not.toMatch(/PostgreSQL/);
    }
  });

  it('create-object hint', () => {
    expect(createObjectHint('postgres')).toMatch(/^PostgreSQL: CREATE ON SCHEMA/);
    expect(createObjectHint('cockroachdb')).toMatch(/^CockroachDB: CREATE ON SCHEMA/);
    expect(createObjectHint('yugabytedb')).toMatch(/^YugabyteDB: CREATE ON SCHEMA/);
    expect(createObjectHint('redshift')).toMatch(/^Amazon Redshift: CREATE ON SCHEMA|^Redshift: CREATE ON SCHEMA/);
    expect(createObjectHint('sqlserver')).toMatch(/^SQL Server:/);
    expect(createObjectHint('db2')).toMatch(/^Db2:/);
  });

  it('expiry asks for a value only where the SQL uses one', () => {
    expect(expiryField('postgres')).toMatchObject({ input: true, hint: expect.stringMatching(/VALID UNTIL/) });
    expect(expiryField('postgres').hint).not.toMatch(/\(Postgres\)/);
    expect(expiryField('mysql')).toMatchObject({ input: true, hint: expect.stringMatching(/Days/) });
    expect(expiryField('sqlserver')).toMatchObject({ input: false, hint: expect.stringMatching(/CHECK_EXPIRATION/) });
    expect(expiryField('oracle')).toMatchObject({ input: false, hint: expect.stringMatching(/PASSWORD EXPIRE/) });
    for (const d of ['sqlserver', 'oracle']) expect(expiryField(d).hint).not.toMatch(/VALID UNTIL|Postgres/);
  });
});
