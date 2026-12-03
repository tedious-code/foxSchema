/**
 * The process boundary around Node code cells (`-- @node` / `-- @nodets`).
 *
 * A cell is code a user typed, run on the server. It used to run in a
 * worker thread behind a JavaScript sandbox, and the JavaScript sandbox was
 * the only thing between a cell and the server: lodash's `_.template`
 * compiled a dynamic `import()` with the realm's own `Function`, and from
 * there a cell read any file the server could (the metadata DB, the
 * encryption key) and ran processes. A thread cannot be fenced any tighter —
 * Node grants a worker its parent's filesystem — so each run now gets a
 * fresh process, and the runtime, not the sandbox, is the boundary:
 *
 *  - `--permission` with no `--allow-fs-read` / `--allow-fs-write`,
 *    `--allow-child-process`, `--allow-worker`, `--allow-addons`,
 *    `--allow-wasi` or `--allow-inspector`. A read fails with
 *    ERR_ACCESS_DENIED even with the real `fs` in hand. Not even the entry
 *    script is readable: its source arrives on stdin. On a Node whose
 *    permission model also covers the network (25+), `--allow-net` is the
 *    one grant, so `fetch` keeps working.
 *  - `--no-experimental-sqlite`: `node:sqlite` opens files from C++, outside
 *    the permission model's checks, so with it a cell could write any SQLite
 *    file the server can (the metadata DB is one).
 *  - `--disallow-code-generation-from-strings`: `eval`, `Function` and every
 *    constructor chain throw at the V8 level, including references a library
 *    captured before the JavaScript lockdown ran.
 *  - An environment of timezone, locale and the server's extra CA file only
 *    ({@link codeCellSandboxEnv}).
 *  - A V8 heap cap, and SIGKILL from the parent on the cell's deadline, on
 *    the run's hard ceiling, when the request goes away, and when the server
 *    itself exits ({@link killCodeCellSandboxes}). On POSIX, also a kernel
 *    CPU-time limit, for when the server is SIGKILLed ({@link codeCellSandboxCommand}).
 *
 * What the permission model does not cover, in Node 24: the network (`fetch`
 * inside the sandbox is the SSRF-guarded one, `code-cell-fetch-guard.service.ts`,
 * but code that escaped every JavaScript layer has raw sockets), signals to
 * processes of the same user (`process.kill`, the server included), and
 * memory outside the V8 heap (ArrayBuffers).
 *
 * The sandbox source is one self-contained ES module — the worker entry with
 * `@foxschema/*`, lodash-es, date-fns and faker inlined — so the child needs
 * no module resolution and therefore no filesystem access at all. Where it
 * comes from, first match wins:
 *
 *  1. `FOX_CODE_CELL_SANDBOX_BUNDLE` — a pre-built file. The npm CLI ships
 *     one beside its server bundle (`apps/cli/build.mjs`); it has no esbuild.
 *  2. With `NODE_ENV=production`, `packages/server/dist/code-cell-sandbox.mjs`
 *     — pre-built by `scripts/workflow/build-sandbox-worker.mjs` in the
 *     Docker image.
 *  3. An in-memory esbuild of `code-cell-sandbox.worker.ts` (a source
 *     checkout), built once per server process.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** File name of the pre-built sandbox bundle, wherever it is shipped. */
export const CODE_CELL_SANDBOX_BUNDLE_FILE = 'code-cell-sandbox.mjs';

/** Env var naming a pre-built sandbox bundle; wins over everything else. */
export const CODE_CELL_SANDBOX_BUNDLE_ENV = 'FOX_CODE_CELL_SANDBOX_BUNDLE';

/** Heap cap for one cell, in MB — the same as the old worker's resourceLimits. */
export const CODE_CELL_SANDBOX_HEAP_MB = 128;

/** The sandbox entry, next to this file in a source checkout. */
function sandboxEntrySource(): string {
  return fileURLToPath(new URL('./code-cell-sandbox.worker.ts', import.meta.url));
}

/** `packages/server/dist/code-cell-sandbox.mjs`, resolved from this file. */
export function prebuiltCodeCellSandboxPath(): string {
  return fileURLToPath(new URL(`../../../dist/${CODE_CELL_SANDBOX_BUNDLE_FILE}`, import.meta.url));
}

/**
 * Bundle the sandbox entry into one ES module with no imports left but
 * `node:` built-ins. esbuild is loaded only here: the packaged CLI does not
 * carry it (bundled into ESM it throws `__filename is not defined`, which is
 * what stopped the 0.3.34 workflow engine), and ships the result instead.
 */
export async function buildCodeCellSandboxSource(): Promise<string> {
  const { build } = await import('esbuild');
  const result = await build({
    entryPoints: [sandboxEntrySource()],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    write: false,
    legalComments: 'none',
    logLevel: 'silent',
  });
  const out = result.outputFiles?.[0]?.text;
  if (!out) throw new Error('esbuild produced no code-cell sandbox bundle');
  return out;
}

/** Build the sandbox bundle to `outfile` (Docker image / release builds). */
export async function writeCodeCellSandboxBundle(outfile: string): Promise<string> {
  const target = resolve(outfile);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- build-time output directory chosen by the build script
  await mkdir(dirname(target), { recursive: true });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- build-time output file chosen by the build script
  await writeFile(target, await buildCodeCellSandboxSource(), 'utf8');
  return target;
}

async function resolveSandboxSource(env: NodeJS.ProcessEnv): Promise<string> {
  const override = env[CODE_CELL_SANDBOX_BUNDLE_ENV]?.trim();
  if (override) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator- or CLI-provided path to the pre-built sandbox bundle
    return readFile(override, 'utf8');
  }
  const prebuilt = prebuiltCodeCellSandboxPath();
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed dist path of the pre-built sandbox bundle
  if (env.NODE_ENV === 'production' && existsSync(prebuilt)) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed dist path of the pre-built sandbox bundle
    return readFile(prebuilt, 'utf8');
  }
  return buildCodeCellSandboxSource();
}

let cachedSource: Promise<string> | undefined;

/**
 * The sandbox's ES module source, loaded once per server process. A failed
 * load is not cached, so a later run can retry.
 */
export function loadCodeCellSandboxSource(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (!cachedSource) {
    cachedSource = resolveSandboxSource(env).catch((error: unknown) => {
      cachedSource = undefined;
      throw error;
    });
  }
  return cachedSource;
}

/**
 * Env handed to the sandbox: timezone and locale, so date-fns formats the way
 * it did on the server; Windows' SystemRoot, without which its sockets do not
 * start; and the CA-store variables (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`,
 * `SSL_CERT_DIR`, `NODE_USE_SYSTEM_CA`), so `fetch` trusts what the server
 * trusts. Node reads that file in C++ at startup, outside the
 * permission model, so it needs no filesystem grant, and the sandbox empties
 * `process.env` before a cell runs. Never a secret. Node adds its own IPC
 * descriptor variables and removes them again at startup.
 */
export function codeCellSandboxEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const keep = [
    'TZ',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'SystemRoot',
    // Which CAs fetch trusts, the same as the server: Node's extra file,
    // OpenSSL's store location (read by OpenSSL in C++, like the file above),
    // and Node's system-store switch.
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'NODE_USE_SYSTEM_CA',
  ];
  const out: Record<string, string> = {};
  for (const key of keep) {
    const value = source[key];
    if (value !== undefined && value !== '') out[key] = value;
  }
  return out;
}

/** What {@link codeCellSandboxExecArgv} reads from the running Node; tests inject it. */
export interface CodeCellSandboxRuntime {
  /** Flags this Node accepts. Default: `process.allowedNodeEnvironmentFlags`. */
  allowedFlags?: { has(flag: string): boolean };
  /** The server's own flags. Default: `process.execArgv`. */
  execArgv?: readonly string[];
  /** The server's `NODE_OPTIONS` (the child does not inherit the env). */
  nodeOptions?: string;
  /** Whether `node:sqlite` loads without a flag. Default: asked of this process. */
  sqliteLoadable?: boolean;
}

/** CA-store switches the server may run with; the sandbox's fetch follows them. */
const CA_STORE_FLAGS = ['--use-system-ca', '--use-openssl-ca', '--use-bundled-ca'] as const;

function sqliteLoadsHere(): boolean {
  try {
    return process.getBuiltinModule?.('node:sqlite') !== undefined;
  } catch {
    return false;
  }
}

/**
 * Node flags for the sandbox. No `--allow-*` flag but `--allow-net` (only on
 * a Node that has it): under `--permission` that leaves the filesystem, child
 * processes, workers, addons, WASI and the inspector all denied. Of the
 * server's own flags only the CA-store choice is carried over.
 *
 * Throws where `node:sqlite` is available and cannot be turned off: that
 * would hand a cell the files the permission model is there to deny.
 */
export function codeCellSandboxExecArgv(
  heapMb: number = CODE_CELL_SANDBOX_HEAP_MB,
  runtime: CodeCellSandboxRuntime = {}
): string[] {
  const allowed = runtime.allowedFlags ?? process.allowedNodeEnvironmentFlags;
  const argv: string[] = [
    // Node 22.5–22.12 (inside `engines`) only know the experimental spelling.
    allowed.has('--permission') ? '--permission' : '--experimental-permission',
  ];
  if (allowed.has('--no-experimental-sqlite')) {
    argv.push('--no-experimental-sqlite');
  } else if (runtime.sqliteLoadable ?? sqliteLoadsHere()) {
    throw new Error(
      'Node code cells cannot start on this Node: node:sqlite is available and cannot be ' +
        'turned off, and it reads and writes files outside the permission model.'
    );
  }
  // Node 25+ puts the network under --permission too. Without this, fetch and
  // DNS would be denied. The IPC channel is an inherited descriptor, not a
  // connection, so it is not affected either way.
  if (allowed.has('--allow-net')) argv.push('--allow-net');
  const serverFlags = [
    ...(runtime.execArgv ?? process.execArgv),
    ...(runtime.nodeOptions ?? process.env.NODE_OPTIONS ?? '').split(/\s+/),
  ];
  for (const flag of CA_STORE_FLAGS) {
    if (serverFlags.includes(flag) && allowed.has(flag)) argv.push(flag);
  }
  argv.push(
    '--disallow-code-generation-from-strings',
    // The V8 heap only: ArrayBuffers live outside it, which is why the IPC
    // messages are size-checked on both sides as well.
    `--max-old-space-size=${heapMb}`,
    // The module source arrives on stdin (see spawnCodeCellSandbox).
    '--input-type=module',
    '-'
  );
  return argv;
}

/** Sandboxes still running in this process, so none outlives the server. */
const liveSandboxes = new Set<ChildProcess>();

/** SIGKILL every sandbox this process started that is still running. Synchronous. */
export function killCodeCellSandboxes(): void {
  for (const child of liveSandboxes) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

/** How many sandboxes are running (diagnostics, tests). */
export function liveCodeCellSandboxCount(): number {
  return liveSandboxes.size;
}

let exitHooksInstalled = false;

/**
 * Kill the sandboxes when this process goes, however it goes. A cell stuck in
 * `while (true) {}` never reads the IPC channel, so it cannot notice its
 * parent is gone; left alone it spins at 100% CPU under PID 1.
 *
 * `exit` covers `process.exit()` (both shutdown handlers end with it) and an
 * uncaught exception. SIGTERM, SIGINT and SIGHUP are chained, not replaced:
 * the sandboxes are killed, then, if no one else listens for the signal, it
 * is raised again with this listener removed, so the process still ends the
 * way Node's default would. A server with its own handler keeps it.
 *
 * The listener is *prepended* so it runs before any other: a host listener
 * added with `once()` removes itself before it runs, so a listener running
 * after it would count itself alone and re-raise the signal under the host's
 * own graceful shutdown.
 *
 * Not hooked: SIGQUIT, SIGUSR2 and other signals whose default ends the
 * process (SIGUSR1 opens the inspector), and SIGKILL, which cannot be caught
 * — for those, the sandbox's own CPU-time limit ({@link codeCellSandboxCommand})
 * is what ends a sandbox left behind.
 */
function installExitHooks(): void {
  if (exitHooksInstalled) return;
  exitHooksInstalled = true;
  process.on('exit', killCodeCellSandboxes);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    const onSignal = () => {
      killCodeCellSandboxes();
      if (process.listenerCount(signal) === 1) {
        process.removeListener(signal, onSignal);
        try {
          process.kill(process.pid, signal);
        } catch {
          // Windows cannot raise every signal; end the way the default would.
          process.exit(128 + (signal === 'SIGHUP' ? 1 : signal === 'SIGINT' ? 2 : 15));
        }
      }
    };
    process.prependListener(signal, onSignal);
  }
}

/**
 * Default CPU-time allowance of a sandbox, in seconds, when the caller sets
 * none: twice the longest hard ceiling a run can have (10 minutes).
 */
export const CODE_CELL_SANDBOX_DEFAULT_CPU_SECONDS = 2 * 10 * 60;

/**
 * Runs `node` under a kernel CPU-time limit (RLIMIT_CPU) and no core dumps,
 * then `exec`s it: same pid, same descriptors (stdin, the IPC channel), same
 * argv. `$1` is the limit; the rest is the command. `PWD` / `OLDPWD`, which
 * the shell would export, would tell the sandbox the server's directory.
 */
const CPU_LIMIT_SHELL =
  'ulimit -c 0 2>/dev/null; ulimit -t "$1" 2>/dev/null; shift; unset PWD OLDPWD; exec "$@"';

/**
 * The command that starts a sandbox. On POSIX it goes through `/bin/sh` to
 * set a CPU-time limit the kernel enforces on its own: if the server is
 * SIGKILLed (the OOM killer, `kill -9`), no handler of ours runs, and a cell
 * stuck in a busy loop never reads its IPC channel to notice — without this
 * it would spin at 100% CPU forever. With it, the kernel ends it (SIGXCPU,
 * then SIGKILL) once it has used `cpuSeconds` of CPU. Windows, or a system
 * without `/bin/sh`, starts `node` directly and has no such limit.
 */
export function codeCellSandboxCommand(
  argv: readonly string[],
  cpuSeconds: number,
  platform: NodeJS.Platform = process.platform,
  hasShell: () => boolean = () => existsSync('/bin/sh')
): { command: string; args: string[] } {
  const seconds = Math.ceil(cpuSeconds);
  if (platform === 'win32' || !(seconds > 0) || !hasShell()) {
    return { command: process.execPath, args: [...argv] };
  }
  return {
    command: '/bin/sh',
    args: ['-c', CPU_LIMIT_SHELL, 'fox-code-cell', String(seconds), process.execPath, ...argv],
  };
}

/**
 * Start one sandbox process running `source` (an ES module). The caller owns
 * the process: it talks to it over IPC and must kill it when the run ends.
 * Until it exits it is also on the list {@link killCodeCellSandboxes} kills.
 */
export function spawnCodeCellSandbox(
  source: string,
  options: { heapMb?: number; env?: NodeJS.ProcessEnv; cpuLimitSeconds?: number } = {}
): ChildProcess {
  const env = options.env ?? process.env;
  const { command, args } = codeCellSandboxCommand(
    codeCellSandboxExecArgv(options.heapMb, { nodeOptions: env.NODE_OPTIONS ?? '' }),
    options.cpuLimitSeconds ?? CODE_CELL_SANDBOX_DEFAULT_CPU_SECONDS
  );
  const child = spawn(command, args, {
    env: codeCellSandboxEnv(env),
    // The module's URL is file://<cwd>/[eval1], and every stack trace a cell
    // can build carries it. Run from the filesystem root so a trace shows
    // nothing of where the server lives.
    cwd: parse(process.execPath).root,
    // stdin carries the module source; stdout is unused (a cell's
    // console.log goes nowhere); stderr is kept (bounded, by the caller) to
    // explain a crash; fd 3 is the IPC channel.
    stdio: ['pipe', 'ignore', 'pipe', 'ipc'],
    serialization: 'advanced',
    windowsHide: true,
  });
  if (child.pid !== undefined) {
    installExitHooks();
    liveSandboxes.add(child);
    child.once('exit', () => liveSandboxes.delete(child));
  }
  // A child that dies before reading its source makes this write fail with
  // EPIPE; the exit is what the caller reports, so the write error is noise.
  child.stdin?.on('error', () => {});
  child.stdin?.end(source);
  return child;
}
