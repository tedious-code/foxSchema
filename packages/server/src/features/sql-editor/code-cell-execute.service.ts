/**
 * POST /api/sql/code-cell — run a `-- @node` / `-- @nodets` cell on the
 * FoxSchema Node backend (`kind` is `"js"` | `"ts"` on the wire).
 */

import { randomBytes } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { serialize } from 'node:v8';
import type { BrowserCodeCellKind } from '@foxschema/db';
import { isCodeCellLast, isCodeCellVars } from '@foxschema/features';
import type { CodeCellLast, CodeCellResult, CodeCellVars } from './code-cell-node-exec.service';
import {
  isCellDoneMessage,
  isCellQueryRequest,
  MAX_CELL_QUERIES_IN_FLIGHT,
  MAX_CELL_QUERIES_PER_RUN,
  MAX_CELL_QUERY_PARAMS_BYTES,
  MAX_CELL_QUERY_TEXT_CHARS,
  MAX_CELL_RESULT_BYTES,
  type CellQueryRequest,
  type CellQueryResponse,
} from './code-cell-bridge.service';
import {
  CODE_CELL_SANDBOX_HEAP_MB,
  loadCodeCellSandboxSource,
  spawnCodeCellSandbox,
} from './code-cell-sandbox.service';
import { getLogger } from '../../platform/logger/logger';
import { clampMaxRows } from './sql-execute.service';
import { createBeamSqlCap } from '@foxschema/shared';
import { errorMessage } from '@foxschema/sql';

/** Runs one bridged statement for a cell and returns rows as objects. */
export type CellQueryRunner = (
  text: string,
  params: unknown[],
  alias?: string,
  signal?: AbortSignal
) => Promise<Record<string, unknown>[]>;

function abortErrorFor(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === 'string' && reason) return new Error(reason);
  return new Error('Code cell query cancelled');
}

/**
 * Race `promise` against `signal`. When aborted, swallows any late rejection
 * from `promise` so socket/driver teardown cannot surface as unhandledRejection.
 */
function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortErrorFor(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(abortErrorFor(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export const MAX_CODE_CELL_LENGTH = 100_000;
export const DEFAULT_CODE_CELL_TIMEOUT_MS = 10_000;
export const MAX_CODE_CELL_TIMEOUT_MS = 30_000;
/**
 * How long a sandbox process may take to start and report ready. Separate
 * from the cell's own budget, which starts only once the process is up.
 */
export const CODE_CELL_SANDBOX_START_TIMEOUT_MS = 15_000;
/** stderr kept from a sandbox, to explain a crash. */
const MAX_SANDBOX_STDERR_CHARS = 4_000;

/**
 * The absolute limit on one run, in ms: 20 cell budgets, and never under
 * five minutes (so 5 min at the default 10 s budget, 10 min at the 30 s
 * maximum). The cell clock pauses while bridged queries are in flight —
 * database time is not the cell's — so without this a cell that awaits
 * `pg_sleep(86400)` and then spins would hold a process and a request for a
 * day. This clock never pauses, and SIGKILLs the sandbox when it runs out.
 */
export function codeCellHardCeilingMs(timeoutMs: number): number {
  return Math.max(timeoutMs * 20, 5 * 60_000);
}

const MB = 1024 * 1024;

/** Serialized size of an IPC payload; Infinity if it cannot be serialized. */
function serializedBytes(value: unknown): number {
  try {
    return serialize(value).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Wire language for Node cells (fence `node`/`nodets` already mapped client-side). */
export type CodeCellKindLang = BrowserCodeCellKind;

export type CodeCellRequestBody = {
  body?: unknown;
  kind?: unknown;
  last?: unknown;
  vars?: unknown;
  maxRows?: unknown;
  timeoutMs?: unknown;
};

export function clampCodeCellTimeout(v: unknown): number {
  const n = typeof v === 'number' ? Math.floor(v) : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_CODE_CELL_TIMEOUT_MS;
  return Math.min(Math.max(n, 100), MAX_CODE_CELL_TIMEOUT_MS);
}

export type ValidatedCodeCell = {
  body: string;
  kind: CodeCellKindLang;
  last: CodeCellLast;
  vars: CodeCellVars;
  maxRows: number;
  timeoutMs: number;
};

export function validateCodeCellRequest(
  raw: CodeCellRequestBody
): { ok: true; value: ValidatedCodeCell } | { ok: false; error: string } {
  if (typeof raw.body !== 'string' || !raw.body.trim()) {
    return { ok: false, error: 'body is required' };
  }
  if (raw.body.length > MAX_CODE_CELL_LENGTH) {
    return { ok: false, error: `body must be under ${MAX_CODE_CELL_LENGTH} characters` };
  }
  const kind: CodeCellKindLang | null =
    raw.kind === 'js' || raw.kind === 'ts' ? raw.kind : null;
  if (!kind) return { ok: false, error: 'kind must be "js" or "ts"' };
  const lastCandidate = raw.last ?? null;
  if (!isCodeCellLast(lastCandidate)) {
    return { ok: false, error: 'last must be null or { columns, rows, rowCount }' };
  }
  const varsCandidate = raw.vars ?? {};
  if (!isCodeCellVars(varsCandidate)) {
    return { ok: false, error: 'vars must be an object of variable shapes' };
  }

  return {
    ok: true,
    value: {
      body: raw.body,
      kind,
      last: lastCandidate,
      vars: varsCandidate,
      maxRows: clampMaxRows(raw.maxRows),
      timeoutMs: clampCodeCellTimeout(raw.timeoutMs),
    },
  };
}

/** Strip a TypeScript cell to JavaScript. Used for Node cells, and for browser cells via /sql/code-cell/transpile. */
export async function transpileTs(body: string): Promise<string> {
  const ts = await import('typescript');
  const out = ts.transpileModule(body, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      strict: false,
    },
    reportDiagnostics: true,
  });
  const errs = (out.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errs.length > 0) {
    const msg = errs
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
      .join('; ');
    throw new Error(msg || 'TypeScript transpile failed');
  }
  return out.outputText;
}

/**
 * Cells run ONLY in a sandbox process (`code-cell-sandbox.service.ts`), one
 * per run. There is deliberately no in-process fallback: the timeout is
 * enforced by killing the process, and a busy loop (`while (true) {}`) on the
 * main thread cannot be interrupted — it would wedge the whole API server.
 * The process has no filesystem, no child processes, no secrets in its env
 * and no string-to-code compiler. If it cannot start, the cell fails closed.
 *
 * Nothing the process sends is trusted: messages are shape- and size-checked
 * here, bridged queries are limited per run (in flight and in total), and the
 * run has a hard ceiling on top of the cell clock.
 */
function runInSandbox(args: {
  body: string;
  last: CodeCellLast;
  vars: CodeCellVars;
  maxRows: number;
  timeoutMs: number;
  dialect?: string;
  allowWrites?: boolean;
  /** Runs one bridged `sql` statement. Absent = the cell has no connection. */
  runQuery?: CellQueryRunner;
  /** Server Beam: alias → dialect for the sandbox renderer. */
  beamDialects?: Record<string, string>;
  /** Server Beam: default alias for plain `sql`…``. */
  defaultBeamAlias?: string;
  /** When true, enforce max SQL bridge calls per Execute (all `sql` / `sql.on`). */
  enforceBeamSqlOnCap?: boolean;
  /** Local/test opt-in to allow fetch to loopback/private addresses. Never set from HTTP bodies. */
  allowPrivateFetch?: boolean;
  /** Called with the sandbox's pid once it is spawned (tests, diagnostics). */
  onSpawn?: (pid: number) => void;
  /** Aborted when the caller no longer wants the result (the request closed). */
  signal?: AbortSignal;
}): Promise<CodeCellResult> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    let ceilingTimer: ReturnType<typeof setTimeout> | undefined;
    /** Bridged statements this run has sent, refused ones included. */
    let queriesSent = 0;
    /** Bridged queries running now, and the ones waiting for a slot. */
    let queriesRunning = 0;
    const waitingForSlot: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
    /** Shared abort handle for every parent-side bridged DB query in this run. */
    const queryAbort = new AbortController();
    /** Set once the sandbox reports ready; the cell clock runs only after. */
    let running = false;
    /** Bridged queries in flight; the cell clock is paused while > 0. */
    let inFlight = 0;
    let stderr = '';
    const beamSqlCap = args.enforceBeamSqlOnCap ? createBeamSqlCap() : null;
    /** Serialize Beam bridge work so cap + query stay ordered under Promise.all. */
    let beamBridgeTail: Promise<void> = Promise.resolve();
    const bridgeToken = randomBytes(24).toString('hex');

    const startCellClock = () => {
      timer = setTimeout(() => {
        settle({ ok: false, error: `Code cell timed out after ${args.timeoutMs}ms` });
      }, args.timeoutMs);
    };

    // The timeout budgets the *cell's own* work. A bridged query is the
    // database's time, not the cell's, and can legitimately outlast it — so
    // stop the clock while one is outstanding. Without this, any cell doing
    // real migration work is killed mid-statement. The budget restarts fresh
    // after each query rather than resuming its remainder, so a runaway loop
    // between queries is caught within one full budget. Total time, database
    // time included, is bounded by the hard ceiling (codeCellHardCeilingMs).
    const pauseClock = () => {
      inFlight += 1;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const resumeClock = () => {
      inFlight = Math.max(0, inFlight - 1);
      if (inFlight === 0 && running && !settled && timer === undefined) startCellClock();
    };

    const kill = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    };

    const onAbort = () =>
      settle({ ok: false, error: 'Code cell cancelled: the request was closed before it finished' });

    const settle = (result: CodeCellResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (startTimer !== undefined) clearTimeout(startTimer);
      if (ceilingTimer !== undefined) clearTimeout(ceilingTimer);
      args.signal?.removeEventListener('abort', onAbort);
      // Cancel every in-flight bridged DB query so pool connections are not
      // held after the sandbox is killed on client abort, timeout, or ceiling.
      queryAbort.abort(new Error(result.ok ? 'Code cell finished' : result.error));
      for (const waiter of waitingForSlot.splice(0)) {
        waiter.reject(new Error('Code cell already finished'));
      }
      kill();
      resolve(result);
    };

    const failed = (detail: string) =>
      settle({
        ok: false,
        error: `Code cell sandbox unavailable: ${detail}`,
      });

    if (args.signal?.aborted) {
      onAbort();
      return;
    }
    args.signal?.addEventListener('abort', onAbort, { once: true });

    /** A slot among MAX_CELL_QUERIES_IN_FLIGHT; released slots go to the next waiter. */
    const acquireSlot = (): Promise<void> => {
      if (settled || queryAbort.signal.aborted) {
        return Promise.reject(new Error('Code cell already finished'));
      }
      if (queriesRunning < MAX_CELL_QUERIES_IN_FLIGHT) {
        queriesRunning += 1;
        return Promise.resolve();
      }
      return new Promise<void>((res, rej) => waitingForSlot.push({ resolve: res, reject: rej }));
    };
    const releaseSlot = () => {
      const next = waitingForSlot.shift();
      if (next) next.resolve();
      else queriesRunning = Math.max(0, queriesRunning - 1);
    };

    const send = (message: unknown) => {
      if (!child?.connected) return;
      try {
        child.send(message as Parameters<ChildProcess['send']>[0]);
      } catch {
        /* sandbox already gone */
      }
    };

    const answerQuery = async (req: CellQueryRequest) => {
      if (settled || queryAbort.signal.aborted) return;
      const reply = (res: CellQueryResponse) => send(res);

      // Validated before the clock pauses: a refused query never reaches the
      // database, so it is not database time, and pausing and resuming would
      // hand the cell a fresh budget for every refusal.
      const refuse = (error: string) => {
        reply({ type: 'cell-query-result', id: req.id, ok: false, error });
      };
      if (req.token !== bridgeToken) {
        refuse('SQL bridge rejected: invalid token');
        return;
      }
      // The sandbox checks these too; a message that gets here over a limit
      // was not sent by the sandbox's own `sql`.
      queriesSent += 1;
      if (queriesSent > MAX_CELL_QUERIES_PER_RUN) {
        refuse(
          `A code cell may run at most ${MAX_CELL_QUERIES_PER_RUN} sql\`…\` statements per run. ` +
            'Batch the work (sql.values for multi-row INSERTs) or split it across runs.'
        );
        return;
      }
      if (req.text.length > MAX_CELL_QUERY_TEXT_CHARS) {
        refuse(`sql\`…\` statement is too long (the limit is ${MAX_CELL_QUERY_TEXT_CHARS} characters).`);
        return;
      }
      if (serializedBytes(req.params) > MAX_CELL_QUERY_PARAMS_BYTES) {
        refuse(`sql\`…\` parameters are too large (the limit is ${MAX_CELL_QUERY_PARAMS_BYTES / MB} MB).`);
        return;
      }

      pauseClock();
      const run = async () => {
        if (settled || queryAbort.signal.aborted) {
          throw new Error('Code cell already finished');
        }
        if (!args.runQuery) {
          throw new Error('This cell has no connection — select a credential first');
        }
        // Every bridged call counts (plain `sql` and `sql.on`) when Beam is on.
        beamSqlCap?.take();
        // Each query is a connection to the user's database: a Promise.all of
        // thousands must not become thousands of connections at once.
        await acquireSlot();
        try {
          if (settled || queryAbort.signal.aborted) throw new Error('Code cell already finished');
          const rows = await raceWithAbort(
            args.runQuery(req.text, req.params, req.alias, queryAbort.signal),
            queryAbort.signal
          );
          if (settled || queryAbort.signal.aborted) return;
          reply({ type: 'cell-query-result', id: req.id, ok: true, rows, rowCount: rows.length });
        } finally {
          releaseSlot();
        }
      };

      try {
        if (beamSqlCap) {
          // Queue Beam bridge calls so concurrent cell Promise.all cannot
          // interleave take()+query in surprising ways.
          const prev = beamBridgeTail;
          let release!: () => void;
          beamBridgeTail = new Promise<void>((r) => {
            release = r;
          });
          try {
            await prev;
            if (settled || queryAbort.signal.aborted) return;
            await run();
          } finally {
            release();
          }
        } else {
          await run();
        }
      } catch (error: unknown) {
        if (!settled) {
          reply({ type: 'cell-query-result', id: req.id, ok: false, error: errorMessage(error) });
        }
      } finally {
        resumeClock();
      }
    };

    const start = (source: string) => {
      if (settled) return;
      try {
        // Twice the hard ceiling in CPU-seconds: the kernel's own backstop for
        // a sandbox whose server was SIGKILLed. The ceiling (wall time) ends
        // every run first; CPU time can outpace wall time only across threads.
        child = spawnCodeCellSandbox(source, {
          cpuLimitSeconds: Math.ceil((2 * codeCellHardCeilingMs(args.timeoutMs)) / 1000),
        });
      } catch (error: unknown) {
        failed(errorMessage(error));
        return;
      }
      const spawned = child;
      if (spawned.pid !== undefined) args.onSpawn?.(spawned.pid);

      const ceilingMs = codeCellHardCeilingMs(args.timeoutMs);
      ceilingTimer = setTimeout(() => {
        settle({
          ok: false,
          error:
            `Code cell stopped: one run may take at most ${Math.round(ceilingMs / 60_000)} minutes ` +
            'in total, time in sql`…` queries included (the hard limit)',
        });
      }, ceilingMs);

      startTimer = setTimeout(() => {
        if (!running) failed(`did not start within ${CODE_CELL_SANDBOX_START_TIMEOUT_MS}ms`);
      }, CODE_CELL_SANDBOX_START_TIMEOUT_MS);

      spawned.stderr?.setEncoding('utf8');
      spawned.stderr?.on('data', (chunk: string) => {
        if (stderr.length < MAX_SANDBOX_STDERR_CHARS) {
          stderr = (stderr + chunk).slice(0, MAX_SANDBOX_STDERR_CHARS);
        }
      });

      spawned.on('message', (msg: unknown) => {
        if (settled) return;
        if (isCellReadyMessage(msg)) {
          if (running) return;
          running = true;
          if (startTimer !== undefined) clearTimeout(startTimer);
          send({
            type: 'cell-run',
            payload: {
              body: args.body,
              last: args.last,
              vars: args.vars,
              maxRows: args.maxRows,
              bridgeToken,
              dialect: args.dialect,
              allowWrites: args.allowWrites,
              beamDialects: args.beamDialects,
              defaultBeamAlias: args.defaultBeamAlias,
              allowPrivateFetch: args.allowPrivateFetch === true,
            },
          });
          startCellClock();
          return;
        }
        if (isCellQueryRequest(msg)) {
          void answerQuery(msg);
          return;
        }
        if (isCellDoneMessage(msg)) {
          // The sandbox refuses an oversized result itself; one that arrives
          // anyway did not come from its own code, and is not passed on.
          const bytes = serializedBytes(msg.result);
          if (bytes > MAX_CELL_RESULT_BYTES) {
            settle({
              ok: false,
              error: `Code cell result is too large (the limit is ${MAX_CELL_RESULT_BYTES / MB} MB)`,
            });
            return;
          }
          settle(msg.result as CodeCellResult);
        }
      });
      spawned.on('error', (error) => {
        if (!settled) failed(errorMessage(error));
      });
      // 'close', not 'exit': it comes after stdio and the IPC channel are
      // drained, so a result or error sent just before the process ended is
      // read first rather than lost behind "exited with code 1".
      spawned.on('close', (code, signal) => {
        if (settled) return;
        if (/heap out of memory|Reached heap limit/i.test(stderr)) {
          settle({
            ok: false,
            error: `Code cell ran out of memory (limit ${CODE_CELL_SANDBOX_HEAP_MB} MB)`,
          });
          return;
        }
        if (signal === 'SIGXCPU') {
          settle({ ok: false, error: 'Code cell used up its CPU-time limit and was stopped' });
          return;
        }
        const why = signal ? `signal ${signal}` : `code ${code}`;
        const excerpt = stderrExcerpt(stderr);
        failed(`sandbox exited with ${why}${excerpt ? ` (${excerpt})` : ''}`);
      });
    };

    loadCodeCellSandboxSource().then(start, (error: unknown) => {
      // The reason names server paths: the log gets it, the browser does not.
      getLogger().error(
        { component: 'code-cell', err: error },
        'code-cell sandbox could not be loaded; Node code cells cannot run'
      );
      failed('it could not be loaded on the server (see the server log)');
    });
  });
}

/**
 * One line of a crashed sandbox's stderr for the browser: the error line if
 * there is one, else the first line. Lines naming a `file://` URL are left
 * out — Node prints the module's URL, which holds the server's working
 * directory (the source arrives on stdin, so it is `file://<cwd>/[eval1]`).
 */
function stderrExcerpt(stderr: string): string | undefined {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.includes('file://'));
  return lines.find((line) => /^[A-Za-z]*Error\b/.test(line)) ?? lines[0];
}

/** Child → parent: the sandbox installed its listener and wants its run. */
function isCellReadyMessage(msg: unknown): boolean {
  return (
    typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === 'cell-ready'
  );
}

/**
 * Transpile (if needed) and execute a code cell on Node (sandbox process + timeout).
 */
export async function runCodeCellOnServer(
  validated: ValidatedCodeCell,
  options?: {
    dialect?: string;
    allowWrites?: boolean;
    runQuery?: CellQueryRunner;
    beamDialects?: Record<string, string>;
    defaultBeamAlias?: string;
    enforceBeamSqlOnCap?: boolean;
    /** Local/test opt-in to allow fetch to loopback/private addresses. */
    allowPrivateFetch?: boolean;
    /** Called with the sandbox process id once spawned (tests, diagnostics). */
    onSpawn?: (pid: number) => void;
    /** Abort to stop the run and kill its sandbox (the HTTP request closed). */
    signal?: AbortSignal;
  }
): Promise<CodeCellResult & { durationMs: number }> {
  const started = Date.now();
  let body = validated.body;
  try {
    if (validated.kind === 'ts') {
      body = await transpileTs(body);
    }
  } catch (error: unknown) {
    return {
      ok: false,
      error: `TypeScript: ${errorMessage(error)}`,
      durationMs: Date.now() - started,
    };
  }

  const result = await runInSandbox({
    body,
    last: validated.last,
    vars: validated.vars,
    maxRows: validated.maxRows,
    timeoutMs: validated.timeoutMs,
    dialect: options?.dialect,
    allowWrites: options?.allowWrites,
    runQuery: options?.runQuery,
    beamDialects: options?.beamDialects,
    defaultBeamAlias: options?.defaultBeamAlias,
    enforceBeamSqlOnCap: options?.enforceBeamSqlOnCap,
    allowPrivateFetch:
      options?.allowPrivateFetch ?? process.env.FOX_CODE_CELL_ALLOW_PRIVATE_FETCH === 'true',
    onSpawn: options?.onSpawn,
    signal: options?.signal,
  });
  return { ...result, durationMs: Date.now() - started };
}
