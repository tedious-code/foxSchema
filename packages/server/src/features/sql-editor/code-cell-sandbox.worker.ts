/**
 * Entry point of the Node code-cell sandbox process.
 *
 * Not loaded by path: `code-cell-sandbox.service.ts` bundles this file with
 * everything it imports into one self-contained ES module, and the API server
 * pipes that source to a fresh `node --permission` process on stdin (see
 * `spawnCodeCellSandbox`). The process is granted no filesystem, no child
 * processes, no workers and no addons, starts with an almost empty
 * environment, and cannot generate code from strings.
 *
 * Protocol over the IPC channel (structured clone, `serialization: 'advanced'`):
 *   child → parent  `cell-ready`        listener installed, send the run
 *   parent → child  `cell-run`          the payload below
 *   child → parent  `cell-query`        run this statement (see code-cell-bridge)
 *   parent → child  `cell-query-result`
 *   child → parent  `cell-done`         the CodeCellResult
 *
 * The child never holds a credential: `sql` renders the tagged template here
 * and the parent runs it on its own connection. Everything this process sends
 * is checked again by the parent; the checks here only give an honest cell a
 * clear error before anything crosses IPC.
 */
import { serialize } from 'node:v8';
import { renderSqlQuery, sqlTag, isSqlQuery, type SqlQuery, errorMessage } from '@foxschema/sql';
import { neutralizeCodeCellHostBreakouts } from '@foxschema/features';
import { executeCodeCellNode, type CodeCellLast, type CodeCellVars } from './code-cell-node-exec.service';
import {
  MAX_CELL_QUERY_PARAMS_BYTES,
  MAX_CELL_QUERY_TEXT_CHARS,
  MAX_CELL_RESULT_BYTES,
  type CellQueryResponse,
} from './code-cell-bridge.service';
import { prepareSandboxFetch } from './code-cell-fetch-guard.service';

/**
 * The IPC channel, captured before the lockdown removes `process` from the
 * global scope. Nothing else of `process` is kept.
 */
const ipcSend: ((message: unknown, onSent?: (error: Error | null) => void) => boolean) | undefined =
  typeof process.send === 'function'
    ? (process.send.bind(process) as (message: unknown, onSent?: (error: Error | null) => void) => boolean)
    : undefined;
const ipcOn = process.on.bind(process);
const exitProcess = process.exit.bind(process);

const MB = 1024 * 1024;

/** Serialized size, as the IPC channel would carry it; Infinity if it cannot be. */
function serializedBytes(value: unknown): number {
  try {
    return serialize(value).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * A `cell-done` carrying `result`, or an error in its place when the result
 * is over the IPC cap (the parent would refuse it, and kill this process).
 */
function cellDone(result: unknown): { type: 'cell-done'; result: unknown } {
  const bytes = serializedBytes(result);
  if (bytes === Number.POSITIVE_INFINITY) {
    return {
      type: 'cell-done',
      result: { ok: false, error: 'Code cell result could not be sent: it holds a value that cannot be copied' },
    };
  }
  if (bytes > MAX_CELL_RESULT_BYTES) {
    return {
      type: 'cell-done',
      result: {
        ok: false,
        error:
          `Code cell result is too large (${(bytes / MB).toFixed(1)} MB; the limit is ` +
          `${MAX_CELL_RESULT_BYTES / MB} MB). Return fewer rows or smaller values.`,
      },
    };
  }
  return { type: 'cell-done', result };
}

/**
 * Post to the parent; a value that cannot be cloned becomes an error result.
 * `onSent` runs once the message is written out (or failed to be).
 */
function post(message: unknown, onSent?: () => void): void {
  if (!ipcSend) {
    onSent?.();
    return;
  }
  const done = onSent ? () => onSent() : undefined;
  try {
    ipcSend(message, done);
  } catch (error: unknown) {
    ipcSend(
      {
        type: 'cell-done',
        result: { ok: false, error: `Code cell result could not be sent: ${errorMessage(error)}` },
      },
      done
    );
  }
}

/**
 * The parent starts this process with an env of locale/timezone only, never a
 * secret; empty it anyway so nothing a cell could reach says more than it
 * must. Runs after imports so nothing above has lost its config.
 */
process.env = {};
process.argv = process.argv.slice(0, 1);

/**
 * Drop Node's free globals and seal the string-to-code paths so
 * property-access / concat escapes cannot recover import()/process. Static
 * `assertCodeCellSandboxSafe` is the first line; this closes what lexing
 * misses; the process's own permissions are what hold if both are bypassed.
 */
function lockdownSandboxGlobals(guardedFetch: typeof fetch | undefined): void {
  neutralizeCodeCellHostBreakouts();
  try {
    delete (globalThis as any).process;
  } catch {
    /* ignore */
  }
  for (const name of ['WebSocket', 'EventSource', 'XMLHttpRequest'] as const) {
    try {
      delete (globalThis as Record<string, unknown>)[name];
    } catch {
      /* ignore */
    }
  }
  if (guardedFetch) {
    Object.defineProperty(globalThis, 'fetch', {
      value: guardedFetch,
      writable: false,
      configurable: false,
    });
  }
  // Buffer stays on the global, deliberately, and this is a narrowing of the
  // original lockdown rather than an oversight.
  //
  // Node's bundled undici resolves `Buffer` from the global scope when its
  // dispatcher modules initialise, so deleting it broke `fetch` outright —
  // every `-- @node` cell that called fetch failed with "Buffer is not
  // defined", including three shipped samples. The unit test did not catch it
  // because it mocks fetch, so the real undici path never ran.
  //
  // What the deletion actually bought was small: Buffer is a data type, not an
  // escape route. It exposes no fs, net or process. User code still cannot
  // *name* it — the sandbox preamble shadows `Buffer`, `globalThis` and
  // `Function` lexically, and `assertCodeCellSandboxSafe` rejects the
  // constructor and import() tricks that would be needed to reach a global at
  // all. `process`, which is the one that matters, is still deleted above.
  //
  // The one genuine risk in Buffer is uninitialised memory, so that edge is
  // closed rather than left: allocUnsafe becomes a zero-filling alloc. Slower,
  // and undici does not depend on the difference.
  try {
    const buf = (globalThis as { Buffer?: typeof Buffer }).Buffer;
    if (buf) {
      buf.allocUnsafe = buf.alloc.bind(buf) as typeof buf.allocUnsafe;
      buf.allocUnsafeSlow = buf.alloc.bind(buf) as typeof buf.allocUnsafeSlow;
    }
  } catch {
    /* ignore */
  }
}

type Payload = {
  body: string;
  last: CodeCellLast;
  vars: CodeCellVars;
  maxRows: number;
  /**
   * Per-run token echoed on every cell-query. It lives in this (untrusted)
   * process, so it authenticates nothing against code running here; it only
   * ties a query to its run. The parent enforces the policy on what it runs.
   */
  bridgeToken: string;
  /** Dialect of the default (non-beam) connection. */
  dialect?: string;
  /** Alias → dialect for Server Beam (`sql.on`). */
  beamDialects?: Record<string, string>;
  /** Default alias when plain `sql`…`` is used under Server Beam. */
  defaultBeamAlias?: string;
  /** When false, the parent rejects write/DDL statements from `sql`. */
  allowWrites?: boolean;
  /** When true, skip SSRF private-IP filtering in fetch (local/test opt-in only). */
  allowPrivateFetch?: boolean;
};

/** In-flight bridged queries, keyed by request id. */
const pending = new Map<
  number,
  { resolve: (rows: Record<string, unknown>[]) => void; reject: (e: Error) => void }
>();
let nextQueryId = 1;

function onQueryResult(msg: CellQueryResponse): void {
  const waiter = pending.get(msg.id);
  if (!waiter) return;
  pending.delete(msg.id);
  if (msg.ok) waiter.resolve(msg.rows);
  else waiter.reject(new Error(msg.error));
}

/**
 * `sql` inside a cell. Renders the tagged template to `{ text, params }` for
 * the connection's dialect, then asks the parent to run it — the worker never
 * touches a driver itself.
 *
 * Server Beam: `sql.on('source')`…`` / `sql.on('target')`…`` select an endpoint.
 */
function makeSqlBinding(opts: {
  dialect?: string;
  beamDialects?: Record<string, string>;
  defaultBeamAlias?: string;
  bridgeToken: string;
}) {
  const beamDialects = opts.beamDialects ?? {};
  const hasBeam = Object.keys(beamDialects).length > 0;

  const run = (
    query: SqlQuery,
    alias: string | undefined,
    viaOn: boolean
  ): Promise<Record<string, unknown>[]> => {
    if (!isSqlQuery(query)) {
      return Promise.reject(
        new Error('sql`…` must be used as a tagged template: sql`SELECT 1`, not sql("SELECT 1")')
      );
    }
    if (!ipcSend) return Promise.reject(new Error('No SQL bridge available in this context'));

    let dialect = opts.dialect ?? 'postgres';
    let resolvedAlias = alias;
    if (hasBeam) {
      const key = alias ?? opts.defaultBeamAlias;
      // hasOwn, not truthiness: `beamDialects` is a plain object, so
      // `beamDialects['toString']` is an inherited function and would sail
      // through a `!value` check — then be used AS the dialect, dying later as
      // "dialect.toLowerCase is not a function" instead of "unknown alias".
      if (!key || !Object.hasOwn(beamDialects, key)) {
        const known = Object.keys(beamDialects).join(', ') || '(none)';
        return Promise.reject(
          new Error(
            alias
              ? `Unknown Server Beam alias "${alias}". Known: ${known}`
              : `Server Beam needs sql.on('alias') — known aliases: ${known}`
          )
        );
      }
      resolvedAlias = key;
      dialect = beamDialects[key]!;
    } else if (alias) {
      return Promise.reject(
        new Error(
          'sql.on() needs Server Beam endpoints — check two Destinations (source, then target) and re-run'
        )
      );
    }

    const { text, params } = renderSqlQuery(query, dialect);
    if (text.length > MAX_CELL_QUERY_TEXT_CHARS) {
      return Promise.reject(
        new Error(
          `sql\`…\` statement is too long (${text.length} characters; the limit is ${MAX_CELL_QUERY_TEXT_CHARS}).`
        )
      );
    }
    const paramBytes = serializedBytes(params);
    if (paramBytes > MAX_CELL_QUERY_PARAMS_BYTES) {
      return Promise.reject(
        new Error(
          paramBytes === Number.POSITIVE_INFINITY
            ? 'sql`…` parameters hold a value that cannot be sent to the database'
            : `sql\`…\` parameters are too large (${(paramBytes / MB).toFixed(1)} MB; the limit is ` +
                `${MAX_CELL_QUERY_PARAMS_BYTES / MB} MB). Send the data in smaller batches.`
        )
      );
    }
    const id = nextQueryId++;
    return new Promise<Record<string, unknown>[]>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      post({
        type: 'cell-query',
        id,
        text,
        params,
        token: opts.bridgeToken,
        alias: resolvedAlias,
        viaOn,
      });
    });
  };

  const attachHelpers = (
    tag: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>
  ) =>
    Object.assign(tag, {
      raw: sqlTag.raw,
      id: sqlTag.id,
      values: sqlTag.values,
      list: sqlTag.list,
      run: (query: SqlQuery) => run(query, undefined, false),
      on(alias: string) {
        if (typeof alias !== 'string' || !alias.trim()) {
          throw new Error(`sql.on(alias) needs a non-empty alias string`);
        }
        const a = alias.trim();
        const bound = (strings: TemplateStringsArray, ...values: unknown[]) =>
          run(sqlTag(strings, ...values), a, true);
        return Object.assign(bound, {
          raw: sqlTag.raw,
          id: sqlTag.id,
          values: sqlTag.values,
          list: sqlTag.list,
          run: (query: SqlQuery) => run(query, a, true),
        });
      },
    });

  const tag = (strings: TemplateStringsArray, ...values: unknown[]) =>
    run(sqlTag(strings, ...values), undefined, false);
  return attachHelpers(tag);
}

let started = false;

async function runCell(data: Payload): Promise<void> {
  if (typeof data.bridgeToken !== 'string' || !data.bridgeToken) {
    post({
      type: 'cell-done',
      result: { ok: false, error: 'Code cell sandbox unavailable: missing bridge token' },
    });
    return;
  }
  // Built before any cell code runs: the guard captures the dispatcher it
  // connects through from the global scope, which a cell could tamper with,
  // and then puts a refusing one in its place.
  const guarded =
    data.allowPrivateFetch === true || typeof globalThis.fetch !== 'function'
      ? undefined
      : await prepareSandboxFetch();
  lockdownSandboxGlobals(guarded?.fetch);
  const result = await executeCodeCellNode({
    body: data.body,
    last: data.last,
    vars: data.vars,
    maxRows: data.maxRows,
    sql: makeSqlBinding({
      dialect: data.dialect,
      beamDialects: data.beamDialects,
      defaultBeamAlias: data.defaultBeamAlias,
      bridgeToken: data.bridgeToken,
    }),
  });
  post(cellDone(result));
}

ipcOn('message', (msg: unknown) => {
  if (typeof msg !== 'object' || msg === null) return;
  const type = (msg as { type?: unknown }).type;
  if (type === 'cell-query-result') {
    onQueryResult(msg as CellQueryResponse);
    return;
  }
  // One run per process: a second `cell-run` is ignored.
  if (type === 'cell-run' && !started) {
    started = true;
    runCell((msg as { payload: Payload }).payload).catch((error: unknown) => {
      post(cellDone({ ok: false, error: errorMessage(error) }));
    });
  }
});

// The parent went away (crashed, or killed us mid-handshake): nothing is left
// to report to, so do not linger as an orphan.
ipcOn('disconnect', () => exitProcess(0));

// A floating rejection or a throw from a timer would otherwise end the
// process with only Node's banner on stderr. Report it as the cell's error,
// the way the old worker thread's 'error' event did, then stop — once the
// report is written out: exiting straight after posting drops whatever the
// pipe had not flushed, and the parent saw only "exited with code 1".
let failing = false;
const failRun = (error: unknown) => {
  if (failing) return;
  failing = true;
  const stop = () => exitProcess(1);
  // If the channel never confirms, the parent's deadline still applies.
  setTimeout(stop, 5_000).unref();
  post(cellDone({ ok: false, error: errorMessage(error) }), stop);
};
ipcOn('uncaughtException', failRun);
ipcOn('unhandledRejection', failRun);

post({ type: 'cell-ready' });
