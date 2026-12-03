/**
 * Node-side code-cell executor (async + fetch + allowlisted packages).
 * Runs inside the code-cell sandbox process (`code-cell-sandbox.worker.ts`)
 * and, in-process, in unit tests.
 *
 * The parsing/normalizing/sandbox machinery is shared with the browser
 * executor via `@foxschema/features`; this module supplies only the Node
 * globals preamble, the server's copies of the allowlisted packages, and a
 * compiler that works with code generation from strings disabled.
 */

import { compileFunction } from 'node:vm';
import * as lodash from 'lodash-es';
import * as dateFns from 'date-fns';
// Locale entry, not the package root — the root pulls in every locale dataset.
import { faker } from '@faker-js/faker/locale/en';
import {
  runCodeCellBody,
  withoutCodeCellCodegenModules,
  type CodeCellCompiler,
  type CodeCellLast,
  type CodeCellVars,
  type CodeCellResult,
} from '@foxschema/features';

export type {
  CodeCellLast,
  CodeCellVars,
  CodeCellResult,
} from '@foxschema/features';

/**
 * What a cell may import. A filtered copy: lodash's `template` /
 * `templateSettings` compile source with the realm's own `Function` and are
 * not handed out (the shared module is left untouched).
 */
const MODULES: Record<string, object> = withoutCodeCellCodegenModules({
  lodash: lodash as object,
  'lodash-es': lodash as object,
  'date-fns': dateFns as object,
  // `default` mirrors the browser registry so `import faker from …` also works.
  '@faker-js/faker': { faker, default: faker },
});

/** Names shadowed (as `undefined` parameters) around the compiled cell. */
const SHADOWED_GLOBALS = [
  'require',
  'process',
  'Buffer',
  '__dirname',
  '__filename',
  'module',
  'exports',
  'global',
  'globalThis',
  'Function',
  // Not `eval`: a strict function may not bind it. The sandbox seals the
  // global one instead, and the static gate rejects the identifier.
] as const;

/**
 * Compile a cell with `vm.compileFunction` rather than the AsyncFunction
 * constructor, so it works in a sandbox started with
 * `--disallow-code-generation-from-strings` (where every string-to-code path
 * a cell could reach — `Function`, `eval`, lodash's `template` — throws).
 *
 * The cell's async function is the return value of a strict outer function
 * whose own parameters shadow the host globals, so even source that closes
 * the inner function early lands in a scope with nothing more to reach.
 * Parameter names are validated identifiers (`runCodeCellBody` checks them).
 */
export const compileCodeCellInSandbox: CodeCellCompiler = (paramNames, source) => {
  const factory = compileFunction(
    `"use strict";\nreturn async function (${paramNames.join(', ')}) {\n${source}\n};`,
    [...SHADOWED_GLOBALS],
    { filename: 'code-cell.js' }
  ) as () => (...args: unknown[]) => Promise<unknown>;
  return factory();
};

/**
 * Shadow Node globals (`fetch` stays available for async HTTP).
 * Accidental use of `process` / `require` fails closed. Breakouts via
 * `import()` / `Function` / `.constructor()` are rejected earlier by
 * `assertCodeCellSandboxSafe` in `@foxschema/features`; the sandbox process
 * itself is the boundary that holds when those are bypassed.
 */
const SANDBOX_PREAMBLE = `
"use strict";
var require = undefined;
var process = undefined;
var Buffer = undefined;
var __dirname = undefined;
var __filename = undefined;
var module = undefined;
var exports = undefined;
var global = undefined;
var globalThis = undefined;
var Function = undefined;
`;

/**
 * Strip SQL `--` comments, resolve allowlisted imports, then run the body as
 * an async function compiled by {@link compileCodeCellInSandbox}.
 */
export function executeCodeCellNode(args: {
  body: string;
  last: CodeCellLast;
  vars: CodeCellVars;
  maxRows: number;
  /** Query bridge exposed to the cell as `sql`; omitted when unavailable. */
  sql?: unknown;
}): Promise<CodeCellResult> {
  const { sql, ...rest } = args;
  return runCodeCellBody({
    ...rest,
    preamble: SANDBOX_PREAMBLE,
    modules: MODULES,
    extraBindings: sql ? { sql } : undefined,
    compile: compileCodeCellInSandbox,
  });
}
