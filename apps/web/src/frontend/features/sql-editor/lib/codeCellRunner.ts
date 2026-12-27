/**
 * Run a SQL Editor JS/TS/Node code cell.
 * Browser fences (`-- @js` / `-- @ts`) use a Web Worker (in-process
 * `executeCodeCell` fallback when Worker is unavailable); Node fences
 * (`-- @node` / `-- @nodets`) POST to the FoxSchema server.
 */

import {
  runCodeCellOnServer,
  transpileCodeCell,
  type BeamEndpointPayload,
  type SqlStatementResult,
} from '@/shared/api/sqlApi';
import type { ConnectionRef } from '@/shared/api/schemaApi';
import { usesServerBeam } from '@foxschema/shared';
import { errorMessage } from '@foxschema/ui-shared';
export { usesServerBeam };
import type { SetDirective, SqlVariable } from '@/shared/lib/sql-variables';
import { parseSetDirectives } from '@/shared/lib/sql-variables';
import {
  parseCodeCell,
  stripFullLineSqlComments,
  codeCellNeedsTs,
  isNodeCodeCellKind,
  isPythonCodeCellKind,
  nodeCodeCellWireKind,
  type CodeCellKind,
} from '@/shared/lib/sql-splitter';
import { runPythonCodeCell } from './pythonCellRunner';
import {
  executeCodeCell,
  sanitizeVarsForCodeCell,
  type CodeCellLast,
  type CodeCellResult,
  type CodeCellVars,
} from './codeCellExec';
import { loadOnce } from '@/shared/lib/loadOnce';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_NODE_TIMEOUT_MS = 10_000;

let nextId = 1;

export type RunCodeCellArgs = {
  /** Full statement text including fence markers (and optional `@set` lines). */
  statement: string;
  last: CodeCellLast;
  variables: SqlVariable[];
  maxRows: number;
  timeoutMs?: number;
  /**
   * Connection a `-- @node` cell's `sql` bridge runs against. Browser cells
   * (`-- @js` / `-- @ts`) have no bridge and ignore this.
   */
  ref?: ConnectionRef;
  /** Server Beam endpoints for `sql.on('source'|'target')`. */
  beam?: BeamEndpointPayload[];
  /** Mirrors Safe mode; the server rejects writes from `sql` when false. */
  allowWrites?: boolean;
  /** Stop: ends a server cell. Browser cells end at their own time limit. */
  signal?: AbortSignal;
};

/**
 * Detect a fenced code cell, allowing leading `-- @set` above the fence.
 */
export function detectCodeCell(
  statement: string
): { kind: CodeCellKind; body: string; closed: boolean } | null {
  const afterSets = parseSetDirectives(statement).sql;
  return parseCodeCell(afterSets) ?? parseCodeCell(statement);
}

/** Prepare body + kind from a fenced statement (strips @set, fence markers, full-line SQL `--` comments). */
export function prepareCodeCellSource(statement: string):
  | { ok: true; kind: CodeCellKind; body: string; directives: SetDirective[] }
  | { ok: false; error: string } {
  const leading = parseSetDirectives(statement);
  const cell = parseCodeCell(leading.sql);
  if (!cell) return { ok: false, error: 'Not a code cell' };
  const inner = parseSetDirectives(cell.body);
  return {
    ok: true,
    kind: cell.kind,
    // Python comments use `#`, not `--`; stripping `--` lines would corrupt
    // multi-line Python strings (e.g. `"""\n---\n"""` or CLI `--flag` lines).
    body: isPythonCodeCellKind(cell.kind) ? inner.sql : stripFullLineSqlComments(inner.sql),
    directives: [...leading.directives, ...inner.directives],
  };
}

/** TypeScript cells are compiled by the server (no compiler download), then run here. */
async function transpileTs(body: string): Promise<string> {
  return transpileCodeCell(body);
}

function toStatementResult(result: CodeCellResult, started: number): SqlStatementResult {
  const durationMs = Date.now() - started;
  if (!result.ok) {
    return { ok: false, error: result.error, durationMs };
  }
  return {
    ok: true,
    columns: result.columns,
    rows: result.rows,
    rowCount: result.rowCount,
    truncated: result.truncated,
    hasNext: false,
    durationMs,
  };
}

const fetchWorkerCtor = loadOnce(async () => {
  const mod = await import('./codeCell.worker.ts?worker');
  return (mod as { default?: new () => Worker }).default ?? null;
});

/** A failed fetch runs this cell in-process and is retried on the next run. */
async function loadWorkerCtor(): Promise<(new () => Worker) | null> {
  if (typeof Worker === 'undefined') return null;
  return fetchWorkerCtor().catch(() => null);
}

function runInWorker(args: {
  WorkerCtor: new () => Worker;
  body: string;
  last: CodeCellLast;
  vars: CodeCellVars;
  maxRows: number;
  timeoutMs: number;
  started: number;
}): Promise<SqlStatementResult> {
  const { WorkerCtor, body, last, vars, maxRows, timeoutMs, started } = args;

  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const id = nextId++;

    const finish = (result: SqlStatementResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      try {
        worker?.terminate();
      } catch {
        /* ignore */
      }
      resolve(result);
    };

    try {
      worker = new WorkerCtor();
    } catch {
      // Worker construction failed — run in-process (no timeout enforcement here).
      void executeCodeCell({ body, last, vars, maxRows }).then((r) => {
        resolve(toStatementResult(r, started));
      });
      return;
    }

    timer = setTimeout(() => {
      finish({
        ok: false,
        error: `Code cell timed out after ${timeoutMs}ms`,
        durationMs: Date.now() - started,
      });
    }, timeoutMs);

    worker.onmessage = (ev: MessageEvent) => {
      const data = ev.data as { id: number } & CodeCellResult;
      if (data.id !== id) return;
      finish(toStatementResult(data, started));
    };
    worker.onerror = (err) => {
      finish({
        ok: false,
        error: err.message || 'Code cell worker error',
        durationMs: Date.now() - started,
      });
    };

    worker.postMessage({ id, body, last, vars, maxRows });
  });
}

/** What each browser says when it refuses or fails a fetch: Chrome and Edge, Firefox, Safari. */
const FETCH_FAILED = /failed to fetch|networkerror when attempting to fetch|^(?:typeerror: )?load failed$/i;

/**
 * A browser cell may only call Fox itself (the page's `connect-src`), and the
 * browser reports a blocked call as the same bare "Failed to fetch" as a dead
 * network. Say what to change.
 */
function explainBlockedFetch(result: SqlStatementResult, kind: string): SqlStatementResult {
  if (result.ok || !FETCH_FAILED.test(result.error ?? '')) return result;
  const server = kind === 'ts' ? '-- @nodets' : '-- @node';
  return {
    ...result,
    error: `${result.error}. This cell runs in your browser, where Fox does not let it call other sites. Start it with ${server} instead of -- @${kind} to run it on the Fox server.`,
  };
}

/**
 * Execute a fenced code cell. Returns the same shape as SQL statement results.
 * Also returns parsed `@set` directives so the store can apply them.
 */
export async function runCodeCell(
  args: RunCodeCellArgs
): Promise<{ result: SqlStatementResult; directives: SetDirective[] }> {
  const started = Date.now();
  const prepared = prepareCodeCellSource(args.statement);
  if (!prepared.ok) {
    return {
      result: { ok: false, error: prepared.error, durationMs: Date.now() - started },
      directives: [],
    };
  }

  // Python (Pyodide WASM) → browser Web Worker (never forward secret variables)
  if (isPythonCodeCellKind(prepared.kind)) {
    const publicVars = sanitizeVarsForCodeCell(args.variables.filter((v) => !v.secret));
    const result = await runPythonCodeCell({
      body: prepared.body,
      last: args.last,
      vars: publicVars,
      maxRows: args.maxRows,
      timeoutMs: args.timeoutMs,
    });
    return { result, directives: prepared.directives };
  }

  const vars = sanitizeVarsForCodeCell(args.variables);

  // Node / Node-TS → server
  if (isNodeCodeCellKind(prepared.kind)) {
    const timeoutMs = args.timeoutMs ?? DEFAULT_NODE_TIMEOUT_MS;
    try {
      const result = await runCodeCellOnServer({
        body: prepared.body,
        kind: nodeCodeCellWireKind(prepared.kind),
        last: args.last,
        vars,
        maxRows: args.maxRows,
        timeoutMs,
        ref: args.ref,
        beam: args.beam,
        allowWrites: args.allowWrites,
      }, args.signal);
      return { result, directives: prepared.directives };
    } catch (error: unknown) {
      return {
        result: {
          ok: false,
          error: errorMessage(error),
          durationMs: Date.now() - started,
        },
        directives: prepared.directives,
      };
    }
  }

  let body = prepared.body;
  try {
    if (codeCellNeedsTs(prepared.kind)) {
      body = await transpileTs(body);
    }
  } catch (error: unknown) {
    return {
      result: {
        ok: false,
        error: `TypeScript: ${errorMessage(error)}`,
        durationMs: Date.now() - started,
      },
      directives: prepared.directives,
    };
  }

  const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const execArgs = { body, last: args.last, vars, maxRows: args.maxRows };

  const WorkerCtor = await loadWorkerCtor();
  if (!WorkerCtor) {
    return {
      result: explainBlockedFetch(toStatementResult(await executeCodeCell(execArgs), started), prepared.kind),
      directives: prepared.directives,
    };
  }

  const result = await runInWorker({ WorkerCtor, ...execArgs, timeoutMs, started });
  return { result: explainBlockedFetch(result, prepared.kind), directives: prepared.directives };
}
