/// <reference lib="webworker" />
/**
 * Browser-side Pyodide (WebAssembly) Web Worker for SQL Editor `-- @py` / `-- @python` cells.
 *
 * Security model:
 * - Runs strictly inside the browser's WASM Web Worker sandbox (zero server RCE).
 * - Validates `indexUrl` against an explicit allowlist (pinned jsDelivr Pyodide CDN
 *   or same-origin `/pyodide/`).
 * - Neutralizes browser storage/channel globals (`XMLHttpRequest`, `WebSocket`,
 *   `EventSource`, `indexedDB`, `caches`, `BroadcastChannel`, `importScripts`) and
 *   gates `fetch` so user Python code (`import js; js.fetch(...)` / `pyfetch`)
 *   cannot call same-origin `/api/...` routes or exfiltrate data over the network.
 * - Caps stdout (256 KB), serialized JSON output (4 MB), and recursion depth (16).
 */
import {
  normalizeCodeCellReturn,
  type CodeCellLast,
  type CodeCellResult,
  type CodeCellVars,
} from '@/shared/lib/sql-splitter';

export const DEFAULT_PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';
const ALLOWED_CDN_PREFIX = 'https://cdn.jsdelivr.net/pyodide/';
const MAX_OUTPUT_BYTES = 4_000_000;

export type PythonCellWorkerRequest = {
  id: number;
  body: string;
  last: CodeCellLast;
  vars: CodeCellVars;
  maxRows: number;
  indexUrl?: string;
};

export type PythonCellWorkerResponse = { id: number } & CodeCellResult;

interface PyodideInstance {
  loadPackagesFromImports(code: string): Promise<void>;
  runPythonAsync(code: string): Promise<unknown>;
}

interface PyodideModule {
  loadPyodide(options: { indexURL: string }): Promise<PyodideInstance>;
}

type RunCellProxy = (sourceCode: string, lastJson: string, varsJson: string) => string;

/** Validate Pyodide indexUrl to prevent arbitrary module import sinks. */
export function validatePyodideIndexUrl(raw?: string): string {
  const candidate = (raw || DEFAULT_PYODIDE_INDEX_URL).trim();
  const base = candidate.endsWith('/') ? candidate : `${candidate}/`;
  if (base.startsWith(ALLOWED_CDN_PREFIX)) return base;
  if (base.startsWith('/pyodide/')) return base;
  throw new Error(
    `Blocked Pyodide indexUrl "${candidate}". Only ${ALLOWED_CDN_PREFIX}* or same-origin /pyodide/ is allowed.`
  );
}

const PYTHON_HARNESS = `
import ast
import io
import json
import math
import sys
import traceback
from contextlib import redirect_stdout
from datetime import date, datetime
from decimal import Decimal

_MAX_DEPTH = 16
_MAX_STDOUT = 256_000
_MAX_JSON_BYTES = ${MAX_OUTPUT_BYTES}

def _make_fox_runner():
    def _to_jsonable(val, depth=0, seen=None):
        if depth > _MAX_DEPTH:
            return str(val)
        if val is None or isinstance(val, (bool, int, str)):
            return val
        if isinstance(val, float):
            return val if math.isfinite(val) else None
        if isinstance(val, Decimal):
            f = float(val)
            return f if math.isfinite(f) else None
        if isinstance(val, (datetime, date)):
            return val.isoformat()
        if hasattr(val, "to_dict") and callable(getattr(val, "to_dict")):
            try:
                return _to_jsonable(val.to_dict(orient="records"), depth + 1, seen)
            except Exception:
                try:
                    return _to_jsonable(val.to_dict(), depth + 1, seen)
                except Exception:
                    pass
        if hasattr(val, "item") and callable(getattr(val, "item")) and not isinstance(val, dict):
            try:
                return _to_jsonable(val.item(), depth + 1, seen)
            except Exception:
                pass
        if hasattr(val, "tolist") and callable(getattr(val, "tolist")):
            try:
                return _to_jsonable(val.tolist(), depth + 1, seen)
            except Exception:
                pass
        if isinstance(val, (dict, list, tuple, set)):
            if seen is None:
                seen = set()
            obj_id = id(val)
            if obj_id in seen:
                return "[Circular]"
            seen.add(obj_id)
            try:
                if isinstance(val, dict):
                    return {str(k): _to_jsonable(v, depth + 1, seen) for k, v in val.items()}
                return [_to_jsonable(v, depth + 1, seen) for v in val]
            finally:
                seen.discard(obj_id)
        return str(val)

    def _format_user_traceback(exc):
        tb_lines = traceback.format_exception(type(exc), exc, exc.__traceback__)
        filtered = [line for line in tb_lines if "<foxscript-python>" in line or not line.startswith("  File ")]
        return "".join(filtered).strip() or f"{type(exc).__name__}: {exc}"

    def _run_cell(source_code, last_json, vars_json):
        last_val = json.loads(last_json) if last_json else None
        if isinstance(last_val, dict) and "columns" in last_val and "rows" in last_val:
            cols = last_val["columns"]
            last_val["records"] = [dict(zip(cols, r)) for r in last_val["rows"]]

        raw_vars = json.loads(vars_json) if vars_json else {}
        vars_val = {}
        for k, v in raw_vars.items():
            if isinstance(v, dict) and v.get("kind") == "table" and "columns" in v and "rows" in v:
                v["records"] = [dict(zip(v["columns"], r)) for r in v["rows"]]
            vars_val[k] = v

        ns = {"__name__": "__main__", "last": last_val, "vars": vars_val}
        buf = io.StringIO()
        try:
            tree = ast.parse(source_code, filename="<foxscript-python>", mode="exec")
            has_trailing_expr = bool(tree.body) and isinstance(tree.body[-1], ast.Expr)
            trailing_expr = None
            if has_trailing_expr:
                trailing_expr = ast.Expression(tree.body.pop().value)

            val = None
            with redirect_stdout(buf):
                if tree.body:
                    exec(compile(tree, "<foxscript-python>", "exec"), ns, ns)
                if trailing_expr is not None:
                    val = eval(compile(trailing_expr, "<foxscript-python>", "eval"), ns, ns)
                if val is None and "result" in ns:
                    val = ns["result"]
        except Exception as exc:
            return json.dumps({"ok": False, "error": _format_user_traceback(exc)}, allow_nan=False)

        printed = buf.getvalue()
        if len(printed) > _MAX_STDOUT:
            printed = printed[:_MAX_STDOUT] + "\\n... (stdout truncated)"

        if val is None:
            if printed:
                val = [{"output": line} for line in printed.splitlines()]
            else:
                return json.dumps({"ok": True, "hasValue": False}, allow_nan=False)

        encoded = json.dumps({"ok": True, "hasValue": True, "value": _to_jsonable(val)}, allow_nan=False)
        if len(encoded) > _MAX_JSON_BYTES:
            return json.dumps(
                {"ok": False, "error": f"Python cell output exceeded {_MAX_JSON_BYTES // 1_000_000}MB limit."},
                allow_nan=False,
            )
        return encoded

    return _run_cell

_make_fox_runner()
`;

const rawFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
let allowedRuntimeFetchPrefix: string | null = null;
let globalsLocked = false;

function lockWorkerSandbox(): void {
  if (globalsLocked) return;
  globalsLocked = true;

  // Neutralize storage, channel, and raw network globals so `import js` in Python
  // cannot touch same-origin IndexedDB, Caches, BroadcastChannel, WebSockets, or XHR.
  const blocked = [
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'indexedDB',
    'caches',
    'BroadcastChannel',
    'importScripts',
  ] as const;
  for (const name of blocked) {
    try {
      Object.defineProperty(globalThis, name, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {
      try {
        (globalThis as Record<string, unknown>)[name] = undefined;
      } catch {
        /* ignore */
      }
    }
  }

  // Gate `fetch`: permitted ONLY during Pyodide runtime/package loading against
  // the allowlisted Pyodide prefix; always blocked while user Python code runs.
  if (rawFetch) {
    const gatedFetch: typeof fetch = (input, init) => {
      if (!allowedRuntimeFetchPrefix) {
        return Promise.reject(
          new Error('Network access (fetch) is disabled inside browser Python cells.')
        );
      }
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith(allowedRuntimeFetchPrefix)) {
        return Promise.reject(
          new Error('Network access is restricted to the pinned Pyodide runtime assets.')
        );
      }
      return rawFetch(input, { ...init, credentials: 'omit' });
    };
    try {
      Object.defineProperty(globalThis, 'fetch', {
        value: gatedFetch,
        writable: false,
        configurable: false,
      });
    } catch {
      (globalThis as Record<string, unknown>).fetch = gatedFetch;
    }
  }
}

let runtimePromise: Promise<{ pyodide: PyodideInstance; runCell: RunCellProxy }> | null = null;
let loadedIndexUrl: string | null = null;

async function ensurePyodide(
  indexUrl: string
): Promise<{ pyodide: PyodideInstance; runCell: RunCellProxy }> {
  lockWorkerSandbox();
  if (runtimePromise && loadedIndexUrl === indexUrl) {
    return runtimePromise;
  }
  loadedIndexUrl = indexUrl;
  runtimePromise = (async () => {
    allowedRuntimeFetchPrefix = indexUrl;
    try {
      const modUrl = `${indexUrl}pyodide.mjs`;
      const mod = (await import(/* @vite-ignore */ modUrl)) as PyodideModule;
      const pyodide = await mod.loadPyodide({ indexURL: indexUrl });
      const runCell = (await pyodide.runPythonAsync(PYTHON_HARNESS)) as RunCellProxy;
      return { pyodide, runCell };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Failed to load Python runtime (Pyodide): ${msg}. ` +
          `In production deployments, set FOX_PYODIDE_CDN=1 to allow the pinned Pyodide CDN, or check network access to cdn.jsdelivr.net.`
      );
    } finally {
      allowedRuntimeFetchPrefix = null;
    }
  })();
  try {
    return await runtimePromise;
  } catch (err) {
    runtimePromise = null;
    loadedIndexUrl = null;
    throw err;
  }
}

async function runPythonCell(req: PythonCellWorkerRequest): Promise<CodeCellResult> {
  const indexUrl = validatePyodideIndexUrl(req.indexUrl);
  const { pyodide, runCell } = await ensurePyodide(indexUrl);

  allowedRuntimeFetchPrefix = indexUrl;
  try {
    await pyodide.loadPackagesFromImports(req.body);
  } catch {
    // Non-fatal: let Python raise a normal ModuleNotFoundError if unavailable.
  } finally {
    allowedRuntimeFetchPrefix = null;
  }

  // `allowedRuntimeFetchPrefix` is strictly null here — user Python code has zero network access.
  const raw = runCell(req.body, JSON.stringify(req.last), JSON.stringify(req.vars));
  const parsed = JSON.parse(raw) as
    | { ok: false; error: string }
    | { ok: true; hasValue: false }
    | { ok: true; hasValue: true; value: unknown };

  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  if (!parsed.hasValue) {
    return {
      ok: false,
      error:
        'Python cell produced no output. End with an expression, assign `result = ...`, or call `print(...)`.',
    };
  }
  return normalizeCodeCellReturn(parsed.value, req.maxRows);
}

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

// Strict single-flight queue inside the worker so concurrent messages never interleave stdout or globals.
let workerQueue: Promise<void> = Promise.resolve();

ctx.onmessage = (ev: MessageEvent<PythonCellWorkerRequest>) => {
  const req = ev.data;
  workerQueue = workerQueue.then(async () => {
    const result = await runPythonCell(req).catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
    }));
    ctx.postMessage({ id: req.id, ...result } satisfies PythonCellWorkerResponse);
  });
};
