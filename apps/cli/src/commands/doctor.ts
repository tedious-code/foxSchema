import chalk from 'chalk';
import { createRequire } from 'node:module';
import { CompareModule, SqlGeneratorModule } from '@foxschema/db';
import { readConfig, CONFIG_DIR, CONFIG_FILE } from '../runtime/config';
import { findKey } from '../runtime/bootstrap';
import { installKey } from '../runtime/keyring';
import { friendlyError } from '../format/friendlyError';
import { DEFAULT_UI_PORT, LOCAL_KEY_FILE, PID_FILE, DATA_DIR } from '../runtime/paths';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);

/**
 * Resolve-only, and labelled that way.
 *
 * `drivers list` loads each driver to prove it works; doctor deliberately does
 * not, so it stays cheap and cannot be brought down by a native addon that
 * crashes on load. The two therefore answer different questions and must not
 * be read as one — hence "present", not "installed".
 */
function driverStatus(id: string): string {
  try {
    require.resolve(id);
    return chalk.green('yes');
  } catch {
    return chalk.yellow('no');
  }
}

async function uiServerStatus(port: number): Promise<string> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!res.ok) return chalk.yellow(`port ${port} responded ${res.status}`);
    return chalk.green(`running on http://localhost:${port}`);
  } catch {
    return chalk.dim(`not running (default port ${port})`);
  }
}

/** Where the key is, why not in the keychain, and whether the old key file can go. */
export async function keyLines(): Promise<string[]> {
  const line = (label: string, value: string, more = '') => `  ${label.padEnd(16)} ${value}${more && ` ${chalk.dim(more)}`}`;
  try {
    const found = await findKey();
    if (!found) return [line('encryption key', chalk.dim('none yet; the first start makes one'))];
    if (found.from === 'env') return [line('encryption key', chalk.green('from FOXSCHEMA_KEY'))];
    if (found.from === 'file') {
      const more = found.why ? `keep this file: ${found.why}` : 'anyone who copies this folder can read saved passwords';
      return [line('encryption key', chalk.yellow('in a file'), `${LOCAL_KEY_FILE} · ${more}`)];
    }
    const lines = [line('encryption key', chalk.green('in the system keychain'))];
    const left = installKey().leftover(found.key);
    if (left === 'same') {
      lines.push(line('old key file', chalk.yellow('can be deleted'), `${LOCAL_KEY_FILE} · the keychain holds the same key; it is your only spare copy, so consider a password manager`));
    } else if (left) {
      lines.push(line('old key file', chalk.yellow('keep it'), `${LOCAL_KEY_FILE} · it holds another key, made by an older Fox`));
    }
    return lines;
  } catch (e) {
    return [line('encryption key', chalk.red('not reachable'), friendlyError(e))];
  }
}

/** Environment + engine-wiring + setup + UI/driver diagnostics. */
export async function runDoctor(): Promise<void> {
  const c = readConfig();
  console.log(chalk.bold('Fox Schema — doctor'));
  console.log(`  node             ${process.version}`);
  console.log(`  platform         ${process.platform}/${process.arch}`);
  console.log(`  config dir       ${CONFIG_DIR}`);
  console.log(`  config file      ${CONFIG_FILE}`);
  console.log(`  data dir         ${DATA_DIR}`);
  console.log(
    `  setup complete   ${c.setupComplete ? chalk.green('yes') : chalk.yellow('no — run `foxschema setup` or `foxschema open`')}`
  );
  if (c.email) console.log(`  bound email      ${c.email}`);
  for (const line of await keyLines()) console.log(line);
  console.log(
    `  db engine        ${c.dbEngine}${c.dbEngine === 'sqlite' ? ` · ${c.dbPath || '(default)'}` : c.dbUrl ? ' · (url set)' : ''}`
  );

  let managedPid = '';
  try {
    managedPid = readFileSync(PID_FILE, 'utf8').trim();
  } catch {
    managedPid = '';
  }
  console.log(`  ui lock pid      ${managedPid || chalk.dim('(none)')}`);
  console.log(`  ui server        ${await uiServerStatus(DEFAULT_UI_PORT)}`);
  if (managedPid) {
    console.log(
      chalk.dim(
        `  tip              look for process “foxschema” (or node · ui-server) · PID ${managedPid}`
      )
    );
  }

  const coreModulesOk = typeof CompareModule === 'function' && typeof SqlGeneratorModule === 'function';
  let core: string;
  try {
    const mod = await import('@foxschema/db');
    core = chalk.green(`loaded (${Object.keys(mod).length} exports)`);
  } catch (e) {
    core = chalk.red(`failed: ${friendlyError(e)}`);
  }
  console.log(`  @foxschema/db  ${core} ${coreModulesOk ? chalk.green('(modules ok)') : chalk.red('(modules missing)')}`);

  console.log(chalk.bold('\nDrivers (present on disk)'));
  console.log(chalk.dim('  `foxschema drivers list` loads them to confirm they actually work.'));
  console.log(`  pg                 ${driverStatus('pg')}`);
  console.log(`  mysql2             ${driverStatus('mysql2')}`);
  console.log(`  mssql              ${driverStatus('mssql')}`);
  console.log(`  better-sqlite3     ${driverStatus('better-sqlite3')}`);
  console.log(`  oracledb           ${driverStatus('oracledb')}`);
  console.log(`  @clickhouse/client ${driverStatus('@clickhouse/client')}`);
  console.log(`  @duckdb/node-api   ${driverStatus('@duckdb/node-api')}`);
  console.log(`  ibm_db (DB2)       ${driverStatus('ibm_db')} ${chalk.dim('(optional dep — also in Docker latest)')}`);
  console.log();
  console.log(chalk.dim('Tip: `foxschema` opens the UI at http://localhost:3210'));
}
