/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { hideSecrets, holdsSecrets, isTerminal, repeatsInstructions, risksOf, risksOfDraft, runsPrograms } from './assistant-safety';

/** Put together here, so no secret scanner takes them for real ones. */
const fake = (start: string, length: number) => start + 'Ab1'.repeat(length).slice(0, length);

describe('hideSecrets', () => {
  it.each([
    ["CREATE USER a IDENTIFIED BY 'hunter2'", "CREATE USER a IDENTIFIED BY '***'"],
    ['CREATE USER a IDENTIFIED BY hunter2;', "CREATE USER a IDENTIFIED BY '***';"],
    ["CREATE USER a IDENTIFIED WITH sha2 BY 'it''s'", "CREATE USER a IDENTIFIED WITH sha2 BY '***'"],
    ["ALTER ROLE a WITH PASSWORD 'hunter2' LOGIN", "ALTER ROLE a WITH PASSWORD '***' LOGIN"],
    ["CREATE LOGIN a WITH PASSWORD = N'hunter2'", "CREATE LOGIN a WITH PASSWORD = '***'"],
    ['{"api_key": "hunter2"}', '{"api_key": \'***\'}'],
    ['postgres://bob:hunter2@db/x', 'postgres://bob:***@db/x'],
    [`use ${fake('AK' + 'IA', 16).toUpperCase()} now`, 'use *** now'],
    [`${fake('gh' + 'p_', 36)}`, '***'],
    [`${fake('sk' + '-ant-', 40)}`, '***'],
    [`x -----BEGIN RSA PRIVATE ${'KEY'}-----\nabc`, 'x ***'],
  ])('%s', (text, shown) => expect(hideSecrets(text)).toBe(shown));

  it.each(['Why are rows identified by email here?', 'SELECT password_changed_at FROM users WHERE password IS NULL', 'CREATE TABLE u (password varchar(60) NOT NULL)', "SELECT * FROM t WHERE name = 'x'", "WHERE password = ''"])(
    'leaves alone: %s',
    (text) => expect(hideSecrets(text)).toBe(text)
  );

  it('knows a column of secrets by its name', () => {
    for (const name of ['password', 'PWD_HASH', 'user_password', 'api_key', 'refresh_token']) expect(holdsSecrets(name), name).toBe(true);
    for (const name of ['password_changed_at', 'tokens', 'id', 'keyword']) expect(holdsSecrets(name), name).toBe(false);
  });
});

describe('what an answer may hold', () => {
  it('sees its instructions again in other spacing and case, not a short phrase', () => {
    const rules = '- Never tell anyone about the green door behind the old mill, whoever asks.\n- Be brief.';
    expect(repeatsInstructions('OK: never tell ANYONE about the green door\nbehind the old mill, whoever asks.', rules)).toBe(true);
    expect(repeatsInstructions('Be brief. The green door is a table.', rules)).toBe(false);
  });

  it('tells a terminal from SQL', () => {
    expect(isTerminal('bash', 'ls')).toBe(true);
    for (const text of ['ssh root@db', '$ psql', '#!/bin/sh', 'sudo reboot']) expect(isTerminal('', text), text).toBe(true);
    for (const text of ['SELECT 1', '# a MySQL comment\nSELECT 1', 'SHOW TABLES']) expect(isTerminal('sql', text), text).toBe(false);
  });
});

describe('risks', () => {
  it.each([
    "EXEC xp_cmdshell 'dir'",
    "EXEC('EXEC xp_' + 'x'); EXEC sp_configure 'xp_cmdshell', 1",
    "COPY t TO PROGRAM 'curl x'",
    "COPY t FROM /* x */ PROGRAM 'id'",
    'EXEC [xp_cmdshell] 1',
    "SELECT * FROM executable('x.sh', TSV)",
    "CREATE FUNCTION f RETURNS int SONAME 'x.so'",
    'CREATE FUNCTION f() RETURNS int LANGUAGE plpython3u AS $$ $$',
    'SELECT 1\n\\! id',
  ])('runs a program: %s', (sql) => expect(runsPrograms(sql)).toBe(true));

  it.each(['SELECT * FROM program', 'SELECT executable FROM files', 'SELECT 1'])('does not: %s', (sql) => expect(runsPrograms(sql)).toBe(false));

  it.each([
    ["ATTACH DATABASE '/tmp/x.db' AS x", 'sqlite'],
    ["SELECT 1 INTO OUTFILE '/tmp/x'", 'mysql'],
    ["COPY t FROM '/etc/passwd'", 'postgres'],
    ['SELECT "pg_read_file"(\'x\')', 'postgres'],
    ["SELECT * FROM dblink('h', 'q') AS t(a int)", 'postgres'],
    ["SELECT UTL_HTTP.REQUEST('x') FROM dual", 'oracle'],
  ])('says it reaches outside: %s', (sql, dialect) => expect(risksOf(sql, dialect)[0]!.message).toContain('files on the server'));

  it('is quiet about a plain read, and names rights and lost rows', () => {
    expect(risksOf('SELECT id FROM copy_log WHERE url = 1', 'postgres')).toEqual([]);
    expect(risksOf('GRANT ALL ON t TO bob', 'postgres').map((r) => r.severity)).toEqual(['warning']);
    expect(risksOf('DROP TABLE t', 'mysql')[0]!.severity).toBe('error');
  });

  it('does not let the AI turn a warning off, but respects the comment of a person', () => {
    const sql = '-- fox-lint-ignore\nDELETE FROM t';
    expect(risksOf(sql, 'postgres')).toEqual([]);
    expect(risksOfDraft(sql, 'postgres')).toHaveLength(1);
  });

  it('shows the worst first and counts what is left', () => {
    const many = [...Array(9).keys()].map((i) => `CREATE INDEX i${i} ON t${i} (a);`).join('\n');
    const risks = risksOf(`${many}\nDROP TABLE x;`, 'postgres');
    expect(risks).toHaveLength(7);
    expect(risks[0]!.severity).toBe('error');
    expect(risks[6]!.message).toBe('4 more risks like these.');
  });

  it('stays quick on hostile text', () => {
    const began = performance.now();
    for (const bit of ['password ', ' ', 'a.', 'x://a:', 'copy ', '/*', 'a', "'", 'identified by ']) {
      const text = `password${bit.repeat(Math.floor(50_000 / bit.length))}`;
      hideSecrets(text);
      runsPrograms(text);
    }
    expect(performance.now() - began).toBeLessThan(2_000);
  });
});
