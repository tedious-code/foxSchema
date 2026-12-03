#!/usr/bin/env node
/**
 * Pre-build the server's sandbox bundles so production / Docker images can
 * boot them with a read-only `node_modules` directory and without esbuild at
 * runtime:
 *
 *  - `packages/server/dist/workflow-sandbox.worker.mjs` — the sandboxed
 *    workflow engine worker;
 *  - `packages/server/dist/code-cell-sandbox.mjs` — the process that runs
 *    SQL Editor Node code cells (see code-cell-sandbox.service.ts). Used when
 *    `NODE_ENV=production`; a source checkout bundles it in memory instead.
 */
import { join } from 'node:path';
import {
  PREBUILT_SANDBOX_BUNDLE_REL,
  buildSandboxWorkerBundle,
} from '../../packages/server/src/features/workflow/runtime/sandbox-bundle.ts';
import { findRepoRoot } from '../../packages/server/src/features/workflow/runtime/sandbox-policy.ts';
import {
  prebuiltCodeCellSandboxPath,
  writeCodeCellSandboxBundle,
} from '../../packages/server/src/features/sql-editor/code-cell-sandbox.service.ts';

const repoRoot = findRepoRoot();
const outfile = join(repoRoot, PREBUILT_SANDBOX_BUNDLE_REL);
const built = await buildSandboxWorkerBundle(outfile);
console.log(`Built workflow sandbox worker bundle: ${built}`);

const codeCell = await writeCodeCellSandboxBundle(prebuiltCodeCellSandboxPath());
console.log(`Built code-cell sandbox bundle: ${codeCell}`);
