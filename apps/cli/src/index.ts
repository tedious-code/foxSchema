#!/usr/bin/env node
import { Command } from 'commander';
import chalk from 'chalk';
import { friendlyError } from './format/friendlyError';
import { runSetup } from './commands/setup';
import { runDoctor } from './commands/doctor';
import { runResetPassword } from './commands/reset-password';
import { addConnection, listConnections, removeConnection } from './commands/connections';
import { runCompare } from './commands/compare';
import { runLint } from './commands/lint';
import { runMcp } from './commands/mcp';
import { runSnapshot } from './commands/snapshot';
import { runMigrate } from './commands/migrate';
import { runSearch } from './commands/search';
import { listHistory, showHistory } from './commands/history';
import { runOpen, runStop } from './commands/open';
import { runServe } from './commands/serve';
import { runDrivers } from './commands/drivers';
import { runShortcut } from './commands/shortcut';
import { runUiCommand } from './commands/ui';
import { VERSION } from './version';
import { registerDb2 } from '@foxschema/db-db2';

// Db2 is an add-on to @foxschema/db; the CLI always ships it (ibm_db itself
// stays an opt-in driver: `foxschema drivers install db2`).
registerDb2();

/** Shared connection-ref options (saved name or inline) for single-connection commands. */
function withRefOptions(cmd: import('commander').Command): import('commander').Command {
  return cmd
    .option('--connection <name>', 'saved connection name or id')
    .option('--dialect <dialect>', 'inline: dialect (db2/postgres/mysql)')
    .option('--host <host>', 'inline: host')
    .option('--port <port>', 'inline: port')
    .option('--database <database>', 'inline: database')
    .option('--user <user>', 'inline: username')
    .option('--schema <schema>', 'schema/namespace')
    .option('--url <conn-string>', 'inline: full connection string');
}

const program = new Command();

program
  .name('foxschema')
  .description('Fox Schema — compare schemas, migrate, or open the local web UI')
  .version(VERSION, '-v, --version')
  .showSuggestionAfterError()
  .addHelpText(
    'after',
    `
Examples:
  $ foxschema                                         Start local UI and open the browser
  $ foxschema open --port 3210                        Same, explicit port
  $ foxschema stop                                    Stop the managed UI server
  $ foxschema connections add                         Save a connection (prompts for details)
  $ foxschema compare --source prod --target staging  Diff two saved connections
  $ foxschema migrate --source prod --target staging  Dry run — preview the migration SQL
  $ foxschema lint migrations --dialect postgres      Find what a migration would break
  $ foxschema mcp --connection dev                    Let an AI tool read a saved connection
  $ foxschema tui                                     Interactive terminal UI
  $ foxschema drivers install db2                     Opt-in DB2 driver
  $ foxschema shortcut                                Put a Fox icon on your Desktop
`
  );

program
  .command('version')
  .description('Show the version and runtime info')
  .action(() => {
    console.log(`Fox Schema CLI ${chalk.bold('v' + VERSION)}`);
    console.log(chalk.dim(`node ${process.version} · ${process.platform} ${process.arch}`));
    console.log(chalk.dim('foxschema.com'));
  });

program
  .command('open')
  .description('Start the local UI server (if needed) and open it in your browser')
  .option('--port <port>', 'listen port (default 3210)', (v) => Number(v))
  .option('--no-open', 'start the server without opening a browser')
  .action((opts) => runOpen({ port: opts.port, noOpen: opts.open === false }));

program
  .command('serve')
  .description('Run the local UI server in the foreground, for an app that starts and stops it')
  .option('--port <port>', 'listen port (default 3210, or the next free one)', (v) => Number(v))
  .action((opts) => runServe({ port: opts.port }));

program
  .command('stop')
  .description('Stop the managed local UI server')
  .action(() => runStop());

program
  .command('shortcut')
  .description('Install a Desktop shortcut with the Fox icon (reopens UI if server still running)')
  .option('--dir <path>', 'install location (default: Desktop)')
  .action((opts) => runShortcut({ dir: opts.dir }));

program
  .command('setup')
  .description('Configure this install (email-bound encryption key in the OS keychain)')
  .option('--email <email>', 'email to bind the encryption key to')
  .action((opts) => runSetup(opts));

program
  .command('doctor')
  .description('Show environment, drivers, UI server, and setup status')
  .action(() => runDoctor());

program
  .command('reset-password [email]')
  .description('Print a one-time password-reset code (default: the install owner)')
  .action((email) => runResetPassword(email));

const drivers = program.command('drivers').description('List or install database drivers');
drivers
  .command('list')
  .description('Show which drivers are installed')
  .action(() => runDrivers('list'));
drivers
  .command('install <name>')
  .description('Install an opt-in driver (db2 | oracle)')
  .action((name) => runDrivers('install', name));

const connections = program.command('connections').description('Manage saved connections (credentials encrypted at rest)');
connections.command('list').description('List saved connections').action(() => listConnections());
connections
  .command('add')
  .description('Save a new connection (password is prompted, never a flag)')
  .option('--name <name>')
  .option('--dialect <dialect>')
  .option('--host <host>')
  .option('--port <port>')
  .option('--database <database>')
  .option('--user <user>')
  .option('--schema <schema>')
  .option('--auth-method <method>', 'password | windows (SQL Server) | ldap (Db2)')
  .option('--domain <domain>', 'NTLM domain when --auth-method=windows')
  .action((opts) => addConnection(opts));
connections
  .command('remove <nameOrId>')
  .description('Delete a saved connection')
  .action((nameOrId) => removeConnection(nameOrId));

program
  .command('compare')
  .description('Diff two schemas (exit 0 = identical, 1 = drift)')
  .option('--source <name>', 'source saved-connection name or id (prompted if omitted in a terminal)')
  .option('--target <name>', 'target saved-connection name or id (prompted if omitted in a terminal)')
  .option('--source-schema <schema>', 'override the source schema')
  .option('--target-schema <schema>', 'override the target schema')
  .option('--scope <types>', 'comma list: tables,views,functions,procedures,triggers,sequences,types,mqts,roles')
  .option('--json', 'output the full comparison as JSON')
  .option('--ddl', 'output the migration DDL for the differences')
  .option('--include-indexes', 'also include index CREATE/DROP/ALTER in --ddl output (excluded by default)')
  .option('--no-fail', 'always exit 0, even when there is drift')
  .action((opts) => runCompare(opts));

withRefOptions(program.command('search <term>'))
  .description('Search a schema for objects/columns/indexes/FKs/triggers')
  .option('--scope <types>', 'narrow to object types (comma list)')
  .option('--json', 'output matches as JSON')
  .option('--case-sensitive', 'case-sensitive match')
  .action((term, opts) => runSearch(term, opts));

withRefOptions(program.command('snapshot'))
  .description('Dump a schema as DDL (stdout or --out file)')
  .option('--scope <types>', 'narrow to object types (comma list)')
  .option('--out <file>', 'write to a file instead of stdout')
  .action((opts) => runSnapshot(opts));

program
  .command('migrate')
  .description('Diff source→target and apply the changes to the target')
  .option('--source <name>', 'source saved-connection name or id (prompted if omitted in a terminal)')
  .option('--target <name>', 'target saved-connection name or id (prompted if omitted in a terminal)')
  .option('--source-schema <schema>', 'override the source schema')
  .option('--target-schema <schema>', 'override the target schema')
  .option('--scope <types>', 'narrow to object types (comma list)')
  .option('--execute', 'apply the migration (default is a dry run)')
  .option('--yes', 'skip the confirmation prompt')
  .option('--continue-on-error', 'skip a failed object and continue instead of rolling back the whole run')
  .option('--include-indexes', 'also migrate index CREATE/DROP/ALTER changes (excluded by default)')
  .action((opts) => runMigrate(opts));

program
  .command('lint [paths...]')
  .description('Read migration files for data loss, locks and other trouble (connects to nothing). Exit 0 = passed, 1 = findings, 2 = could not check')
  .option('--dialect <dialect>', 'the database the files are for')
  .option('--format <format>', 'text | json | github (annotations on the pull request)', 'text')
  .option('--fail-on <level>', 'error | warning | none', 'error')
  .option('--rules', 'list the rules')
  .action((paths, opts) => runLint(paths, opts));

program
  .command('mcp')
  .description('MCP server on stdin/stdout: lets an AI tool read the saved connections you name, never change them')
  .option('--connection <name...>', 'saved connection names or ids the tool may read')
  .option('--connections <list>', 'the same names in one comma-separated value')
  .option('--schema-only [true|false]', 'share table definitions but never rows')
  .option('--allow-open', 'let the AI tool open saved connections or allowed env-var connections dynamically')
  .option('--allow-env <prefix>', 'env var prefix allowlist for open_connection (default: FOX_MCP_DB_)')
  .action((opts) => runMcp(opts));

const history = program.command('history').description('Migration run history');
history.command('list').description('List recent migration runs').action(() => listHistory());
history.command('show <id>').description('Show a migration run in detail').action((id) => showHistory(id));

const ui = program.command('ui').description('Inspect or manage Cloudflare CDN Web UI bundles');
ui.command('status').description('Show active Web UI bundle version and feed status').option('--json', 'output as JSON').action((opts) => runUiCommand('status', opts));
ui.command('check').description('Check Cloudflare CDN for a signed Web UI update').action(() => runUiCommand('check'));
ui.command('apply').description('Download, verify, and stage the latest Web UI update').action(() => runUiCommand('apply'));
ui.command('reset').description('Remove cached CDN Web UI bundles and use the packaged UI').action(() => runUiCommand('reset'));

// A *computed* import target, not a string literal — this is deliberate, not
// stylistic. esbuild can only inline a dynamic import() whose specifier is a
// literal string; it always leaves a computed one as an opaque runtime call.
// That matters because the tui/ subtree is built as its own separate ESM
// bundle (see build.mjs / build-binary.mjs) rather than inlined into this
// file: Ink's own screens statically `import {Box} from 'ink'`, and if
// those ended up bundled into *this* CJS-capable entry point, esbuild would
// rewrite every one of those into a synchronous `require('ink')` the moment
// any screen's module executes — which fails outright in the compiled SEA
// binary, since ink's own yoga-layout dependency has a top-level `await` in
// its ESM entry, and Node's require(esm) interop cannot evaluate that
// synchronously (confirmed by reproducing it directly against a real
// esbuild CJS bundle). Resolving relative to import.meta.url — which
// becomes an execPath-relative runtime value in the SEA build via that
// build's own `define` — is what lets the exact same source resolve
// correctly across dev (tsx), the plain ESM build, and the SEA binary.
async function launchTui(): Promise<void> {
  const tuiEntry = new URL('./tui/index.js', import.meta.url).href;
  const { runTui } = await import(tuiEntry);
  await runTui();
}

program
  .command('tui')
  .description('Launch the interactive terminal UI')
  .action(() => launchTui());

// Bare `foxschema` (no subcommand) starts the local web UI and opens the browser.
// `foxschema --help`/`-h` and any real subcommand still go through commander.
const bareInvocation = process.argv.length <= 2;

(bareInvocation ? runOpen() : program.parseAsync(process.argv)).catch((err) => {
  console.error(chalk.red(friendlyError(err)));
  process.exit(1);
});
