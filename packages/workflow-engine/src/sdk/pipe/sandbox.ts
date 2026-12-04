/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow engine — moved from FoxAgent (packages/sdk/src/pipe/sandbox.ts).
 */
import { spawn } from 'node:child_process';
import { parse } from 'node:path';
import { Worker } from 'node:worker_threads';

/**
 * Runs untrusted transform code in an isolated child process (default) or
 * worker thread, with a deadline enforced by killing it.
 *
 * `pipe.timeoutMs` bounds work that yields to the event loop, which covers a
 * stuck request or query. It cannot touch a synchronous busy loop: JavaScript
 * runs one thing at a time, so `while (true) {}` inside a pipe freezes the
 * event loop and *every other run on the instance* stops — timers included, so
 * the timeout that was supposed to save you never fires either. Nothing on that
 * thread can help. The only fix is for the code to be somewhere the host can
 * terminate.
 *
 * This is the execution path for code the engine did not write: plugin pipes
 * and user-authored expressions. Built-in pipes stay in-process — the boundary
 * costs a process and a JSON round-trip per call, which is not worth paying to
 * protect the engine from itself.
 *
 * Contained, and pinned by `sandbox-containment.test.ts` against hostile code
 * trying constructor chains, `eval`, dynamic `import()`, or `node:sqlite`:
 *
 *  - **The filesystem.** Denied outright: the child starts under
 *    `--permission` with no `--allow-*` grants, so a read fails with
 *    ERR_ACCESS_DENIED at the runtime level, and `cwd` is the filesystem root.
 *  - **`node:sqlite`.** Disabled with `--no-experimental-sqlite` (fail-closed
 *    if a Node build exposes `node:sqlite` without a switch to disable it),
 *    because `node:sqlite` opens files in C++ outside `--permission`.
 *  - **Code generation from strings.** Disabled at the V8 level with
 *    `--disallow-code-generation-from-strings`, and `Function` /
 *    `AsyncFunction` / `GeneratorFunction` / `AsyncGeneratorFunction` / `eval`
 *    are neutralized in-realm as defense-in-depth. User code is compiled once
 *    via `vm.compileFunction` (with no dynamic `import()` callback).
 *  - **Spawning a process.** Denied by `--permission` with no
 *    `--allow-child-process`.
 *  - **The host environment.** Started with `env: {}` and `process.env`
 *    emptied + `process` / `globalThis` scrubbed before user code runs.
 *  - **Infinite loops**, **runaway allocation**, and **output floods**: killed
 *    on the deadline, capped by `--max-old-space-size`, and strictly bounded
 *    on stdout/stderr bytes in the parent process.
 *  - **Network.** Globals (`fetch`, `WebSocket`, …) are deleted and shadowed,
 *    `require` / `process.getBuiltinModule` / dynamic `import()` are removed,
 *    and `--allow-net` is never granted.
 */

export class SandboxTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`sandboxed code exceeded its ${timeoutMs}ms budget and was terminated`);
    this.name = 'SandboxTimeoutError';
  }
}

export class SandboxError extends Error {
  constructor(
    message: string,
    /** What the code logged before it failed — often the best clue to why. */
    readonly logs: SandboxLog[] = [],
  ) {
    super(`sandboxed code failed: ${message}`);
    this.name = 'SandboxError';
  }
}

/** A line sandboxed code wrote with `console`. */
export interface SandboxLog {
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface SandboxOutcome {
  result: unknown;
  logs: SandboxLog[];
}

/**
 * Optional delegate invoked for `isolation: 'process'` calls. Used when the
 * workflow engine itself runs inside a `--permission` child without
 * `--allow-child-process`, so it forwards untrusted script execution over
 * private IPC to the parent FoxSchema process.
 */
export type ScriptSandboxDelegate = (
  body: string,
  records: Record<string, unknown>[],
  options: SandboxOptions,
) => Promise<SandboxOutcome>;

let scriptSandboxDelegate: ScriptSandboxDelegate | undefined;

export function setScriptSandboxDelegate(
  delegate: ScriptSandboxDelegate | undefined,
): void {
  scriptSandboxDelegate = delegate;
}

/** What either isolation body sends back. */
interface SandboxMessage {
  ok: boolean;
  result?: unknown;
  message?: string;
  logs?: SandboxLog[];
}

/** The outcome a body's message describes, or its failure thrown. */
function settle(message: SandboxMessage): SandboxOutcome {
  const logs = message.logs ?? [];
  if (!message.ok) throw new SandboxError(message.message ?? 'unknown error', logs);
  return { result: message.result, logs };
}

/** Lines kept per call, and characters per line: a script logging per record must not flood the run. */
const MAX_SANDBOX_LOGS = 100;
const MAX_SANDBOX_LOG_CHARS = 2_000;

/** Hard byte cap on child stdout (serialized result + logs) so a hostile script cannot OOM the parent. */
export const MAX_SANDBOX_STDOUT_BYTES = 8 * 1024 * 1024;
/** Hard byte cap on child stderr kept to explain a crash. */
export const MAX_SANDBOX_STDERR_BYTES = 4_096;

/** What {@link workflowSandboxExecArgv} reads from the running Node; tests inject it. */
export interface WorkflowSandboxRuntime {
  /** Flags this Node accepts. Default: `process.allowedNodeEnvironmentFlags`. */
  allowedFlags?: { has(flag: string): boolean };
  /** Whether `node:sqlite` loads without a flag. Default: asked of this process. */
  sqliteLoadable?: boolean;
}

function sqliteLoadsHere(): boolean {
  try {
    return process.getBuiltinModule?.('node:sqlite') !== undefined;
  } catch {
    return false;
  }
}

/**
 * Node CLI flags for the child-process script sandbox.
 *
 * Grants ZERO `--allow-*` capabilities, disables `node:sqlite` (failing closed
 * if `node:sqlite` is loadable and cannot be disabled), disables code
 * generation from strings at the V8 level, and caps the V8 old-generation heap.
 */
export function workflowSandboxExecArgv(
  heapMb = 128,
  runtime: WorkflowSandboxRuntime = {},
): string[] {
  const allowed = runtime.allowedFlags ?? process.allowedNodeEnvironmentFlags;
  const argv: string[] = [
    allowed.has('--permission') ? '--permission' : '--experimental-permission',
  ];
  if (allowed.has('--no-experimental-sqlite')) {
    argv.push('--no-experimental-sqlite');
  } else if (runtime.sqliteLoadable ?? sqliteLoadsHere()) {
    throw new Error(
      'Workflow script sandbox cannot start on this Node: node:sqlite is available and cannot be ' +
        'turned off, and it reads and writes files outside the permission model.',
    );
  }
  argv.push(
    '--disallow-code-generation-from-strings',
    `--max-old-space-size=${heapMb}`,
  );
  return argv;
}

/**
 * Node worker `execArgv` flags for opt-in `isolation: 'thread'`.
 *
 * Node's `Worker` rejects `--disallow-code-generation-from-strings` in
 * `execArgv`, so thread mode enforces `--permission` + `--no-experimental-sqlite`
 * at the runtime level and seals string compilers / host globals in-realm.
 */
export function workflowWorkerExecArgv(
  runtime: WorkflowSandboxRuntime = {},
): string[] {
  const allowed = runtime.allowedFlags ?? process.allowedNodeEnvironmentFlags;
  const argv: string[] = [
    allowed.has('--permission') ? '--permission' : '--experimental-permission',
  ];
  if (allowed.has('--no-experimental-sqlite')) {
    argv.push('--no-experimental-sqlite');
  } else if (runtime.sqliteLoadable ?? sqliteLoadsHere()) {
    throw new Error(
      'Workflow script sandbox cannot start on this Node: node:sqlite is available and cannot be ' +
        'turned off, and it reads and writes files outside the permission model.',
    );
  }
  return argv;
}

/**
 * The `console` sandboxed code sees: it collects lines instead of writing to
 * a stdout the host reads its result from. Shared by both isolation bodies.
 */
const CAPTURE_CONSOLE = `
const logs = [];
const capture = (level) => (...args) => {
  if (logs.length >= ${MAX_SANDBOX_LOGS}) return;
  const text = args.map((value) => {
    if (typeof value === 'string') return value;
    try { return String(JSON.stringify(value)); } catch (error) { return String(value); }
  }).join(' ');
  logs.push({ level, message: text.slice(0, ${MAX_SANDBOX_LOG_CHARS}) });
};
const sandboxConsole = {
  log: capture('info'), info: capture('info'), debug: capture('info'),
  warn: capture('warn'), error: capture('error'),
};
`;

/**
 * Parameter names shadowed as `undefined` around compiled user code so direct
 * identifiers never walk to global bindings.
 */
const SHADOWED_GLOBALS = [
  'require',
  'process',
  'module',
  'exports',
  'global',
  'globalThis',
  'fetch',
  'WebSocket',
  'XMLHttpRequest',
  'EventSource',
  'Worker',
  'WebAssembly',
  'Function',
  'Buffer',
  '__dirname',
  '__filename',
] as const;

/**
 * In-realm lockdown shared by both process and thread sandboxes.
 *
 * Runs AFTER capturing `compileFunction` and the IPC/stdio callbacks, and
 * BEFORE compiling or running user code. Neutralizes `Function` /
 * `AsyncFunction` / `GeneratorFunction` / `AsyncGeneratorFunction` / `eval`,
 * strips dangerous `process.*` properties (`getBuiltinModule`, `kill`,
 * `binding`, `dlopen`, …), empties `process.env`/`argv`, and removes host and
 * network globals from `globalThis`.
 */
const SANDBOX_LOCKDOWN = `
const RealFunction = Function;
const RealProxy = Proxy;
const defineProp = Object.defineProperty;
const getProto = Object.getPrototypeOf;

function lockdownRealm() {
  try {
    if (typeof process === 'object' && process !== null) {
      try { process.env = {}; } catch {}
      try { process.argv = []; } catch {}
      for (const prop of [
        'getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'kill',
        'chdir', 'umask', 'setuid', 'setgid', 'initgroups', 'setgroups',
        'abort', 'reallyExit', 'exit', 'mainModule', 'stdin', 'stdout', 'stderr',
      ]) {
        try {
          defineProp(process, prop, {
            value: undefined,
            writable: false,
            configurable: false,
            enumerable: false,
          });
        } catch {
          try { delete process[prop]; } catch {}
        }
      }
    }
  } catch {}

  for (const name of [
    'process', 'require', 'module', 'exports', '__filename', '__dirname',
    'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker',
    'WebAssembly', 'navigator', 'Buffer',
  ]) {
    try { delete globalThis[name]; } catch {}
  }

  const blockCtor = (ctor, label) => new RealProxy(ctor, {
    apply() { throw new Error('Sandboxed script may not use ' + label); },
    construct() { throw new Error('Sandboxed script may not use ' + label); },
  });
  const sealProp = (owner, key, value) => {
    try {
      defineProp(owner, key, {
        value,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    } catch {}
  };

  const blockedFunction = blockCtor(RealFunction, 'Function()');
  sealProp(RealFunction.prototype, 'constructor', blockedFunction);
  try {
    const AsyncFn = getProto(async function () {}).constructor;
    sealProp(AsyncFn.prototype, 'constructor', blockCtor(AsyncFn, 'AsyncFunction()'));
  } catch {}
  try {
    const GenFn = getProto(function* () {}).constructor;
    sealProp(GenFn.prototype, 'constructor', blockCtor(GenFn, 'GeneratorFunction()'));
  } catch {}
  try {
    const AsyncGenFn = getProto(async function* () {}).constructor;
    sealProp(AsyncGenFn.prototype, 'constructor', blockCtor(AsyncGenFn, 'AsyncGeneratorFunction()'));
  } catch {}
  sealProp(globalThis, 'Function', blockedFunction);
  sealProp(globalThis, 'eval', () => {
    throw new Error('Sandboxed script may not use eval');
  });
}

const SHADOWED_PARAMS = ${JSON.stringify(SHADOWED_GLOBALS)};
function compileUserScript(compileFn, body) {
  const factory = compileFn(
    '"use strict";\\nreturn async function (records, console) {\\n' + body + '\\n};',
    SHADOWED_PARAMS,
    { filename: 'workflow-script.js' },
  );
  return factory();
}
`;

export interface SandboxOptions {
  /** Hard budget. The thread or process is killed when it elapses. */
  timeoutMs: number;
  /**
   * `process` is the default and the only setting that actually denies the
   * filesystem: Node's permission model grants fs to a worker from its parent,
   * so a thread can never be more restricted than the engine that spawned it.
   * A fresh process starts with nothing granted.
   *
   * `thread` is the faster path (no process spawn per call) and keeps every
   * other guarantee — spawning, the host environment, timeouts, memory. Choose
   * it only for code you would have been willing to run in-process anyway.
   */
  isolation?: 'process' | 'thread';
  /** Heap cap in MB, so runaway allocation dies in the worker, not the host. */
  maxOldGenerationSizeMb?: number;
}

/**
 * The worker body. Kept as a string rather than a separate file so the runtime
 * package has no build-order dependency on an emitted worker artifact — this
 * has to work identically under `tsx`, under vitest, and from compiled output.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { compileFunction } = require('node:vm');

// Captured before lockdown, because afterwards host primitives are gone.
const post = parentPort.postMessage.bind(parentPort);
const payload = workerData;

${SANDBOX_LOCKDOWN}
${CAPTURE_CONSOLE}

(async () => {
  try {
    lockdownRealm();
    const fn = compileUserScript(compileFunction, payload.body);
    const result = await fn(payload.records, sandboxConsole);
    post({ ok: true, result, logs });
  } catch (error) {
    post({ ok: false, message: String((error && error.message) || error), logs });
  }
})();
`;

/**
 * The child-process body. Reads `{body, records}` as JSON on stdin and writes
 * one JSON result to stdout, because with the filesystem denied there is no
 * temp file to hand data through.
 */
const PROCESS_SOURCE = `
const { compileFunction } = require('node:vm');
const stdin = process.stdin;
const writeStdout = process.stdout.write.bind(process.stdout);
const exitProcess = process.exit.bind(process);
const onProcess = process.on.bind(process);
const jsonParse = JSON.parse;
const jsonStringify = JSON.stringify;

${SANDBOX_LOCKDOWN}

let input = '';
stdin.setEncoding('utf8');
stdin.on('data', (chunk) => { input += chunk; });
stdin.on('end', async () => {
  ${CAPTURE_CONSOLE}
  let finished = false;
  const finish = (out, code) => {
    if (finished) return;
    finished = true;
    let encoded;
    try {
      encoded = jsonStringify(out);
    } catch (error) {
      encoded = jsonStringify({
        ok: false,
        message: String((error && error.message) || error),
        logs,
      });
    }
    writeStdout(encoded, () => exitProcess(code));
  };

  onProcess('uncaughtException', (error) => {
    finish({ ok: false, message: String((error && error.message) || error), logs }, 0);
  });
  onProcess('unhandledRejection', (error) => {
    finish({ ok: false, message: String((error && error.message) || error), logs }, 0);
  });

  try {
    const payload = jsonParse(input);
    lockdownRealm();
    const fn = compileUserScript(compileFunction, payload.body);
    const result = await fn(payload.records, sandboxConsole);
    finish({ ok: true, result, logs }, 0);
  } catch (error) {
    finish({ ok: false, message: String((error && error.message) || error), logs }, 0);
  }
});
`;

/**
 * Run untrusted code in its own process, with nothing granted.
 *
 * This is what makes the boundary a boundary rather than a blast radius: the
 * child is started under `--permission` with no `--allow-*`,
 * `--no-experimental-sqlite`, `--disallow-code-generation-from-strings`, an
 * empty env, and root `cwd`, with strict parent-side stdout/stderr byte caps.
 */
async function runInProcess(
  body: string,
  records: Record<string, unknown>[],
  options: SandboxOptions,
): Promise<SandboxOutcome> {
  const argv = [
    ...workflowSandboxExecArgv(options.maxOldGenerationSizeMb ?? 128),
    '-e',
    PROCESS_SOURCE,
  ];
  const child = spawn(process.execPath, argv, {
    env: {},
    // Run from the filesystem root so stack traces never disclose server paths.
    cwd: parse(process.execPath).root,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const stdoutChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stdoutOverflow = false;
  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  let timedOut = false;

  const killChild = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  };

  child.stdout.on('data', (chunk: Buffer) => {
    if (stdoutOverflow) return;
    stdoutBytes += chunk.length;
    if (stdoutBytes > MAX_SANDBOX_STDOUT_BYTES) {
      stdoutOverflow = true;
      stdoutChunks.length = 0;
      killChild();
      return;
    }
    stdoutChunks.push(chunk);
  });

  child.stderr.on('data', (chunk: Buffer) => {
    if (stderrBytes >= MAX_SANDBOX_STDERR_BYTES) return;
    const remaining = MAX_SANDBOX_STDERR_BYTES - stderrBytes;
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    stderrChunks.push(slice);
    stderrBytes += slice.length;
  });

  const timer = setTimeout(() => {
    timedOut = true;
    killChild();
  }, options.timeoutMs);
  timer.unref?.();

  try {
    // A child that exits early makes this write fail with EPIPE; report the exit instead.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ body, records }));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });

    if (stdoutOverflow) {
      throw new SandboxError(
        `sandboxed code output exceeded the ${Math.round(MAX_SANDBOX_STDOUT_BYTES / (1024 * 1024))} MB size limit`,
      );
    }
    if (timedOut) {
      throw new SandboxTimeoutError(options.timeoutMs);
    }

    const stdout = Buffer.concat(stdoutChunks, stdoutBytes).toString('utf8');
    const stderr = Buffer.concat(stderrChunks, stderrBytes).toString('utf8');

    if (code !== 0 || stdout.length === 0) {
      // Killed by the heap cap or crashed — caller gets a clear error rather than a hang.
      throw new SandboxError(stderr.trim() || `sandbox exited with code ${code}`);
    }

    return settle(JSON.parse(stdout) as SandboxMessage);
  } finally {
    clearTimeout(timer);
    killChild();
  }
}

/** {@link runSandboxedWithLogs}, for a caller that only wants the value. */
export async function runSandboxed(
  body: string,
  records: Record<string, unknown>[],
  options: SandboxOptions,
): Promise<unknown> {
  return (await runSandboxedWithLogs(body, records, options)).result;
}

/**
 * Run `body` — a function body receiving `records` and returning a value — in
 * isolation, killing it if it overruns. Resolves with the value and what the
 * code logged.
 */
export async function runSandboxedWithLogs(
  body: string,
  records: Record<string, unknown>[],
  options: SandboxOptions,
): Promise<SandboxOutcome> {
  if ((options.isolation ?? 'process') === 'process') {
    if (scriptSandboxDelegate) {
      return scriptSandboxDelegate(body, records, options);
    }
    return runInProcess(body, records, options);
  }
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { body, records },
    resourceLimits: {
      maxOldGenerationSizeMb: options.maxOldGenerationSizeMb ?? 128,
    },
    // A sandboxed pipe has no business reading the host's environment.
    env: {},
    // Node's permission model, enforced by the runtime rather than by taking
    // names away: `child_process` and `node:sqlite` are denied outright.
    execArgv: workflowWorkerExecArgv(),
    stdout: true,
    stderr: true,
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<SandboxOutcome>((resolve, reject) => {
      timer = setTimeout(() => {
        // terminate() is the whole point: it stops a thread that is not
        // yielding, which no in-process mechanism can do.
        void worker.terminate();
        reject(new SandboxTimeoutError(options.timeoutMs));
      }, options.timeoutMs);
      timer.unref?.();

      worker.once('message', (message: SandboxMessage) => {
        try {
          resolve(settle(message));
        } catch (error) {
          reject(error);
        }
      });
      worker.once('error', (error: Error) => reject(new SandboxError(error.message)));
      worker.once('exit', (code) => {
        // Exit without a message means it was killed — by us, or by the heap
        // cap. Either way the caller gets an error rather than a hang.
        if (code !== 0) {
          reject(new SandboxError(`worker exited with code ${code}`));
        }
      });
    });
  } finally {
    if (timer) clearTimeout(timer);
    await worker.terminate();
  }
}
