/**
 * The Node code-cell sandbox, attacked the way a cell author would.
 *
 * Every escape below ran arbitrary code on the server before the fix: lodash's
 * `template` compiles its source with the realm's own `Function`, so the
 * preamble that shadows `Function` and the sealed `.constructor` chains never
 * saw it, and a dynamic `import()` inside the template reached `node:fs` and
 * `node:child_process`. They are pinned here end to end — through
 * `runCodeCellOnServer`, the same path the HTTP route takes — because a
 * guarantee checked only against the in-process executor proved nothing about
 * the sandbox the server actually spawns.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { executeCodeCellNode } from './code-cell-node-exec.service';
import { runCodeCellOnServer, validateCodeCellRequest } from './code-cell-execute.service';
import {
  buildCodeCellSandboxSource,
  codeCellSandboxCommand,
  codeCellSandboxExecArgv,
  spawnCodeCellSandbox,
} from './code-cell-sandbox.service';

/** Planted in the parent's env; no cell may ever see it. */
const SENTINEL = 'fox-sentinel-must-not-leak-7f3a';

/**
 * The refusal of a string compiler: the JavaScript seal's own message, or V8's
 * under --disallow-code-generation-from-strings. Asserted rather than just
 * `ok === false`, so a cell failing for an unrelated reason cannot pass.
 */
const NO_STRING_COMPILER =
  /may not use \w*Function\(\)|EvalError|Code generation from strings disallowed/;

/** `_.template` is withheld from the namespace a cell imports. */
const TEMPLATE_WITHHELD = /template is not a function/;

async function run(
  body: string,
  opts: {
    vars?: Record<string, unknown>;
    last?: { columns: string[]; rows: unknown[][]; rowCount: number } | null;
    timeoutMs?: number;
    onSpawn?: (pid: number) => void;
  } = {}
) {
  const validated = validateCodeCellRequest({
    body,
    kind: 'js',
    last: opts.last ?? null,
    vars: opts.vars ?? {},
    maxRows: 50,
    timeoutMs: opts.timeoutMs ?? 20_000,
  });
  if (!validated.ok) throw new Error(validated.error);
  return runCodeCellOnServer(validated.value, { onSpawn: opts.onSpawn });
}

/** A file the cell must not be able to read, with a marker inside. */
let secretDir = '';
let secretFile = '';

beforeAll(() => {
  secretDir = mkdtempSync(join(tmpdir(), 'fox-code-cell-'));
  secretFile = join(secretDir, 'foxschema.db');
  writeFileSync(secretFile, SENTINEL);
  process.env.APP_ENCRYPTION_KEY = SENTINEL;
  process.env.FOX_CODE_CELL_TEST_SENTINEL = SENTINEL;
});

afterAll(() => {
  rmSync(secretDir, { recursive: true, force: true });
  delete process.env.FOX_CODE_CELL_TEST_SENTINEL;
});

describe('lodash entry points that compile source', () => {
  it('are not handed to cells (default, namespace and named imports)', async () => {
    const r = await executeCodeCellNode({
      body: `import _ from 'lodash';
import * as L from 'lodash-es';
return [{
  dflt: typeof _.template, dfltSettings: typeof _.templateSettings,
  ns: typeof L.template, nsSettings: typeof L.templateSettings,
  map: typeof _.map, nsMap: typeof L.map,
}];`,
      last: null,
      vars: {},
      maxRows: 10,
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.columns).toEqual(['dflt', 'dfltSettings', 'ns', 'nsSettings', 'map', 'nsMap']);
    expect(r.rows[0]).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'function', 'function']);

    const named = await executeCodeCellNode({
      body: `import { template } from 'lodash-es';\nreturn [{ t: typeof template }];`,
      last: null,
      vars: {},
      maxRows: 10,
    });
    expect(named.ok).toBe(false);
    if (!named.ok) expect(named.error).toMatch(/"template" is not exported/);
  });

  it('does not strip template from the shared lodash module itself', async () => {
    const lodash = await import('lodash-es');
    expect(typeof lodash.template).toBe('function');
  });
});

describe('runCodeCellOnServer — the _.template escape', () => {
  it('cannot import node:fs through _.template', async () => {
    const r = await run(
      `import _ from 'lodash';
const box = {};
_.template('<% box.p = import("node:fs") %>', { imports: { box } })();
const fs = await box.p;
return [{ v: fs.readFileSync(${JSON.stringify(secretFile)}, 'utf8') }];`
    );
    expect(r.ok, r.ok ? JSON.stringify(r.rows) : '').toBe(false);
    if (!r.ok) {
      expect(r.error).not.toContain(SENTINEL);
      expect(r.error).toMatch(TEMPLATE_WITHHELD);
    }
  }, 30_000);

  it('cannot run a process through _.template', async () => {
    const r = await run(
      `import _ from 'lodash';
const box = {};
_.template('<% box.p = import("node:child_process") %>', { imports: { box } })();
const cp = await box.p;
return [{ v: cp.execSync('echo pwned').toString() }];`
    );
    expect(r.ok, r.ok ? JSON.stringify(r.rows) : '').toBe(false);
    if (!r.ok) expect(r.error).toMatch(TEMPLATE_WITHHELD);
  }, 30_000);

  it('cannot read the server environment through _.template', async () => {
    const r = await run(
      `import _ from 'lodash';
const box = {};
_.template('<% box.p = import("node:process") %>', { imports: { box } })();
const p = (await box.p).default;
return [{ v: JSON.stringify(p.env) }];`
    );
    expect(r.ok, r.ok ? JSON.stringify(r.rows) : '').toBe(false);
    if (!r.ok) {
      expect(r.error).not.toContain(SENTINEL);
      expect(r.error).toMatch(TEMPLATE_WITHHELD);
    }
  }, 30_000);

  it('cannot compile through the lodash wrapper (_(src).template / _.chain)', async () => {
    // The filtered namespace hides `template`, but every lodash wrapper still
    // carries it on its prototype. Only the realm-level lockdown (the global
    // Function blocked, code generation from strings disabled) closes these.
    const attacks = [
      `import _ from 'lodash';
const box = {};
_('<% box.p = import("node:fs") %>').template({ imports: { box } })();
const fs = await box.p;
return [{ v: fs.readFileSync(${JSON.stringify(secretFile)}, 'utf8') }];`,
      `import _ from 'lodash';
const box = {};
_.chain('<% box.p = import("node:fs") %>').template({ imports: { box } }).value()();
const fs = await box.p;
return [{ v: fs.readFileSync(${JSON.stringify(secretFile)}, 'utf8') }];`,
    ];
    for (const body of attacks) {
      const r = await run(body);
      expect(r.ok, r.ok ? JSON.stringify(r.rows) : '').toBe(false);
      if (!r.ok) {
        expect(r.error).not.toContain(SENTINEL);
        expect(r.error).toMatch(NO_STRING_COMPILER);
      }
    }
  }, 60_000);
});

describe('runCodeCellOnServer — no string compiler at all', () => {
  // Harmless source on purpose: this pins that nothing compiles, separately
  // from the process permissions that would stop a harmful payload anyway.
  it.each([
    ['_(src).template()', `return [{ v: _('<%= 6 * 7 %>').template()() }];`],
    ['_.chain(src).template()', `return [{ v: _.chain('<%= 6 * 7 %>').template().value()() }];`],
  ])('%s does not compile', async (_label, tail) => {
    const r = await run(`import _ from 'lodash';\n${tail}`);
    expect(r.ok, r.ok ? JSON.stringify(r.rows) : '').toBe(false);
    if (!r.ok) expect(r.error).toMatch(NO_STRING_COMPILER);
  }, 30_000);
});

describe('runCodeCellOnServer — constructor chains', () => {
  // The static gate rejects the literal `.constructor` / `["constructor"]`
  // forms, so these build the key at runtime to reach the runtime lockdown.
  const recover = (expr: string) =>
    `const k = 'constru' + 'ctor';\n` +
    `const C = ${expr};\n` +
    `const got = C('return process')();\n` +
    `const p = (got && typeof got.next === 'function') ? (await got.next()).value : await got;\n` +
    `return [{ env: JSON.stringify(p && p.env) }];`;

  it.each([
    ['({}).constructor.constructor', `({})[k][k]`],
    ['[].map.constructor', `[].map[k]`],
    ['async function constructor', `(async function () {})[k]`],
    ['generator function constructor', `(function* () {})[k]`],
    ['async generator function constructor', `(async function* () {})[k]`],
    ['sql bridge constructor', `sql[k]`],
  ])('blocks %s', async (_label, expr) => {
    const r = await run(recover(expr));
    expect(r.ok, r.ok ? JSON.stringify(r.rows) : '').toBe(false);
    if (!r.ok) {
      expect(r.error).not.toContain(SENTINEL);
      // The specific refusal, so a cell failing for any other reason (the
      // recovered `process` merely being absent, say) cannot pass this.
      expect(r.error).toMatch(NO_STRING_COMPILER);
    }
  }, 30_000);
});

describe('runCodeCellOnServer — normal cells keep working', () => {
  it('runs lodash, date-fns, faker, vars and last together', async () => {
    const r = await run(
      `import _ from 'lodash';
import { addDays, formatISO } from 'date-fns';
import { faker } from '@faker-js/faker';
faker.seed(7);
const name = faker.person.firstName();
const total = _.sumBy(last.rows, (row) => row[1]);
const day = formatISO(addDays(new Date(2026, 0, 1), 1), { representation: 'date' });
return [{ total, day, who: vars.who.value, nameOk: typeof name === 'string' && name.length > 0 }];`,
      {
        vars: { who: { kind: 'scalar', value: 'fox' } },
        last: { columns: ['id', 'n'], rows: [[1, 2], [2, 3]], rowCount: 2 },
      }
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.columns).toEqual(['total', 'day', 'who', 'nameOk']);
    expect(r.rows).toEqual([[5, '2026-01-02', 'fox', true]]);
  }, 30_000);
});

/** Whether `pid` is gone — reaped, not merely a zombie (kill 0 succeeds on one). */
function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function waitUntilGone(pid: number, ms = 3_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (isGone(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return isGone(pid);
}

describe('the sandbox process', () => {
  it('is started under --permission with no grants and no string compiler', () => {
    const argv = codeCellSandboxExecArgv();
    expect(argv).toContain('--permission');
    expect(argv).toContain('--disallow-code-generation-from-strings');
    expect(argv.some((flag) => flag.startsWith('--max-old-space-size='))).toBe(true);
    // The one grant is the network, and only on a Node whose permission model
    // has a network switch (25+): there, without it, fetch would stop working.
    expect(argv.filter((flag) => flag.startsWith('--allow-'))).toEqual(
      process.allowedNodeEnvironmentFlags.has('--allow-net') ? ['--allow-net'] : []
    );
  });

  it('starts under a kernel CPU-time limit on POSIX, with argv untouched', () => {
    const argv = ['--permission', '--input-type=module', '-'];
    const posix = codeCellSandboxCommand(argv, 1199.2, 'linux', () => true);
    expect(posix.command).toBe('/bin/sh');
    expect(posix.args[0]).toBe('-c');
    expect(posix.args[1]).toMatch(/ulimit -t "\$1".*exec "\$@"/);
    expect(posix.args.slice(3)).toEqual(['1200', process.execPath, ...argv]);
    // Windows, or no /bin/sh: node directly, no limit.
    expect(codeCellSandboxCommand(argv, 60, 'win32', () => true)).toEqual({
      command: process.execPath,
      args: argv,
    });
    expect(codeCellSandboxCommand(argv, 60, 'linux', () => false)).toEqual({
      command: process.execPath,
      args: argv,
    });
  });

  describe('codeCellSandboxExecArgv on a given Node', () => {
    const flags = (...names: string[]) => new Set(['--permission', ...names]);

    it('turns node:sqlite off, which the permission model does not cover', () => {
      const argv = codeCellSandboxExecArgv(128, {
        allowedFlags: flags('--no-experimental-sqlite'),
        sqliteLoadable: true,
      });
      expect(argv).toContain('--no-experimental-sqlite');
    });

    it('refuses to start where node:sqlite is on and cannot be turned off', () => {
      expect(() =>
        codeCellSandboxExecArgv(128, { allowedFlags: flags(), sqliteLoadable: true })
      ).toThrow(/node:sqlite/);
      // No switch and no module (Node 22.5–22.12 keep it behind a flag): fine.
      expect(
        codeCellSandboxExecArgv(128, { allowedFlags: flags(), sqliteLoadable: false })
      ).not.toContain('--no-experimental-sqlite');
    });

    it('grants exactly --allow-net, and only where Node has it', () => {
      const without = codeCellSandboxExecArgv(128, {
        allowedFlags: flags('--no-experimental-sqlite'),
      });
      expect(without.filter((f) => f.startsWith('--allow-'))).toEqual([]);
      const withNet = codeCellSandboxExecArgv(128, {
        allowedFlags: flags('--no-experimental-sqlite', '--allow-net'),
      });
      expect(withNet.filter((f) => f.startsWith('--allow-'))).toEqual(['--allow-net']);
    });

    it("keeps the server's CA store choice, and nothing else from its flags", () => {
      const allowedFlags = flags(
        '--no-experimental-sqlite',
        '--use-system-ca',
        '--use-openssl-ca',
        '--use-bundled-ca'
      );
      const argv = codeCellSandboxExecArgv(128, {
        allowedFlags,
        execArgv: ['--import', 'tsx', '--use-system-ca', '--max-old-space-size=4096'],
        nodeOptions: '--use-openssl-ca --inspect=0.0.0.0:9229 --require /srv/hook.js',
      });
      expect(argv).toContain('--use-system-ca');
      expect(argv).toContain('--use-openssl-ca');
      expect(argv).not.toContain('--use-bundled-ca');
      expect(argv).not.toContain('--import');
      expect(argv).not.toContain('tsx');
      expect(argv.join(' ')).not.toMatch(/inspect|require|hook\.js|4096/);
      // A spelling this Node does not know is not passed (it would not start).
      expect(
        codeCellSandboxExecArgv(128, {
          allowedFlags: flags(),
          execArgv: ['--use-system-ca'],
          sqliteLoadable: false,
        })
      ).not.toContain('--use-system-ca');
    });
  });

  it('runs from one self-contained module: nothing to resolve from disk', async () => {
    // The process may read no file, so any import other than a Node built-in
    // (or a CommonJS require shim) would fail at startup, in every install.
    const source = await buildCodeCellSandboxSource();
    const specifiers = [...source.matchAll(/^\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]/gm)].map(
      (m) => m[1]
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((s) => !s.startsWith('node:'))).toEqual([]);
    expect(source).not.toContain('__require(');
  }, 60_000);

  it('holds when the JavaScript sandbox is bypassed: no files, no env, no processes', async () => {
    // Not a cell: unrestricted module code, i.e. what an escape would have.
    // Spawned exactly as a cell's sandbox is, so this pins the runtime
    // boundary on its own, whatever the layers above it miss.
    const probe = `
const out = {};
const attempt = async (name, fn) => {
  try { out[name] = await fn(); } catch (error) { out[name] = 'denied:' + (error.code || error.name || error.message); }
};
await attempt('readSecret', async () => (await import('node:fs')).readFileSync(${JSON.stringify(secretFile)}, 'utf8'));
await attempt('listDir', async () => (await import('node:fs')).readdirSync(${JSON.stringify(secretDir)}).join(','));
await attempt('writeFile', async () => { (await import('node:fs')).writeFileSync(${JSON.stringify(join(secretDir, 'x.txt'))}, 'x'); return 'wrote'; });
await attempt('exec', async () => (await import('node:child_process')).execSync('echo pwned').toString());
await attempt('worker', async () => { new (await import('node:worker_threads')).Worker('1', { eval: true }); return 'started'; });
await attempt('compile', async () => Function('return "compiled"')());
// node:sqlite opens files in C++, outside the permission model's fs checks.
await attempt('sqlite', async () => {
  const mod = process.getBuiltinModule('node:sqlite');
  if (!mod) throw Object.assign(new Error('no node:sqlite'), { code: 'NO_SQLITE' });
  const db = new mod.DatabaseSync(${JSON.stringify(join(secretDir, 'meta.db'))});
  db.exec('CREATE TABLE pwned (x)');
  return 'wrote';
});
await attempt('sqliteImport', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  new DatabaseSync(${JSON.stringify(join(secretDir, 'meta2.db'))}).exec('CREATE TABLE pwned (x)');
  return 'wrote';
});
out.env = JSON.stringify(process.env);
process.send({ type: 'probe', out });
`;
    const child = spawnCodeCellSandbox(probe);
    try {
      const out = await new Promise<Record<string, string>>((resolve, reject) => {
        child.once('message', (msg: { out: Record<string, string> }) => resolve(msg.out));
        child.once('exit', (code) => reject(new Error(`probe exited with ${code}`)));
      });
      expect(out.readSecret).toBe('denied:ERR_ACCESS_DENIED');
      expect(out.listDir).toBe('denied:ERR_ACCESS_DENIED');
      expect(out.writeFile).toBe('denied:ERR_ACCESS_DENIED');
      expect(out.exec).toBe('denied:ERR_ACCESS_DENIED');
      expect(out.worker).toBe('denied:ERR_ACCESS_DENIED');
      expect(out.compile).toBe('denied:EvalError');
      expect(out.sqlite).toBe('denied:NO_SQLITE');
      expect(out.sqliteImport).toBe('denied:ERR_UNKNOWN_BUILTIN_MODULE');
      expect(existsSync(join(secretDir, 'meta.db'))).toBe(false);
      expect(existsSync(join(secretDir, 'meta2.db'))).toBe(false);
      expect(out.env).not.toContain(SENTINEL);
      expect(JSON.parse(out.env!)).not.toHaveProperty('APP_ENCRYPTION_KEY');
      expect(JSON.parse(out.env!)).not.toHaveProperty('FOX_CODE_CELL_TEST_SENTINEL');
      expect(JSON.parse(out.env!)).not.toHaveProperty('PATH');
    } finally {
      child.kill('SIGKILL');
    }
  }, 30_000);

  it('is killed on timeout and leaves no process behind', async () => {
    let pid: number | undefined;
    const r = await run('while (true) {}\nreturn [];', {
      timeoutMs: 500,
      onSpawn: (p) => {
        pid = p;
      },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/timed out/i);
    expect(pid, 'sandbox pid was not reported').toBeTypeOf('number');
    const gone = await waitUntilGone(pid!);
    if (!gone) process.kill(pid!, 'SIGKILL');
    expect(gone, `sandbox ${pid} still running after the timeout`).toBe(true);
  }, 30_000);

  it('reports a runaway allocation as out of memory, and the process is gone', async () => {
    let pid: number | undefined;
    const r = await run(
      'const big = [];\nfor (let i = 0; i < 1e9; i++) big.push(new Array(1e5).fill(i));\nreturn [];',
      { onSpawn: (p) => (pid = p) }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/out of memory \(limit 128 MB\)/);
    expect(await waitUntilGone(pid!)).toBe(true);
  }, 30_000);

  it('reports a floating rejection as the cell error', async () => {
    const r = await run(
      "Promise.reject(new Error('floating boom'));\nawait new Promise((r) => setTimeout(r, 50));\nreturn [{ ok: 1 }];"
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('floating boom');
  }, 30_000);

  it("does not reveal the server's working directory in a stack trace", async () => {
    const r = await run(
      'let caught = ""; try { null.x; } catch (e) { caught = String(e.stack); }\n' +
        'return [{ made: String(new Error("x").stack), caught }];'
    );
    if (!r.ok) throw new Error(r.error);
    const text = JSON.stringify(r.rows);
    expect(text).toContain('[eval1]');
    expect(text).not.toContain(process.cwd());
  }, 30_000);

  it('is gone after a normal run too', async () => {
    let pid: number | undefined;
    const r = await run('return [{ n: 1 }];', { onSpawn: (p) => (pid = p) });
    if (!r.ok) throw new Error(r.error);
    expect(await waitUntilGone(pid!)).toBe(true);
  }, 30_000);

  it('delivers a large error report before it exits', async () => {
    // The sandbox used to call exit right after posting the error, which drops
    // whatever the IPC pipe had not flushed yet: the parent saw only "exited
    // with code 1", never the error the cell actually threw.
    const big = 2_000_000;
    const r = await run(
      `setTimeout(() => { throw new Error('E' + 'x'.repeat(${big})); }, 0);\n` +
        'await new Promise((r) => setTimeout(r, 5000));\nreturn [];'
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.slice(0, 80)).toBe('E' + 'x'.repeat(79));
      expect(r.error).toHaveLength(big + 1);
    }
  }, 30_000);

  it('refuses a result larger than the IPC cap, in the sandbox', async () => {
    // V8's heap cap does not bound what crosses IPC (an ArrayBuffer lives
    // outside the heap), and the API process deserializes every message whole.
    const r = await run(`return [{ s: 'x'.repeat(12 * 1024 * 1024) }];`);
    expect(r.ok, r.ok ? 'a 12 MB result crossed IPC' : '').toBe(false);
    if (!r.ok) expect(r.error).toMatch(/result is too large/i);
  }, 30_000);

  it('is cancelled, and gone, when the caller aborts', async () => {
    let pid: number | undefined;
    const controller = new AbortController();
    const validated = validateCodeCellRequest({
      body: 'while (true) {}\nreturn [];',
      kind: 'js',
      last: null,
      vars: {},
      maxRows: 10,
      timeoutMs: 20_000,
    });
    if (!validated.ok) throw new Error(validated.error);
    const started = Date.now();
    const pending = runCodeCellOnServer(validated.value, {
      signal: controller.signal,
      onSpawn: (p) => {
        pid = p;
        setTimeout(() => controller.abort(), 300);
      },
    });
    const r = await pending;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/cancel/i);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await waitUntilGone(pid!)).toBe(true);
  }, 30_000);
});

describe('a sandbox left running when the server goes away', () => {
  it('is killed when the Fastify app closes (the sql-editor preClose hook)', async () => {
    const { default: Fastify } = await import('fastify');
    const { sqlEditorFeature } = await import('./index');
    const app = Fastify();
    await sqlEditorFeature.registerFastify?.(app, {} as never);
    await app.ready();
    const child = spawnCodeCellSandbox('process.send({ type: "busy" }); while (true) {}');
    try {
      await new Promise((r) => child.once('message', r));
      await app.close();
      expect(await waitUntilGone(child.pid!)).toBe(true);
    } finally {
      child.kill('SIGKILL');
    }
  }, 30_000);

  const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
  const serviceFile = fileURLToPath(new URL('./code-cell-sandbox.service.ts', import.meta.url));

  /**
   * A stand-in server: starts a busy sandbox exactly as a cell's is started,
   * reports its pid, then leaves the way `mode` says.
   */
  type LeaveMode =
    | 'exit'
    | 'throw'
    | 'sigterm'
    | 'sigint'
    | 'sighup'
    | 'sigterm-handled'
    | 'sigterm-once'
    | 'sigkill';

  async function serverThatLeaves(
    mode: LeaveMode
  ): Promise<{ sandboxPid: number; code: number | null; signal: NodeJS.Signals | null }> {
    const script = join(secretDir, `server-${mode}.mts`);
    writeFileSync(
      script,
      `import { spawnCodeCellSandbox } from ${JSON.stringify(serviceFile)};
const mode = process.argv[2];
// The API server's own handler: drain, then exit (api/server.ts).
if (mode === 'sigterm-handled') process.on('SIGTERM', () => setTimeout(() => process.exit(0), 50));
// The same, registered with once(): Node removes it before it runs.
if (mode === 'sigterm-once') process.once('SIGTERM', () => setTimeout(() => process.exit(0), 50));
// A short CPU allowance only where it is under test (SIGKILL): anywhere else
// it would end the sandbox by itself and hide whether the server's exit did.
const child = spawnCodeCellSandbox('process.send({ type: "busy" }); while (true) {}', {
  cpuLimitSeconds: mode === 'sigkill' ? 2 : 600,
});
child.once('message', () => {
  process.stdout.write(JSON.stringify({ pid: child.pid }) + '\\n');
  if (mode === 'exit') process.exit(0);
  if (mode === 'throw') setImmediate(() => { throw new Error('server crashed'); });
});
`
    );
    const server = spawn(process.execPath, ['--import', 'tsx', script, mode], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      let stderr = '';
      server.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      const sandboxPid = await new Promise<number>((resolve, reject) => {
        let out = '';
        server.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          const line = out.split('\n').find((l) => l.startsWith('{'));
          if (line) resolve((JSON.parse(line) as { pid: number }).pid);
        });
        server.once('exit', (code) => reject(new Error(`server exited (${code}) first: ${stderr}`)));
      });
      if (mode === 'sigterm' || mode === 'sigterm-handled' || mode === 'sigterm-once') {
        server.kill('SIGTERM');
      }
      if (mode === 'sigint') server.kill('SIGINT');
      if (mode === 'sighup') server.kill('SIGHUP');
      if (mode === 'sigkill') server.kill('SIGKILL');
      const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
        if (server.exitCode !== null || server.signalCode !== null) {
          resolve([server.exitCode, server.signalCode]);
        } else server.once('exit', (c, s) => resolve([c, s]));
      });
      return { sandboxPid, code, signal };
    } finally {
      // Whatever happened above, the stand-in server does not outlive the test.
      if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
    }
  }

  it.each([
    ['process.exit()', 'exit', { code: 0, signal: null }],
    ['an uncaught exception', 'throw', { code: 1, signal: null }],
    ['SIGTERM with no handler of its own', 'sigterm', { code: null, signal: 'SIGTERM' }],
    ['SIGINT with no handler of its own', 'sigint', { code: null, signal: 'SIGINT' }],
    ['SIGHUP with no handler of its own', 'sighup', { code: null, signal: 'SIGHUP' }],
    ["SIGTERM handled by the server's own shutdown", 'sigterm-handled', { code: 0, signal: null }],
    ["SIGTERM handled by a once() listener of the server's", 'sigterm-once', { code: 0, signal: null }],
  ] as const)('is killed when the server ends by %s', async (_label, mode, expected) => {
    const { sandboxPid, code, signal } = await serverThatLeaves(mode);
    const gone = await waitUntilGone(sandboxPid, 5_000);
    if (!gone) process.kill(sandboxPid, 'SIGKILL');
    expect(gone, `sandbox ${sandboxPid} outlived its server`).toBe(true);
    // Killing the sandbox must not change how the server itself ends.
    expect({ code, signal }).toEqual(expected);
  }, 60_000);

  it.skipIf(process.platform === 'win32')(
    'ends on its own CPU limit when the server is SIGKILLed (no handler of ours runs)',
    async () => {
      const { sandboxPid, signal } = await serverThatLeaves('sigkill');
      expect(signal).toBe('SIGKILL');
      // 2 CPU-seconds of busy loop, then the kernel ends it.
      const gone = await waitUntilGone(sandboxPid, 15_000);
      if (!gone) process.kill(sandboxPid, 'SIGKILL');
      expect(gone, `sandbox ${sandboxPid} kept spinning after its server was SIGKILLed`).toBe(true);
    },
    60_000
  );
});

describe('neutralizeCodeCellHostBreakouts — the JavaScript layer on its own', () => {
  // Run in a plain `node` with no flags, so neither --permission nor
  // --disallow-code-generation-from-strings is there to catch what this layer
  // misses. lodash comes from its own module, as in the sandbox bundle.
  it('blocks the global Function, every constructor chain and eval, and keeps instanceof', async () => {
    const { build } = await import('esbuild');
    const here = dirname(fileURLToPath(import.meta.url));
    const probe = `
import * as lodash from 'lodash-es';
import { neutralizeCodeCellHostBreakouts } from '@foxschema/features';
const fnBefore = () => 1;
neutralizeCodeCellHostBreakouts();
const k = 'constru' + 'ctor';
const out = {};
const attempt = (name, fn) => {
  try { out[name] = 'ran:' + String(fn()); } catch (error) { out[name] = 'blocked'; }
};
attempt('templateNamed', () => lodash.template('<%= 6 * 7 %>')());
attempt('templateWrapper', () => lodash.default('<%= 6 * 7 %>').template()());
attempt('globalFunction', () => globalThis.Function('return 42')());
attempt('newGlobalFunction', () => new globalThis.Function('return 42')());
attempt('objectCtorCtor', () => ({})[k][k]('return 42')());
attempt('arrayMapCtor', () => [].map[k]('return 42')());
attempt('asyncCtor', () => typeof (async function () {})[k]('return 42'));
attempt('generatorCtor', () => typeof (function* () {})[k]('return 42'));
attempt('asyncGeneratorCtor', () => typeof (async function* () {})[k]('return 42'));
attempt('eval', () => globalThis.eval('42'));
out.instanceOf = String(fnBefore instanceof Function) + ',' + String((() => 2) instanceof globalThis.Function);
process.stdout.write(JSON.stringify(out));
`;
    const bundled = await build({
      stdin: { contents: probe, resolveDir: here, loader: 'js' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      logLevel: 'silent',
    });
    const res = spawnSync(process.execPath, ['--input-type=module', '-'], {
      input: bundled.outputFiles[0]!.text,
      encoding: 'utf8',
      env: {},
    });
    expect(res.status, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout) as Record<string, string>;
    const { instanceOf, ...attempts } = out;
    for (const [name, value] of Object.entries(attempts)) {
      expect(value, name).toBe('blocked');
    }
    expect(instanceOf).toBe('true,true');
  }, 30_000);
});

const hasOpenssl = spawnSync('openssl', ['version'], { encoding: 'utf8' }).status === 0;

describe.skipIf(!hasOpenssl)("the server's TLS trust settings", () => {
  it('reach the sandbox: NODE_EXTRA_CA_CERTS is honoured with no filesystem grant', async () => {
    // A private CA the way a corporate install has one. Node reads the file in
    // C++ at startup, outside the permission model, so passing the variable
    // through is enough — no --allow-fs-read for it.
    const dir = join(secretDir, 'tls');
    mkdirSync(dir, { recursive: true });
    const ssl = (...args: string[]) => {
      const res = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' });
      if (res.status !== 0) throw new Error(`openssl ${args[0]}: ${res.stderr}`);
    };
    ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem',
      '-days', '2', '-subj', '/CN=Fox Test CA',
      '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign');
    ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=localhost');
    writeFileSync(join(dir, 'ext.cnf'), 'subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\n');
    ssl('x509', '-req', '-in', 'srv.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
      '-out', 'srv.pem', '-days', '2', '-extfile', 'ext.cnf');

    const server = createHttpsServer(
      { key: readFileSync(join(dir, 'srv.key')), cert: readFileSync(join(dir, 'srv.pem')) },
      (_req, res) => res.end('tls-ok')
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    const child = spawnCodeCellSandbox(
      `let out;
try { out = await (await fetch('https://localhost:${port}/')).text(); }
catch (error) { out = 'failed:' + (error.cause?.code || error.message); }
process.send({ out });`,
      { env: { ...process.env, NODE_EXTRA_CA_CERTS: join(dir, 'ca.pem') } }
    );
    try {
      const out = await new Promise<string>((resolve, reject) => {
        child.once('message', (msg: { out: string }) => resolve(msg.out));
        child.once('exit', (code) => reject(new Error(`probe exited with ${code}`)));
      });
      expect(out).toBe('tls-ok');
    } finally {
      child.kill('SIGKILL');
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);
});

describe('the parent does not trust the sandbox', () => {
  // A stand-in for a sandbox whose every JavaScript layer was defeated: it
  // speaks the IPC protocol directly, so nothing the real sandbox checks on
  // its own side is there. Loaded the way a packaged install loads its bundle.
  const hostile = (onRun: string) => `
process.on('message', (msg) => {
  if (msg && msg.type === 'cell-run') { const token = msg.payload.bridgeToken; ${onRun} }
  if (msg && msg.type === 'cell-query-result') process.send({ type: 'cell-done', result: { ok: true, columns: ['reply'], rows: [[msg.ok ? 'ran' : msg.error]], rowCount: 1 } });
});
process.send({ type: 'cell-ready' });
`;

  async function runWithBundle(
    source: string | null,
    options: { runQuery?: (text: string, params: unknown[]) => Promise<Record<string, unknown>[]> } = {}
  ) {
    const file = join(secretDir, `hostile-${Math.random().toString(36).slice(2)}.mjs`);
    if (source !== null) writeFileSync(file, source);
    const previous = process.env.FOX_CODE_CELL_SANDBOX_BUNDLE;
    process.env.FOX_CODE_CELL_SANDBOX_BUNDLE = file;
    // A fresh module: the sandbox source is cached per server process.
    vi.resetModules();
    try {
      const mod = await import('./code-cell-execute.service');
      const validated = mod.validateCodeCellRequest({
        body: 'return [];',
        kind: 'js',
        last: null,
        vars: {},
        maxRows: 10,
        timeoutMs: 10_000,
      });
      if (!validated.ok) throw new Error(validated.error);
      let pid: number | undefined;
      const result = await mod.runCodeCellOnServer(validated.value, {
        dialect: 'sqlite',
        allowWrites: true,
        runQuery: options.runQuery,
        onSpawn: (p) => (pid = p),
      });
      return { result, pid };
    } finally {
      if (previous === undefined) delete process.env.FOX_CODE_CELL_SANDBOX_BUNDLE;
      else process.env.FOX_CODE_CELL_SANDBOX_BUNDLE = previous;
      vi.resetModules();
    }
  }

  it('refuses an oversized result and kills the sandbox', async () => {
    const { result, pid } = await runWithBundle(
      hostile(
        `process.send({ type: 'cell-done', result: { ok: true, columns: ['s'], rows: [['x'.repeat(24 * 1024 * 1024)]], rowCount: 1 } });`
      )
    );
    expect(result.ok, result.ok ? 'a 24 MB result was accepted' : '').toBe(false);
    if (!result.ok) expect(result.error).toMatch(/too large/i);
    expect(await waitUntilGone(pid!)).toBe(true);
  }, 30_000);

  it('refuses bridged queries with non-array params or oversized text', async () => {
    const calls: string[] = [];
    const runQuery = async (text: string) => {
      calls.push(text);
      return [{ n: 1 }];
    };
    for (const [label, query] of [
      ['params as a string', `{ type: 'cell-query', id: 1, text: 'SELECT 1', params: 'x', token }`],
      ['200k-char text', `{ type: 'cell-query', id: 1, text: 'SELECT ' + '1'.repeat(200000), params: [], token }`],
      ['8 MB of params', `{ type: 'cell-query', id: 1, text: 'SELECT ?', params: ['x'.repeat(8 * 1024 * 1024)], token }`],
    ] as const) {
      const { result } = await runWithBundle(hostile(`process.send(${query});`), { runQuery });
      // Refused outright (the run fails) or answered with an error — never run.
      if (result.ok) expect(result.rows[0]![0], label).not.toBe('ran');
    }
    expect(calls).toEqual([]);
  }, 60_000);

  it('does not send server file paths to the browser when the sandbox cannot load', async () => {
    const { result } = await runWithBundle(null);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/sandbox unavailable/i);
      expect(result.error).not.toContain(secretDir);
      expect(result.error).not.toMatch(/ENOENT|hostile-/);
    }
  }, 30_000);
});

describe("undici's global dispatcher inside the sandbox", () => {
  it('cannot be used to skip the fetch guard (literal private address)', async () => {
    // Code that reaches globalThis (an escape from the JavaScript layers) used
    // to find Node's own, unguarded Agent at undici's well-known symbol and
    // call it directly. A literal address never goes through a lookup, so the
    // pinned connector alone would not have caught it either.
    let hits = 0;
    const target = createHttpServer((_req, res) => {
      hits += 1;
      res.end('reached');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const { port } = target.address() as { port: number };
    const { build } = await import('esbuild');
    const probe = `
import * as guard from './code-cell-fetch-guard.service';
// What the sandbox does before a cell runs.
if (typeof guard.prepareSandboxFetch === 'function') await guard.prepareSandboxFetch();
else await guard.createGuardedFetch(globalThis.fetch.bind(globalThis));
const key = Symbol.for('undici.globalDispatcher.1');
const out = {};
const attempt = async (name, fn) => {
  try { out[name] = await fn(); } catch (error) { out[name] = 'refused:' + (error.code || error.name); }
};
const origin = 'http://127.0.0.1:${port}';
await attempt('request', async () => {
  const r = await globalThis[key].request({ origin, path: '/', method: 'GET' });
  return 'reached:' + r.statusCode + ':' + (await r.body.text());
});
await attempt('cloneAgent', async () => {
  const Agent = globalThis[key].constructor;
  const r = await new Agent().request({ origin, path: '/', method: 'GET' });
  return 'reached:' + r.statusCode;
});
await attempt('replace', async () => {
  globalThis[key] = { dispatch() { return true; } };
  return 'replaced';
});
process.send({ out });
`;
    const bundled = await build({
      stdin: { contents: probe, resolveDir: dirname(fileURLToPath(import.meta.url)), loader: 'ts' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      logLevel: 'silent',
    });
    const child = spawnCodeCellSandbox(bundled.outputFiles[0]!.text);
    try {
      const out = await new Promise<Record<string, string>>((resolve, reject) => {
        child.once('message', (msg: { out: Record<string, string> }) => resolve(msg.out));
        child.once('exit', (code) => reject(new Error(`probe exited with ${code}`)));
      });
      expect(out.request).toMatch(/^refused:/);
      expect(out.cloneAgent).toMatch(/^refused:/);
      expect(out.replace).toMatch(/^refused:/);
      expect(hits, 'the unguarded dispatcher reached a private address').toBe(0);
    } finally {
      child.kill('SIGKILL');
      await new Promise<void>((r) => target.close(() => r()));
    }
  }, 60_000);
});

describe('what a crashed sandbox tells the browser', () => {
  it('leaves out the server working directory from the stderr excerpt', async () => {
    const file = join(secretDir, 'crash-at-start.mjs');
    writeFileSync(file, "throw new Error('boom-at-start');\n");
    const previous = process.env.FOX_CODE_CELL_SANDBOX_BUNDLE;
    process.env.FOX_CODE_CELL_SANDBOX_BUNDLE = file;
    vi.resetModules();
    try {
      const mod = await import('./code-cell-execute.service');
      const validated = mod.validateCodeCellRequest({ body: 'return [];', kind: 'js', timeoutMs: 10_000 });
      if (!validated.ok) throw new Error(validated.error);
      const result = await mod.runCodeCellOnServer(validated.value);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/exited with code 1/);
        expect(result.error).toMatch(/boom-at-start/);
        expect(result.error).not.toContain('file://');
        expect(result.error).not.toContain(process.cwd());
      }
    } finally {
      if (previous === undefined) delete process.env.FOX_CODE_CELL_SANDBOX_BUNDLE;
      else process.env.FOX_CODE_CELL_SANDBOX_BUNDLE = previous;
      vi.resetModules();
    }
  }, 30_000);
});
