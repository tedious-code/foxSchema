/**
 * Message protocol between a Node code-cell sandbox process and the API process.
 *
 * The sandbox is deliberately isolated — no DB handle, no secrets in env — so a
 * cell that wants to run SQL asks the parent to do it. The parent owns the
 * connection, the write policy, the caller's permissions, the row cap and the
 * limits below; the sandbox only sees rows.
 *
 * The sandbox is untrusted, and so is everything it sends: the parent checks
 * every message's shape and size itself. The per-run `token` on a
 * `cell-query` is handed to the sandbox and held there, so it authenticates
 * nothing against code inside the sandbox; it only ties a query to the run
 * that minted it. Whatever SQL arrives is held to the same policy, however
 * it was built.
 */

/** Longest statement text a cell may send — the SQL editor's MAX_STATEMENT_LENGTH. */
export const MAX_CELL_QUERY_TEXT_CHARS = 100_000;

/** Largest `params` of one `cell-query`, serialized (checked on both sides). */
export const MAX_CELL_QUERY_PARAMS_BYTES = 4 * 1024 * 1024;

/**
 * Largest cell result, serialized. The sandbox's heap cap does not bound it
 * (ArrayBuffers live outside the V8 heap), and the API process deserializes
 * every IPC message whole, so it is checked on both sides.
 */
export const MAX_CELL_RESULT_BYTES = 8 * 1024 * 1024;

/** Bridged queries one run may have open at once; the rest wait their turn. */
export const MAX_CELL_QUERIES_IN_FLIGHT = 4;

/** Bridged statements one run may send in total. */
export const MAX_CELL_QUERIES_PER_RUN = 1000;

/** Sandbox → parent: run this statement on a connection (optional Server Beam alias). */
export interface CellQueryRequest {
  type: 'cell-query';
  id: number;
  text: string;
  params: unknown[];
  /** The run's token; the parent refuses a query that omits or mismatches it. */
  token: string;
  /** Server Beam endpoint alias (`sql.on('source')`). Omit = default connection. */
  alias?: string;
  /** True when the call used `sql.on(...)` (counts toward the per-Execute cap). */
  viaOn?: boolean;
}

/** Parent → sandbox: the outcome of one `cell-query`. */
export type CellQueryResponse =
  | { type: 'cell-query-result'; id: number; ok: true; rows: Record<string, unknown>[]; rowCount: number }
  | { type: 'cell-query-result'; id: number; ok: false; error: string };

/** Sandbox → parent: the cell finished. */
export interface CellDoneMessage {
  type: 'cell-done';
  result: unknown;
}

export function isCellQueryRequest(msg: unknown): msg is CellQueryRequest {
  if (
    typeof msg !== 'object' ||
    msg === null ||
    (msg as { type?: unknown }).type !== 'cell-query' ||
    typeof (msg as { id?: unknown }).id !== 'number' ||
    typeof (msg as { text?: unknown }).text !== 'string' ||
    !Array.isArray((msg as { params?: unknown }).params) ||
    typeof (msg as { token?: unknown }).token !== 'string' ||
    !(msg as { token: string }).token
  ) {
    return false;
  }
  const alias = (msg as { alias?: unknown }).alias;
  if (alias !== undefined && typeof alias !== 'string') return false;
  const viaOn = (msg as { viaOn?: unknown }).viaOn;
  if (viaOn !== undefined && typeof viaOn !== 'boolean') return false;
  return true;
}

export function isCellDoneMessage(msg: unknown): msg is CellDoneMessage {
  return (
    typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === 'cell-done'
  );
}

/** Rows a bridged query may hand back to a cell before it is truncated. */
export const MAX_CELL_QUERY_ROWS = 10_000;
