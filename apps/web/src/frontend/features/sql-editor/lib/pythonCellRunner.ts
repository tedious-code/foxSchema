/**
 * Manages a warm, lazy-loaded Pyodide Web Worker for `-- @py` / `-- @python`
 * code cells in the SQL Editor.
 *
 * Requests are serialized through a strict FIFO queue so multi-destination
 * fan-out (`Promise.allSettled`) never collides on listeners or worker state.
 * On timeout or fatal worker error the worker is terminated and recreated on
 * the next queued run.
 */
import type { SqlStatementResult } from '@/shared/api/sqlApi';
import { loadOnce } from '@/shared/lib/loadOnce';
import type { CodeCellLast, CodeCellResult, CodeCellVars } from './codeCellExec';

const COLD_START_TIMEOUT_MS = 30_000;
const WARM_RUN_TIMEOUT_MS = 10_000;

let nextPyId = 1;
let warmWorker: Worker | null = null;
let warmReady = false;
let runQueue: Promise<void> = Promise.resolve();

export type RunPythonCellArgs = {
  body: string;
  last: CodeCellLast;
  vars: CodeCellVars;
  maxRows: number;
  timeoutMs?: number;
  indexUrl?: string;
};

const fetchPythonWorkerCtor = loadOnce(async () => {
  const mod = await import('./pythonCell.worker.ts?worker');
  return (mod as { default?: new () => Worker }).default ?? null;
});

async function loadPythonWorkerCtor(): Promise<(new () => Worker) | null> {
  if (typeof Worker === 'undefined') return null;
  return fetchPythonWorkerCtor().catch(() => null);
}

/** Terminate any warm Pyodide worker (used on timeout, error, or tests). */
export function resetPythonWorker(): void {
  if (warmWorker) {
    try {
      warmWorker.terminate();
    } catch {
      /* ignore */
    }
    warmWorker = null;
  }
  warmReady = false;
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

async function runSinglePythonCell(
  args: RunPythonCellArgs,
  workerCtorOverride?: (new () => Worker) | null
): Promise<SqlStatementResult> {
  const started = Date.now();
  const WorkerCtor =
    workerCtorOverride !== undefined ? workerCtorOverride : await loadPythonWorkerCtor();

  if (!WorkerCtor) {
    return {
      ok: false,
      error: 'Python cells require Web Worker support in your browser.',
      durationMs: Date.now() - started,
    };
  }

  const defaultTimeout = warmReady ? WARM_RUN_TIMEOUT_MS : COLD_START_TIMEOUT_MS;
  const timeoutMs =
    args.timeoutMs !== undefined ? Math.max(args.timeoutMs, 100) : defaultTimeout;

  if (!warmWorker) {
    try {
      warmWorker = new WorkerCtor();
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to start Python worker',
        durationMs: Date.now() - started,
      };
    }
  }

  const worker = warmWorker;
  const id = nextPyId++;

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as { id: number } & CodeCellResult;
      if (!data || data.id !== id) return;
      finish(toStatementResult(data, started), true);
    };

    const onError = (err: ErrorEvent) => {
      finish(
        {
          ok: false,
          error: err.message || 'Python cell worker error',
          durationMs: Date.now() - started,
        },
        false
      );
    };

    const cleanupListeners = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (typeof worker.removeEventListener === 'function') {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
      } else {
        worker.onmessage = null;
        worker.onerror = null;
      }
    };

    const finish = (result: SqlStatementResult, keepWarm: boolean) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (!keepWarm) {
        resetPythonWorker();
      } else {
        warmReady = true;
      }
      resolve(result);
    };

    if (typeof worker.addEventListener === 'function') {
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
    } else {
      worker.onmessage = onMessage;
      worker.onerror = onError;
    }

    timer = setTimeout(() => {
      finish(
        {
          ok: false,
          error: `Python cell timed out after ${timeoutMs}ms`,
          durationMs: Date.now() - started,
        },
        false
      );
    }, timeoutMs);

    try {
      worker.postMessage({
        id,
        body: args.body,
        last: args.last,
        vars: args.vars,
        maxRows: args.maxRows,
        indexUrl: args.indexUrl,
      });
    } catch (err: unknown) {
      finish(
        {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to send message to Python worker',
          durationMs: Date.now() - started,
        },
        false
      );
    }
  });
}

export function runPythonCodeCell(
  args: RunPythonCellArgs,
  workerCtorOverride?: (new () => Worker) | null
): Promise<SqlStatementResult> {
  const resultPromise = runQueue.then(() => runSinglePythonCell(args, workerCtorOverride));
  runQueue = resultPromise.then(
    () => undefined,
    () => undefined
  );
  return resultPromise;
}
