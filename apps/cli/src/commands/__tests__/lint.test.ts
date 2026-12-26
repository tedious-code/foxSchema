import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lintFiles, runLint } from '../lint';

let dir: string;
let out: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fox-lint-'));
  mkdirSync(join(dir, 'v2'));
  writeFileSync(join(dir, '1_add.up.sql'), 'ALTER TABLE a ADD COLUMN b int;\nCREATE INDEX ix ON a (b);');
  writeFileSync(join(dir, '1_add.down.sql'), 'DROP TABLE a;');
  writeFileSync(join(dir, 'v2', 'drop, all.sql'), 'DROP TABLE a;');
  writeFileSync(join(dir, 'notes.txt'), 'DROP TABLE a;');
  out = [];
  vi.spyOn(console, 'log').mockImplementation((line = '') => void out.push(String(line)));
  vi.spyOn(console, 'error').mockImplementation((line = '') => void out.push(String(line)));
  process.exitCode = undefined;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

/** What the command exits with. */
function lint(paths: string[], opts: Parameters<typeof runLint>[1] = {}): number {
  process.exitCode = undefined;
  runLint(paths, { dialect: 'postgres', ...opts });
  return Number(process.exitCode ?? 0);
}

describe('foxschema lint', () => {
  it('reads the .sql files of a folder, and a rollback script only by name', () => {
    expect(lintFiles([dir])).toEqual([join(dir, '1_add.up.sql'), join(dir, 'v2', 'drop, all.sql')]);
    expect(lintFiles([join(dir, '1_add.down.sql')])).toHaveLength(1);
  });

  it('fails on what --fail-on says', () => {
    const warns = join(dir, '1_add.up.sql');
    expect(lint([warns])).toBe(0);
    expect(lint([warns], { failOn: 'warning' })).toBe(1);
    expect(lint([dir])).toBe(1);
    expect(lint([dir], { failOn: 'none' })).toBe(0);
    expect(lint([])).toBe(0);
  });

  it('exits 2 when it could not check', () => {
    expect(lint([join(dir, 'missing.sql')])).toBe(2);
    expect(lint([dir], { dialect: undefined })).toBe(2);
    expect(lint([dir], { dialect: 'mongodb' })).toBe(2);
    expect(lint([dir], { format: 'xml' })).toBe(2);
    expect(lint([dir], { failOn: 'errors' })).toBe(2);
  });

  it('writes GitHub annotations with the path escaped', () => {
    lint([join(dir, 'v2')], { format: 'github' });
    expect(out[0]).toMatch(/^::error file=.*drop%2C all\.sql,line=1,title=foxschema drop-table::DROP TABLE removes a/);
  });

  it('writes JSON a script can read', () => {
    lint([dir], { format: 'json' });
    expect(JSON.parse(out.join('\n'))).toMatchObject([{ rule: 'blocking-index', line: 2 }, { rule: 'drop-table' }]);
  });
});
