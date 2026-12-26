import { describe, expect, it } from 'vitest';
import { LINT_RULES, lintMigration, type LintFinding } from './migration-lint.js';

const short = (f: LintFinding) => `${f.severity === 'error' ? 'E' : 'W'} ${f.rule}`;
const lint = (sql: string, dialect = 'postgres') => lintMigration(sql, dialect).map(short);

describe('lintMigration', () => {
  it.each<[string, string, string[]]>([
    // Data loss, every engine
    ['postgres', 'DROP TABLE IF EXISTS app.users', ['E drop-table']],
    ['sqlserver', 'DROP DATABASE shop', ['E drop-table']],
    ['mysql', 'ALTER TABLE logs DROP PARTITION p1', ['E drop-table']],
    ['postgres', 'ALTER TABLE users DROP COLUMN IF EXISTS age', ['E drop-column']],
    ['mysql', 'ALTER TABLE users DROP age', ['E drop-column']],
    ['oracle', 'ALTER TABLE users DROP (age, city)', ['E drop-column', 'E drop-column']],
    ['sqlserver', 'ALTER TABLE users DROP ck_age', []],
    ['sqlserver', 'ALTER TABLE users DROP COLUMN age, city', ['E drop-column', 'E drop-column']],
    ['mysql', 'ALTER TABLE users DROP INDEX ix_age, DROP FOREIGN KEY fk_x', []],
    ['mysql', 'ALTER TABLE users DROP COLUMN `check`', ['E drop-column']],
    ['oracle', 'TRUNCATE TABLE logs', ['E truncate']],
    ['postgres', 'UPDATE users SET active = true', ['E no-where']],
    ['postgres', 'UPDATE users SET active = (SELECT true WHERE 1=1)', ['E no-where']],
    ['postgres', "UPDATE users SET note = 'x WHERE y'", ['E no-where']],
    ['postgres', 'UPDATE users SET active = true WHERE id = 1', []],
    ['mysql', 'DELETE FROM users', ['E no-where']],
    ['postgres', 'WITH x AS (SELECT 1) DELETE FROM users', ['E no-where']],
    ['postgres', 'WITH x AS (SELECT 1) SELECT * FROM users FOR UPDATE', []],
    // New columns
    ['postgres', 'ALTER TABLE users ADD COLUMN plan text NOT NULL', ['E add-not-null']],
    ['postgres', "ALTER TABLE users ADD plan text NOT NULL DEFAULT 'free'", []],
    ['mysql', 'ALTER TABLE users ADD COLUMN plan varchar(9) NOT NULL', ['W add-not-null']],
    ['sqlserver', 'ALTER TABLE users ADD a int NULL, b int NOT NULL', ['E add-not-null']],
    ['oracle', 'ALTER TABLE users ADD (a NUMBER(9,2) NOT NULL, b DATE)', ['E add-not-null']],
    ['postgres', 'ALTER TABLE users ADD COLUMN k uuid DEFAULT gen_random_uuid()', ['W table-rewrite']],
    ['postgres', 'ALTER TABLE users ADD COLUMN at timestamptz DEFAULT now()', []],
    ['postgres', 'ALTER TABLE users ADD COLUMN email text UNIQUE', ['W blocking-constraint']],
    // Changed columns
    ['postgres', 'ALTER TABLE users ALTER COLUMN age TYPE bigint', ['W change-type']],
    ['sqlserver', 'ALTER TABLE users ALTER COLUMN age bigint NOT NULL', ['W change-type']],
    ['mysql', 'ALTER TABLE users MODIFY age bigint', ['W change-type']],
    ['mysql', 'ALTER TABLE users CHANGE age years bigint', ['W rename', 'W change-type']],
    ['mysql', 'ALTER TABLE users CHANGE age age bigint', ['W change-type']],
    ['oracle', 'ALTER TABLE users MODIFY (age NUMBER(20))', ['W change-type']],
    ['postgres', 'ALTER TABLE users ALTER age SET NOT NULL', ['W set-not-null']],
    ['postgres', 'ALTER TABLE users ALTER age SET DEFAULT 0', []],
    ['postgres', 'ALTER TABLE users RENAME COLUMN age TO years', ['W rename']],
    ['postgres', 'ALTER TABLE users RENAME TO people', ['W rename']],
    ['postgres', 'ALTER TABLE users RENAME CONSTRAINT a TO b', []],
    ['sqlserver', "EXEC sp_rename 'users.age', 'years', 'COLUMN'", ['W rename']],
    // Locks
    ['postgres', 'CREATE INDEX ix ON users (age)', ['W blocking-index']],
    ['postgres', 'CREATE UNIQUE INDEX CONCURRENTLY ix ON users (age)', []],
    ['mysql', 'CREATE INDEX ix ON users (age)', []],
    ['cockroachdb', 'CREATE INDEX ix ON users (age)', []],
    ['sqlserver', 'CREATE NONCLUSTERED INDEX ix ON dbo.users (age)', ['W blocking-index']],
    ['azuresql', 'CREATE INDEX ix ON dbo.users (age) WITH (ONLINE = ON)', []],
    ['oracle', 'CREATE INDEX ix ON users (age) ONLINE', []],
    ['postgres', 'DROP INDEX ix', ['W blocking-index']],
    ['postgres', 'ALTER TABLE o ADD CONSTRAINT fk FOREIGN KEY (u) REFERENCES users (id)', ['W blocking-constraint']],
    ['postgres', 'ALTER TABLE o ADD CONSTRAINT fk FOREIGN KEY (u) REFERENCES users (id) NOT VALID', []],
    ['postgres', 'ALTER TABLE o ADD CONSTRAINT pk PRIMARY KEY (id)', ['W blocking-constraint']],
    ['postgres', 'ALTER TABLE o ADD CONSTRAINT pk PRIMARY KEY USING INDEX ix', []],
    ['postgres', 'VACUUM FULL users', ['W table-rewrite']],
  ])('%s: %s', (dialect, sql, expected) => {
    expect(lint(sql, dialect)).toEqual(expected);
  });

  it('leaves tables the script itself creates alone', () => {
    expect(lint(`
      CREATE TABLE IF NOT EXISTS app.t (id int);
      CREATE INDEX ix ON app.t (id);
      ALTER TABLE app.t ADD COLUMN n int NOT NULL;
      UPDATE app.t SET n = 1;
      DROP TABLE t;`)).toEqual([]);
  });

  it('refuses CONCURRENTLY inside a transaction, and only there', () => {
    const index = 'CREATE INDEX CONCURRENTLY ix ON users (age);';
    expect(lint(`BEGIN; ${index} COMMIT;`)).toEqual(['E concurrently-in-transaction']);
    expect(lint(`BEGIN; SELECT 1; COMMIT; ${index}`)).toEqual([]);
  });

  it('accepts NOT NULL once a check has been validated', () => {
    expect(lint(`
      ALTER TABLE users ADD CONSTRAINT c CHECK (age IS NOT NULL) NOT VALID;
      ALTER TABLE users VALIDATE CONSTRAINT c;
      ALTER TABLE users ALTER COLUMN age SET NOT NULL;`)).toEqual([]);
  });

  it('reports the line of the statement, past comments and CRLF', () => {
    expect(lintMigration('-- note\r\nSELECT 1;\r\n\r\n-- why\r\nDROP TABLE a;', 'postgres')[0]?.line).toBe(5);
  });

  it('does not read comments, strings or routine bodies as statements', () => {
    expect(lint(`-- DROP TABLE a;
      /* DROP TABLE b; */
      INSERT INTO log VALUES ('DROP TABLE c;');
      CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN DELETE FROM t; END $$;`)).toEqual([]);
  });

  it('ignores a rule on one statement, or in the whole file', () => {
    const two = 'DROP TABLE b;\nTRUNCATE c;';
    expect(lint(`-- fox-lint-ignore drop-table -- empty since May\n${two}`)).toEqual(['E truncate']);
    expect(lint(`-- fox-lint-ignore truncate\n${two}`)).toEqual(['E drop-table', 'E truncate']);
    expect(lint(`-- fox-lint-ignore\n${two}`)).toEqual(['E truncate']);
    expect(lint(`-- fox-lint-ignore-file drop-table, truncate\n${two}`)).toEqual([]);
  });

  it('checks every batch of a SQL Server script', () => {
    expect(lint('SELECT 1\nGO\nDROP TABLE a\nGO\nTRUNCATE TABLE b\nGO', 'sqlserver')).toEqual(['E drop-table', 'E truncate']);
  });

  it('reads SQL Server statements that no ; separates', () => {
    const found = lintMigration(
      `IF OBJECT_ID('a') IS NOT NULL DROP TABLE a
UPDATE t SET n = 1
SELECT * FROM t WHERE n = 1
ALTER TABLE t ADD CONSTRAINT fk FOREIGN KEY (n) REFERENCES u (n) ON DELETE CASCADE
MERGE t USING u ON t.n = u.n WHEN MATCHED THEN UPDATE SET n = 2;
CREATE TABLE #tmp (n int)
DROP TABLE #tmp
GRANT SELECT, DELETE ON u TO reader
-- fox-lint-ignore no-where
DELETE FROM u
GO
CREATE PROCEDURE p AS
DELETE FROM u
GO
DELETE FROM u`,
      'sqlserver',
    );
    expect(found.map((f) => `${f.line} ${f.rule}`)).toEqual(['1 drop-table', '2 no-where', '15 no-where']);
  });

  it('does not let a comment after a statement excuse the next one', () => {
    expect(lint('SELECT 1; -- fox-lint-ignore\nDROP TABLE b;')).toEqual(['E drop-table']);
  });

  it('describes every rule', () => {
    for (const text of Object.values(LINT_RULES)) expect(text).toMatch(/\S/);
  });
});
