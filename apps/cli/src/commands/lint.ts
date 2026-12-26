import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import chalk from 'chalk';
import { SQL_DIALECT_KEYS, hasSqlDialect } from '@foxschema/db';
import { LINT_RULES, lintMigration, type LintFinding } from '@foxschema/features';

export interface LintOptions {
  dialect?: string;
  format?: string;
  failOn?: string;
  rules?: boolean;
}

type FileFinding = LintFinding & { file: string };

/** A rollback script drops what its migration added; that is its job. */
const ROLLBACK = /(^|[._-])(down|rollback|undo)\.sql$/i;

/** The files to read. A folder gives its .sql files, without rollback scripts; a file named outright is always read. */
export function lintFiles(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    if (path === '-' || !statSync(path).isDirectory()) return [path];
    return readdirSync(path, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.sql$/i.test(name) && !ROLLBACK.test(name))
      .sort()
      .map((name) => join(path, name));
  });
}

/** One GitHub annotation, shown on the line in the pull request. */
function githubLine(f: FileFinding): string {
  const text = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const property = (s: string) => text(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
  return `::${f.severity} file=${property(f.file)},line=${f.line},title=${property(`foxschema ${f.rule}`)}::${text(`${f.message} ${f.fix}`)}`;
}

function show(findings: FileFinding[], files: number): void {
  for (const f of findings) {
    const level = f.severity === 'error' ? chalk.red('error') : chalk.yellow('warning');
    console.log(`${chalk.bold(`${f.file}:${f.line}`)}  ${level}  ${f.message} ${chalk.dim(f.rule)}`);
    console.log(`  ${chalk.dim(f.fix)}`);
  }
  if (findings.length > 0) console.log();
  const errors = findings.filter((f) => f.severity === 'error').length;
  console.log(`${files} file(s) checked: ${errors} error(s), ${findings.length - errors} warning(s).`);
}

/** `lint` — read migration files for what they would break. Exit 0 = passed, 1 = findings, 2 = could not check. */
export function runLint(paths: string[], opts: LintOptions): void {
  if (opts.rules) {
    for (const [rule, what] of Object.entries(LINT_RULES)) console.log(`${chalk.bold(rule.padEnd(28))} ${what}`);
    return;
  }
  const { format = 'text', failOn = 'error' } = opts;
  const refuse = (message: string) => {
    console.error(chalk.red(message));
    process.exitCode = 2;
  };
  if (!opts.dialect || !hasSqlDialect(opts.dialect.toLowerCase())) {
    return refuse(`Say which database the files are for: --dialect ${SQL_DIALECT_KEYS.join(' | ')}`);
  }
  if (!['text', 'json', 'github'].includes(format)) return refuse('--format is text, json or github.');
  if (!['error', 'warning', 'none'].includes(failOn)) return refuse('--fail-on is error, warning or none.');

  let findings: FileFinding[];
  let files: string[];
  try {
    files = lintFiles(paths);
    findings = files.flatMap((path) => {
      const inside = relative('.', path);
      const file = path === '-' ? 'stdin' : (inside.startsWith('..') ? path : inside).replaceAll('\\', '/');
      return lintMigration(readFileSync(path === '-' ? 0 : path, 'utf8').replace(/^\uFEFF/, ''), opts.dialect!).map((f) => ({ file, ...f }));
    });
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }

  if (format === 'json') console.log(JSON.stringify(findings, null, 2));
  else if (format === 'github') {
    for (const f of findings) console.log(githubLine(f));
    console.log(`${files.length} file(s) checked, ${findings.length} finding(s).`);
  } else show(findings, files.length);

  if (findings.some((f) => failOn === 'warning' || (failOn === 'error' && f.severity === 'error'))) process.exitCode = 1;
}
