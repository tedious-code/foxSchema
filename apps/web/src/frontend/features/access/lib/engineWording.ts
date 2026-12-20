/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Engine-specific sentences on the access screens, each naming the engine in
 * use. They were written for PostgreSQL and shown to its whole family —
 * CockroachDB read "PostgreSQL treats a user as a role" — and the expiry field
 * asked SQL Server and Oracle for a PostgreSQL `VALID UNTIL` date.
 */
import { dialectFamily } from '@foxschema/ui-shared';
import { dialectLabel } from '@/shared/lib/dialectLabel';
import { accessCapabilities } from './access';

/** Short, dialect-specific coaching shown after a connection is chosen. */
export function userListCoach(dialect: string): string | null {
  const d = dialect.toLowerCase();
  if (d === 'postgres' || d === 'cockroachdb' || d === 'yugabytedb') {
    return `${dialectLabel(d)} treats a user as a role with LOGIN. The list shows Name, Type, Roles, and whether login is allowed.`;
  }
  if (d === 'redshift') {
    return 'Redshift uses USER and GROUP (not ROLE). Prefer groups for shared privileges, then grant the group to users.';
  }
  if (['mysql', 'mariadb', 'tidb'].includes(d)) {
    return 'Accounts are identified as name@host. The same username with a different host is a different account — Host is required when adding a user.';
  }
  if (dialectFamily(d) === 'sqlserver') {
    return 'SQL Server separates server LOGIN from database USER. Add user generates both statements — run the login against master, then the user against this database.';
  }
  if (d === 'oracle') {
    return 'Oracle needs CREATE SESSION to log in (included in Add user). Rename is not supported here; Drop can optionally CASCADE owned objects.';
  }
  if (d === 'db2') {
    return 'Db2 authenticates OS / LDAP logins — there is no CREATE USER. Add user (OS) creates the Linux account and GRANT CONNECT. Edit → Set password / Disable login / Enable login emit docker steps (chpasswd, passwd -l / -u). Grant access assigns table privileges.';
  }
  if (d === 'clickhouse') {
    return 'ClickHouse supports create / rename / drop here. Account lock (disable) is not available — drop or revoke privileges instead.';
  }
  return 'Review the user and role list, choose Add / Edit / Drop, then copy the SQL preview. Fox Schema never applies it for you.';
}

/**
 * What "create-object" means on this dialect — shown so the reader is not
 * surprised when Preview SQL does not say CREATE VIEW separately.
 */
export function createObjectHint(dialect: string): string {
  const caps = accessCapabilities(dialect);
  const family = caps.schemaScope ? 'schema' : caps.databaseScope ? 'database' : 'objects';
  const d = dialect.toLowerCase();
  if (dialectFamily(d) === 'postgres') {
    return `${dialectLabel(d)}: CREATE ON SCHEMA (covers new tables/views/routines in that schema). Fine-grained CREATE VIEW/PROC are not separate grants.`;
  }
  if (dialectFamily(d) === 'mysql') {
    return 'MySQL/MariaDB: CREATE (and related DDL) on database.* — there is no separate schema CREATE privilege.';
  }
  if (dialectFamily(d) === 'sqlserver') {
    return 'SQL Server: CREATE TABLE is database-scoped (GRANT CREATE TABLE TO …). Schema OBJECT grants cover existing objects.';
  }
  if (d === 'oracle') {
    return 'Oracle: CREATE TABLE / CREATE VIEW / … are system privileges (WITH ADMIN OPTION), not ON SCHEMA grants.';
  }
  if (d === 'db2') {
    return 'Db2: CREATEIN ON SCHEMA (or CREATETAB ON DATABASE) — one create privilege, not per object kind.';
  }
  return `This dialect grants create rights at the ${family} level via create-object.`;
}

/**
 * Edit → Expiry. Only the MySQL and PostgreSQL families put a value in their
 * SQL; SQL Server turns on CHECK_EXPIRATION for the LOGIN and Oracle expires
 * the password now, so there is nothing to type and the hint says what runs.
 */
export function expiryField(dialect: string): { input: boolean; hint: string; placeholder?: string } {
  const d = dialect.toLowerCase();
  if (dialectFamily(d) === 'mysql') {
    return { input: true, hint: 'Days until password must change (leave empty for next-login expiry).', placeholder: '90' };
  }
  if (dialectFamily(d) === 'sqlserver') {
    return { input: false, hint: 'SQL Server enforces the password policy expiry on the server LOGIN (CHECK_EXPIRATION ON); there is no date to set.' };
  }
  if (d === 'oracle') {
    return { input: false, hint: 'Oracle expires the password now (PASSWORD EXPIRE): the user sets a new one at next login.' };
  }
  return { input: true, hint: 'ISO timestamp for VALID UNTIL, or leave empty for infinity.', placeholder: '2027-12-31' };
}
