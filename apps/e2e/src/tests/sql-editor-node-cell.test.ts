/**
 * Runs `-- @node` cells through the real app: browser → API → sandbox process.
 *
 * Unit tests pin the sandbox through `runCodeCellOnServer`; this asserts the
 * shipped path end to end — the route, the per-run `node --permission`
 * process, the `sql` bridge back to the credential, and the grid — and that
 * the string compiler a cell must not have (`_.template` through the lodash
 * wrapper) is refused there too.
 *
 * Requires the web app + API (`npm run dev`) and a `sqlite3` CLI on PATH.
 * Skips when sqlite3 is unavailable so CI without the CLI stays green.
 */
import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { buildDriver, quitDriver } from '../helpers/driver.js';
import { byTestId } from '../helpers/test-ids.js';
import { AppPage } from '../pages/AppPage.js';
import { SqlEditorPage } from '../pages/SqlEditorPage.js';

const RUN = Date.now().toString(36);
const DIR = `/tmp/foxschema-e2e-node-cell-${RUN}`;
const DB = join(DIR, 'cells.db');
const NAME = `E2E Node cell ${RUN}`;

/** The refusal of a string compiler: the JavaScript seal's message, or V8's. */
const NO_STRING_COMPILER =
  /may not use \w*Function\(\)|EvalError|Code generation from strings disallowed/;

function hasSqlite3(): boolean {
  try {
    execSync('which sqlite3', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const ready = hasSqlite3();

describe.skipIf(!ready)('SQL Editor · Node code cells', () => {
  let driver: Page;
  let app: AppPage;
  let sql: SqlEditorPage;

  beforeAll(async () => {
    rmSync(DIR, { recursive: true, force: true });
    mkdirSync(DIR, { recursive: true });
    execFileSync('sqlite3', [DB], {
      input:
        "CREATE TABLE fox (id INTEGER PRIMARY KEY, name TEXT);\n" +
        "INSERT INTO fox (id, name) VALUES (1, 'red'), (2, 'arctic');\n",
    });
    expect(existsSync(DB)).toBe(true);

    driver = await buildDriver();
    app = new AppPage(driver);
    sql = new SqlEditorPage(driver);

    await app.open();
    await sql.resetPersistedEditorState();
    await driver.reload();
    await driver.waitForSelector(byTestId('toolbar'));

    await sql.addSqliteCredential(NAME, DB);
    await sql.openView();
    await sql.checkConnection(NAME);
  }, 180_000);

  afterAll(async () => {
    if (driver) await quitDriver(driver);
    rmSync(DIR, { recursive: true, force: true });
  });

  it('returns rows read through the sql bridge, shaped by lodash on the server', async () => {
    await sql.setSql(
      [
        '-- @node',
        "import _ from 'lodash';",
        'const rows = await sql`SELECT id, name FROM fox ORDER BY id`;',
        "return _.map(rows, (r) => ({ fox_id: r.id, fox_name: _.upperCase(r.name) + '_FROM_NODE' }));",
        '-- @end',
      ].join('\n')
    );
    await sql.run();
    await sql.waitForResults();
    // The sandbox is a fresh process per run, so the first grid can take a
    // moment longer than a plain statement.
    await expect
      .poll(async () => sql.resultsText(), { timeout: 30_000, interval: 250 })
      .toMatch(/ARCTIC_FROM_NODE/);

    const text = await sql.resultsText();
    expect(text).toMatch(/fox_id/);
    expect(text).toMatch(/RED_FROM_NODE/);
    expect(text).not.toMatch(/sandbox unavailable|timed out/i);
  });

  it('refuses to compile a lodash template on the server', async () => {
    // `template` is withheld from the namespace a cell imports; the wrapper
    // still carries it, and only the sandbox's runtime refuses the compile.
    await sql.setSql(
      [
        '-- @node',
        "import _ from 'lodash';",
        "return [{ v: _('<%= 6 * 7 %>').template()() }];",
        '-- @end',
      ].join('\n')
    );
    await sql.run();
    await sql.waitForResults();
    await expect
      .poll(async () => sql.resultsText(), { timeout: 30_000, interval: 250 })
      .toMatch(NO_STRING_COMPILER);
    expect(await sql.resultsText()).not.toMatch(/\b42\b/);
  });
});
