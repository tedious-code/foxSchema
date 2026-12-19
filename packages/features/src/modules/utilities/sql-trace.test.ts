/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { redactSqlText } from './sql-trace';

describe('redactSqlText', () => {
  it.each([
    ["ALTER USER app IDENTIFIED BY \"S3cret!\"", 'ALTER USER app IDENTIFIED BY \'***\''],
    ['CREATE USER app IDENTIFIED BY hunter2', "CREATE USER app IDENTIFIED BY '***'"],
    ["CREATE USER 'a'@'%' IDENTIFIED WITH caching_sha2_password BY 'p@ss'", "CREATE USER 'a'@'%' IDENTIFIED WITH caching_sha2_password BY '***'"],
    ["CREATE ROLE r LOGIN PASSWORD 'it''s secret'", "CREATE ROLE r LOGIN PASSWORD '***'"],
    ["ALTER LOGIN app WITH PASSWORD = 'N3w!'", "ALTER LOGIN app WITH PASSWORD = '***'"],
    ["CREATE SECRET s (TYPE S3, KEY_ID 'AKIA1', SECRET 'abc')", "CREATE SECRET s (TYPE S3, KEY_ID '***', SECRET '***')"],
    ["SELECT * FROM dblink('host=db user=u password=pw1;', 'q')", "SELECT * FROM dblink('host=db user=u password=***;', 'q')"],
    ["COPY t FROM 's3://key:secret@bucket/x'", "COPY t FROM 's3://key:***@bucket/x'"],
    ['AUTH default s3cr3t', 'AUTH ***'],
  ])('%s', (input, expected) => {
    expect(redactSqlText(input)).toBe(expected);
  });

  it('handles hostile input in linear time', () => {
    // The SQL editor redacts every run it saves, in the browser, so a large
    // script must not hang the tab.
    const t0 = Date.now();
    redactSqlText('IDENTIFIED '.repeat(50000));
    redactSqlText('SET PASSWORD FOR x '.repeat(50000));
    redactSqlText('a'.repeat(200000));
    redactSqlText(('a'.repeat(1000) + ':').repeat(200));
    redactSqlText("CREATE USER a PASSWORD '" + "''".repeat(50000));
    redactSqlText('ACL SETUSER ' + '>x '.repeat(50000));
    redactSqlText('db.changeUserPassword("x", '.repeat(20000));
    redactSqlText("db.changeUserPassword('" + 'a'.repeat(200000));
    redactSqlText("ALTER ROLE r PASSWORD E'" + '\\x'.repeat(50000));
    redactSqlText('{ pwd: `' + '\\`'.repeat(50000));
    redactSqlText('password '.repeat(50000));
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('leaves ordinary SQL alone', () => {
    const sql = "SELECT id, name FROM users WHERE email = 'a@x' AND status = 'paid'";
    expect(redactSqlText(sql)).toBe(sql);
  });

  it('leaves a column named password, and PASSWORD EXPIRE, readable', () => {
    for (const sql of [
      'SELECT id, password FROM users WHERE password IS NULL',
      'ALTER USER app PASSWORD EXPIRE',
      // Review S8: these were mangled into `password '***'`.
      'SELECT id FROM users ORDER BY password DESC',
      "SELECT id FROM users WHERE password <> ''",
      "SELECT password || 'x' FROM users",
      'SELECT password FROM users',
      'SELECT u.password, u.id FROM users u ORDER BY password ASC LIMIT 10',
    ]) {
      expect(redactSqlText(sql)).toBe(sql);
    }
  });

  // Every account statement the Access screens generate, per dialect, plus the
  // forms a user types by hand: none may keep its password.
  it.each([
    // Postgres, YugabyteDB, CockroachDB
    "CREATE ROLE x WITH LOGIN PASSWORD 'topsecret'",
    "ALTER ROLE x WITH ENCRYPTED PASSWORD 'topsecret'",
    "CREATE USER MAPPING FOR app SERVER s OPTIONS (user 'u', password 'topsecret')",
    // Redshift
    "ALTER USER x PASSWORD 'topsecret' VALID UNTIL '2030-01-01'",
    // SQL Server, Azure SQL
    "CREATE LOGIN x WITH PASSWORD = 'topsecret', CHECK_POLICY = ON",
    "ALTER LOGIN x WITH PASSWORD = 'n3w' OLD_PASSWORD = 'topsecret'",
    // MySQL, MariaDB, TiDB
    "CREATE USER 'x'@'%' IDENTIFIED BY 'topsecret'",
    "ALTER USER 'x'@'%' IDENTIFIED BY 'n3w' REPLACE 'topsecret'",
    "SET PASSWORD FOR 'x'@'%' = 'topsecret'",
    "SET PASSWORD = 'topsecret'",
    "CREATE USER 'x'@'%' IDENTIFIED WITH mysql_native_password AS '*topsecret'",
    // Oracle
    'CREATE USER x IDENTIFIED BY "topsecret"',
    'ALTER USER x IDENTIFIED BY n3w REPLACE topsecret',
    // ClickHouse
    "CREATE USER x IDENTIFIED WITH sha256_password BY 'topsecret'",
    "CREATE USER x IDENTIFIED BY 'topsecret'",
    "ALTER USER x IDENTIFIED WITH plaintext_password BY 'topsecret'",
    // Db2: a connect, and the OS password command the Access screen hands out
    'CONNECT TO sample USER app USING topsecret',
    `bash -lc 'echo "app:topsecret" | chpasswd'`,
    // Redis
    'ACL SETUSER app on >topsecret ~* +@all',
    'CONFIG SET requirepass topsecret',
    'CONFIG SET masterauth topsecret',
    // MongoDB, as a command document and as a shell call
    '{ "createUser": "app", "pwd": "topsecret", "roles": [] }',
    "db.updateUser('app', { pwd: 'topsecret' })",
    // Review S8: MongoDB's changeUserPassword and createUser, Redis ACL hashes, PostgreSQL E''.
    "db.changeUserPassword('bob', 'topsecret')",
    'db.changeUserPassword("bob","topsecret")',
    "db.createUser({ user: 'bob', pwd: 'topsecret', roles: [] })",
    'db.createUser({user:"bob",pwd:`topsecret`,roles:[]})',
    'ACL SETUSER app on #topsecret ~* +@all',
    'ACL SETUSER app !topsecret',
    "ALTER ROLE app PASSWORD E'topsecret\\'s' VALID UNTIL 'infinity'",
  ])('hides the password in %s', (sql) => {
    expect(redactSqlText(sql)).not.toContain('topsecret');
  });

  it('never returns the secret, wherever it sits', () => {
    for (const sql of [
      "alter user x identified by 'topsecret'",
      "CREATE USER u WITH PASSWORD 'topsecret' VALID UNTIL 'infinity'",
      'mysql://root:topsecret@db:3306/app',
    ]) {
      expect(redactSqlText(sql), sql).not.toContain('topsecret');
    }
  });

  it('keeps the sign of each Redis ACL password rule and the rest of the statement (review S8)', () => {
    expect(redactSqlText('ACL SETUSER app on >pw1 <pw2 #abc !def ~* +@all')).toBe('ACL SETUSER app on >*** <*** #*** !*** ~* +@all');
    expect(redactSqlText("db.changeUserPassword('bob', 'hunter2')")).toBe(`db.changeUserPassword('bob', "***")`);
  });
});


describe('passwords in ODBC / ADO / libpq connection strings (security audit 2026-12)', () => {
  it.each([
    "SELECT * FROM OPENROWSET('SQLNCLI','Server=x;Uid=sa;Pwd=topsecret;','SELECT 1')",
    "SELECT * FROM OPENROWSET('SQLNCLI','Server=x;Uid=sa;Pwd=\"topsecret\";','SELECT 1')",
    "SELECT * FROM OPENROWSET('MSDASQL','Driver={SQL Server};Server=x;UID=sa;PWD={top;secret};','SELECT 1')",
    "SELECT * FROM OPENROWSET('MSDASQL','DRIVER=x;UID=sa;PWD = topsecret;','SELECT 1')",
    "SELECT * FROM OPENDATASOURCE('SQLNCLI','Data Source=x;User ID=sa;Password=top secret').db.dbo.t",
    "SELECT * FROM OPENDATASOURCE('SQLNCLI','Data Source=x;User ID=sa;Password=\"topsecret\"').db.dbo.t",
    "SELECT * FROM OPENROWSET('SQLNCLI','Server=x;Uid=sa;Pwd=''topsecret'';','SELECT 1')",
    "SELECT dblink_connect('host=x password=''top secret''')",
  ])('hides the password in %s', (sql) => {
    const out = redactSqlText(sql);
    expect(out).not.toContain('topsecret');
    expect(out).not.toContain('secret');
  });

  it('stays linear on hostile connection strings', () => {
    const t0 = Date.now();
    redactSqlText(';password='.repeat(30000));
    redactSqlText('pwd={' + 'a'.repeat(200000));
    redactSqlText("pwd=''" + "a'".repeat(100000));
    redactSqlText('pwd="' + '""'.repeat(100000));
    redactSqlText("'" + ' '.repeat(200000) + 'x');
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('keeps the rest of the connection string', () => {
    expect(redactSqlText("OPENROWSET('SQLNCLI','Server=x;Uid=sa;Pwd=p w;Database=d','q')")).toBe(
      "OPENROWSET('SQLNCLI','Server=x;Uid=sa;Pwd=***;Database=d','q')",
    );
  });
});
